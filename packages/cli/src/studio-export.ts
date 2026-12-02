// FrankFrames — proprietário. Ver LICENSE na raiz.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { EncodePolicyError, containerFor } from "@frankframes/encode";
import type { Preset, VideoCodec } from "@frankframes/encode";
import { renderComposition, resolveFfmpeg, toErrorPayload, createIphoneReview, mergeSubCompositions, physicalVideoGpuPolicy, validVulkanVideoBitrate, MAX_VULKAN_VIDEO_BITRATE, validVulkanOutputFps, validVulkanOutputSize, MAX_VULKAN_OUTPUT_EDGE } from "@frankframes/producer";
import type { ErrorPayload, FfmpegPair, RenderOptions, RenderResult, RenderStage } from "@frankframes/producer";
import { EditError, readCompositionFrameRange } from "@frankframes/producer";
import { defaultOutput, guardEncoder } from "./render-guard.ts";
import { runStudioPrimary } from "./studio-proxy.ts";

export const EXPORT_PRESETS: readonly Preset[] = ["draft", "standard", "high"];
const ALL_CODECS: readonly VideoCodec[] = ["av1", "vp9", "h264"];

export type ExportStatus = "queued" | "running" | "done" | "failed" | "canceled";

/** Estado do export que vai para o navegador (`GET /api/export` e `event: export`). */
export interface ExportJob {
  id: string;
  kind?: "review" | "cover";
  sequence?: string;
  coverFrame?: number;
  omitCaptions?: boolean;
  targetVideoBitrate?: number;
  outputSize?: NonNullable<RenderOptions["outputSize"]>;
  outputFps?: NonNullable<RenderOptions["outputFps"]>;
  outputColorProfile?: NonNullable<RenderOptions["outputColorProfile"]>;
  published?: boolean;
  status: ExportStatus;
  waitingResources?: boolean;
  stage: RenderStage | null;
  percent: number;
  message: string | null;
  /** Caminho absoluto do arquivo final. */
  output: string;
  preset: Preset;
  codec: VideoCodec;
  warnings: string[];
  /** Só em `failed`: o mesmo payload de `render --json` (caminhos já sanitizados). */
  error: (Omit<ErrorPayload, "code"> & { code: string }) | null;
  /** Só em `done`. */
  result: {
    frames: number; durationSeconds: number; hasAudio: boolean; sizeBytes: number | null;
    videoRoute?: RenderResult["videoRoute"];
    outputSize?: NonNullable<RenderResult["outputSize"]>;
    outputFps?: NonNullable<RenderResult["outputFps"]>;
    outputColorProfile?: NonNullable<RenderResult["outputColorProfile"]>;
  } | null;
}

/** Erro com status HTTP e código estável; o servidor o converte em resposta. */
export class ExportError extends Error {
  readonly status: number;
  readonly code: string;
  readonly diagnostics?: unknown;

  constructor(status: number, code: string, message: string, diagnostics?: unknown) {
    super(message);
    this.name = "ExportError";
    this.status = status;
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export interface ExportRequest {
  preset?: unknown;
  codec?: unknown;
  output?: unknown;
  overwrite?: unknown;
  vram?: unknown;
  strictVram?: unknown;
  frameRange?: unknown;
  coverFrame?: unknown;
  enqueue?: unknown;
  omitCaptions?: unknown;
  targetVideoBitrate?: unknown;
  outputSize?: unknown;
  outputFps?: unknown;
  outputColorProfile?: unknown;
}

export interface ExportDefaults {
  /** Relativo à pasta da entrada quando cai dentro dela; senão absoluto. */
  output: string;
  codecs: VideoCodec[];
  presets: Preset[];
  maxTargetVideoBitrate: number;
  maxOutputEdge: number;
}

export interface ExportBatchItem {
  sequence: string;
  entry?: string;
  revision?: string;
  request: ExportRequest;
  useSelection: boolean;
}

export type ExportBatchResult =
  | { sequence: string; id: string; output: string }
  | { sequence: string; error: { code: string; message: string } };

export interface ExporterOptions {
  entry: string;
  review?: typeof createIphoneReview;
  /** Padrão: o pipeline real. Injetável para testar sem Chrome nem FFmpeg. */
  render?: (options: RenderOptions) => Promise<RenderResult>;
  /** Padrão: abre o gerenciador de arquivos do sistema com o arquivo selecionado. */
  reveal?: (file: string) => Promise<void>;
  open?: (file: string) => Promise<void>;
  /** Padrão: a guarda de licença que o `frankframes render` usa. */
  guard?: (options: { pair: FfmpegPair; codec: VideoCodec; onWarning?: (warning: string) => void }) => Promise<void>;
  resolveFfmpeg?: () => Promise<FfmpegPair>;
  /** Inventário físico injetável para testes. */
  detectGpu?: () => Promise<"nvidia" | "cpu">;
  onEvent?: (job: ExportJob) => void;
}

export interface Exporter {
  job: () => ExportJob | null;
  jobs: () => ExportJob[];
  defaults: () => ExportDefaults;
  startReview: (request: { input?: unknown; output?: unknown; allowH264?: unknown }) => Promise<{ id: string; output: string }>;
  start: (request: ExportRequest) => Promise<{ id: string; output: string }>;
  startBatch: (items: ExportBatchItem[]) => Promise<ExportBatchResult[]>;
  /** Remove da fila ou aborta o job ativo e espera a limpeza. */
  cancel: (id?: string) => Promise<void>;
  reveal: (id?: string) => Promise<void>;
  open: (id?: string) => Promise<void>;
  /** Resolve quando todos os trabalhos admitidos terminam. */
  idle: () => Promise<void>;
  /** Cancela a fila e aguarda a limpeza do job ativo. */
  close: () => Promise<void>;
}

/**
 * Mostra o arquivo no gerenciador do sistema. `spawn` com argumentos em array e sem shell: o caminho vem do
 * usuário. O `explorer.exe /select` sai com código 1 mesmo quando funciona, então no Windows o código de
 * saída não diz nada; só a falha de lançar (ENOENT) é erro.
 */
export async function openFolder(file: string): Promise<void> {
  const [command, args]: [string, string[]] =
    process.platform === "win32"
      ? ["explorer.exe", ["/select,", file]]
      : process.platform === "darwin"
        ? ["open", ["-R", file]]
        : ["xdg-open", [dirname(file)]];
  const done = Promise.withResolvers<void>();
  const child = spawn(command, args, { stdio: "ignore", shell: false });
  child.once("error", (error) => {
    done.reject(new ExportError(500, "E_REVEAL_FAILED", `não foi possível abrir a pasta (${command}): ${error.message}`));
  });
  if (process.platform === "win32") child.once("spawn", () => done.resolve());
  else
    child.once("close", (code) => {
      if (code === 0) done.resolve();
      else done.reject(new ExportError(500, "E_REVEAL_FAILED", `${command} saiu com código ${String(code)}`));
    });
  await done.promise;
}

/** Solicita ao sistema a abertura pelo aplicativo associado, sem interpretar o caminho no shell. */
export async function openExportFile(file: string): Promise<void> {
  const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [file], { stdio: "ignore", shell: false });
  await new Promise<void>((resolve, reject) => {
    child.once("error", error => reject(new ExportError(500, "E_EXPORT_OPEN_FAILED", `não foi possível abrir o arquivo: ${error.message}`)));
    if (process.platform === "win32") child.once("spawn", () => resolve());
    else child.once("close", code => code === 0 ? resolve() : reject(new ExportError(500, "E_EXPORT_OPEN_FAILED", `não foi possível abrir o arquivo (${command}: ${String(code)})`)));
  });
}

/** `realpath` de um caminho que pode não existir; outros erros de FS continuam falhando. */
async function realpathIfExists(path: string): Promise<string | undefined> {
  try { return await realpath(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

function fail(code: string, message: string, diagnostics?: unknown): never {
  throw new ExportError(400, code, message, diagnostics);
}

export function exportFrameRange(value: unknown): RenderOptions["frameRange"] {
  if (value === undefined) return undefined;
  const range = value as Record<string, unknown> | null;
  if (!range || typeof range !== "object" || !Number.isSafeInteger(range.startFrame) || !Number.isSafeInteger(range.endFrame) || (range.startFrame as number) < 0 || (range.endFrame as number) <= (range.startFrame as number)) {
    fail("E_BODY_INVALID", '"frameRange" exige quadros inteiros com início inclusivo e fim exclusivo maior que o início');
  }
  return { startFrame: range.startFrame as number, endFrame: range.endFrame as number };
}

export function savedExportFrameRange(source: string): RenderOptions["frameRange"] {
  const marks = readCompositionFrameRange(source);
  if (marks === null || marks.in === null || marks.out === null || marks.out === Number.MAX_SAFE_INTEGER) return undefined;
  return { startFrame: marks.in, endFrame: marks.out + 1 };
}

export function exportTargetVideoBitrate(value: unknown, supportsTarget: boolean): number | undefined {
  if (value === undefined) return undefined;
  if (!validVulkanVideoBitrate(value)) fail("E_VIDEO_BITRATE", `informe a taxa alvo em bits/s inteiros de 1 a ${MAX_VULKAN_VIDEO_BITRATE}`);
  if (!supportsTarget) fail("E_VIDEO_BITRATE", "taxa alvo exige AV1 com CEF/Vulkan estrito");
  return value;
}

export function exportOutputSize(value: unknown, supportsSize: boolean): RenderOptions["outputSize"] {
  if (value === undefined) return undefined;
  if (!validVulkanOutputSize(value)) fail("E_OUTPUT_SIZE", `informe largura e altura pares de 2 a ${MAX_VULKAN_OUTPUT_EDGE} pixels`);
  if (!supportsSize) fail("E_OUTPUT_SIZE", "resolução personalizada exige AV1 com CEF/Vulkan estrito");
  return { width: value.width, height: value.height };
}

export function exportOutputFps(value: unknown, supportsFps: boolean): RenderOptions["outputFps"] {
  if (value === undefined) return undefined;
  if (!validVulkanOutputFps(value)) fail("E_OUTPUT_FPS", "informe o FPS de saída como razão inteira entre 1 e 240");
  if (!supportsFps) fail("E_OUTPUT_FPS", "FPS de saída exige AV1 com CEF/Vulkan estrito");
  return { num: value.num, den: value.den };
}

export function exportOutputColorProfile(value: unknown, supportsProfile: boolean): RenderOptions["outputColorProfile"] {
  if (value === undefined) return undefined;
  if (value !== "rec709") fail("E_OUTPUT_COLOR_PROFILE", "o perfil de cor de saída suportado é Rec.709 SDR");
  if (!supportsProfile) fail("E_OUTPUT_COLOR_PROFILE", "perfil de cor personalizado exige AV1 com CEF/Vulkan estrito");
  return value;
}

async function outputAvailable(output: string, overwrite: boolean): Promise<void> {
  const existing = await stat(output).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing !== undefined && !existing.isFile()) fail("E_EXPORT_OUTPUT_INVALID", `${basename(output)} existe e não é um arquivo`);
  if (existing !== undefined && !overwrite) throw new ExportError(409, "E_EXPORT_EXISTS", `${basename(output)} já existe`);
}

const fingerprint = (source: string): string => createHash("sha256").update(source).digest("hex");
const pathKey = (file: string): string => process.platform === "win32" ? file.toLowerCase() : file;

async function protectSourceMedia(entry: string, source: string, output: string): Promise<void> {
  const merged = await mergeSubCompositions(source, dirname(entry), entry, undefined, undefined, undefined, true);
  const composition = loadComposition(merged.html, { trustedCompiled: true });
  const sources: string[] = [];
  const walk = (clips: typeof composition.clips): void => {
    for (const clip of clips) {
      if ((clip.tag === "video" || clip.tag === "audio") && clip.mediaSrc && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(clip.mediaSrc)) sources.push(resolve(dirname(entry), clip.mediaSrc));
      walk(clip.children);
    }
  };
  walk(composition.clips);
  const outputReal = await realpathIfExists(output);
  const outputStat = outputReal === undefined ? undefined : await stat(outputReal);
  for (const file of sources) {
    const sourceReal = await realpathIfExists(file);
    const sourceStat = sourceReal === undefined ? undefined : await stat(sourceReal);
    if (pathKey(file) === pathKey(output) || (sourceReal !== undefined && outputReal !== undefined && pathKey(sourceReal) === pathKey(outputReal)) ||
        (sourceStat && outputStat && sourceStat.ino !== 0 && sourceStat.dev === outputStat.dev && sourceStat.ino === outputStat.ino)) {
      fail("E_EXPORT_OUTPUT_INVALID", "o destino não pode substituir uma mídia usada pela composição");
    }
  }
}

async function captureRevision(entry: string, source: string): Promise<Map<string, string>> {
  const sources = new Map([[entry, Promise.resolve(source)]]);
  await mergeSubCompositions(source, dirname(entry), entry, undefined, undefined, file => {
    const read = sources.get(file) ?? readFile(file, "utf8");
    sources.set(file, read);
    return read;
  }, true);
  return new Map(await Promise.all([...sources].map(async ([file, read]) => [file, fingerprint(await read)] as const)));
}

async function verifyRevision(revision: ReadonlyMap<string, string>, signal: AbortSignal): Promise<NonNullable<RenderOptions["readSource"]>> {
  const sources = new Map<string, string>();
  for (const [file, digest] of revision) {
    const source = await readFile(file, { encoding: "utf8", signal }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (source === undefined || fingerprint(source) !== digest) {
      throw new ExportError(409, "E_EXPORT_STALE", `A composição mudou (${basename(file)}). Confira a edição e adicione um novo export.`);
    }
    sources.set(file, source);
  }
  return async file => {
    const source = sources.get(file);
    if (source === undefined) throw new ExportError(409, "E_EXPORT_STALE", "A composição passou a referenciar um arquivo diferente. Adicione um novo export.");
    return source;
  };
}

export function createExporter(options: ExporterOptions): Exporter {
  const entry = resolve(options.entry);
  const entryDir = dirname(entry);
  const render = options.render ?? renderComposition;
  const reveal = options.reveal ?? openFolder;
  const open = options.open ?? openExportFile;
  const guard = options.guard ?? guardEncoder;
  const ffmpegPair = options.resolveFfmpeg ?? resolveFfmpeg;
  const emit = options.onEvent ?? (() => {});

  type Task = { id: string; run: (signal: AbortSignal) => Promise<void> };
  const jobs = new Map<string, ExportJob>();
  const pending: Task[] = [];
  let active: { id: string; abort: AbortController } | undefined;
  let currentId: string | undefined;
  let finished: Promise<void> = Promise.resolve();
  let reserved = false;
  let closed = false;
  let cefUnconfirmed = false;

  const assertAvailable = (): void => {
    if (closed) throw new ExportError(409, "E_EXPORT_CLOSED", "o Studio está encerrando");
    if (cefUnconfirmed) throw new ExportError(409, "E_EXPORT_RENDER_BLOCKED", "O encerramento do CEF anterior não foi confirmado. Verifique o processo e reabra o Studio.");
  };

  const find = (id = currentId): ExportJob | null => id === undefined ? null : jobs.get(id) ?? null;
  const publish = (id: string, patch: Partial<ExportJob>): void => {
    const updated = { ...jobs.get(id)!, ...patch };
    jobs.set(id, updated);
    emit(updated);
  };

  function runNext(): void {
    if (closed || active !== undefined || pending.length === 0) return;
    const { id, run } = pending.shift()!;
    const abort = new AbortController();
    active = { id, abort };
    currentId = id;
    publish(id, { status: "running", message: null, waitingResources: true });
    finished = runStudioPrimary(async () => {
      await Promise.resolve();
      abort.signal.throwIfAborted();
      publish(id, { waitingResources: false });
      return run(abort.signal);
    }, abort.signal).catch((error: unknown) => {
      const failure = error as { code?: string; name?: string; published?: boolean } | null;
      if (abort.signal.aborted && (failure?.code === "E_CANCELED" || failure?.name === "AbortError")) {
        publish(id, { status: "canceled", message: "Export cancelado.", waitingResources: false });
      } else {
        const payload = toErrorPayload(error);
        publish(id, { status: "failed", waitingResources: false, error: error instanceof ExportError ? { ...payload, code: error.code } : payload,
          ...(jobs.get(id)?.kind === "review" ? { published: failure?.published === true } : {}) });
        if (payload.code === "E_CEF_TERMINATION") {
          cefUnconfirmed = true;
          for (const task of pending.splice(0)) {
            publish(task.id, { status: "failed", error: { ok: false, code: "E_EXPORT_RENDER_BLOCKED", stage: null, diagnostics: [],
              message: "O encerramento do CEF anterior não foi confirmado. Verifique o processo e reabra o Studio." } });
          }
        }
      }
    }).finally(() => {
      active = undefined;
      runNext();
    });
  }

  const schedule = (job: ExportJob, run: Task["run"]): { id: string; output: string } => {
    assertAvailable();
    jobs.set(job.id, job);
    pending.push({ id: job.id, run });
    if (active !== undefined) emit(job);
    runNext();
    return { id: job.id, output: job.output };
  };

  const idle = async (): Promise<void> => {
    while (active !== undefined) await finished;
  };

  const codecs = (): VideoCodec[] => ALL_CODECS.filter((codec) => codec !== "h264" || process.env.FRANKFRAMES_ALLOW_H264 === "1");

  const defaults = (): ExportDefaults => {
    const absolute = defaultOutput(entry, "av1");
    const inside = relative(entryDir, absolute);
    return {
      output: inside.startsWith("..") || isAbsolute(inside) ? absolute : inside,
      codecs: codecs(),
      presets: [...EXPORT_PRESETS],
      maxTargetVideoBitrate: MAX_VULKAN_VIDEO_BITRATE,
      maxOutputEdge: MAX_VULKAN_OUTPUT_EDGE,
    };
  };

  const admit = async <T>(queue: boolean, begin: () => Promise<T>): Promise<T> => {
    assertAvailable();
    if (reserved || (!queue && active)) throw new ExportError(409, "E_EXPORT_BUSY", "já existe um export em andamento ou em validação");
    reserved = true;
    try {
      return await begin();
    } finally {
      reserved = false;
    }
  };

  const begin = async (request: ExportRequest, batchItem?: ExportBatchItem): Promise<{ id: string; output: string }> => {
    const sourceEntry = batchItem === undefined ? entry : batchItem.entry;
    if (sourceEntry === undefined) throw new ExportError(404, "E_EXPORT_SEQUENCE", "A sequência não existe mais na lista do projeto.");
    const preset = request.preset;
    if (typeof preset !== "string" || !EXPORT_PRESETS.includes(preset as Preset)) {
      fail("E_BODY_INVALID", `"preset" precisa ser ${EXPORT_PRESETS.join(", ")}`);
    }
    const codec = request.codec ?? "av1";
    if (typeof codec !== "string" || !ALL_CODECS.includes(codec as VideoCodec)) {
      fail("E_BODY_INVALID", `"codec" precisa ser ${ALL_CODECS.join(", ")}`);
    }
    if (request.overwrite !== undefined && typeof request.overwrite !== "boolean") {
      fail("E_BODY_INVALID", '"overwrite" precisa ser booleano');
    }
    if (request.vram !== undefined && typeof request.vram !== "boolean") {
      fail("E_BODY_INVALID", '"vram" precisa ser booleano');
    }
    if (request.strictVram !== undefined && typeof request.strictVram !== "boolean") fail("E_BODY_INVALID", '"strictVram" precisa ser booleano');
    if (request.omitCaptions !== undefined && typeof request.omitCaptions !== "boolean") fail("E_BODY_INVALID", '"omitCaptions" precisa ser booleano');
    if (request.strictVram === true && request.vram !== true) fail("E_BODY_INVALID", '"strictVram" exige "vram"');
    let gpuRoute: "nvidia" | "cpu";
    try { gpuRoute = await (options.detectGpu ?? (() => physicalVideoGpuPolicy("FRAMES")))(); }
    catch (error) { throw new ExportError(503, "E_GPU_POLICY", `Não foi possível selecionar a rota de vídeo: ${toErrorPayload(error).message}`); }
    if (gpuRoute === "nvidia" && codec !== "av1") fail("E_EXPORT_GPU_CODEC", "GPU física detectada: escolha AV1 para exportar com CEF/Vulkan estrito");
    request = { ...request, vram: gpuRoute === "nvidia", strictVram: gpuRoute === "nvidia" };
    const strictAv1 = codec === "av1" && request.strictVram === true && request.vram === true;
    const coverFrame = request.coverFrame;
    if (coverFrame !== undefined && (typeof coverFrame !== "number" || !Number.isSafeInteger(coverFrame) || coverFrame < 0 || coverFrame === Number.MAX_SAFE_INTEGER ||
        request.frameRange !== undefined || request.outputFps !== undefined || !strictAv1)) {
      fail("E_COVER_FRAME", "informe um quadro da timeline para a capa AVIF com CEF/Vulkan estrito");
    }
    const cover = coverFrame !== undefined;
    let frameRange = cover ? { startFrame: coverFrame, endFrame: coverFrame + 1 } : exportFrameRange(request.frameRange);
    const targetVideoBitrate = exportTargetVideoBitrate(request.targetVideoBitrate, strictAv1);
    const outputSize = exportOutputSize(request.outputSize, strictAv1);
    const outputFps = exportOutputFps(request.outputFps, strictAv1);
    const outputColorProfile = exportOutputColorProfile(request.outputColorProfile, strictAv1);
    const delivery = {
      ...(targetVideoBitrate === undefined ? {} : { targetVideoBitrate }),
      ...(outputSize === undefined ? {} : { outputSize }),
      ...(outputFps === undefined ? {} : { outputFps }),
      ...(outputColorProfile === undefined ? {} : { outputColorProfile }),
    };
    const omitCaptions = request.omitCaptions === true ? { omitCaptions: true } : {};
    const container = cover ? "avif" : containerFor(codec as VideoCodec);
    const requested = request.output;
    if (typeof requested !== "string" || requested.trim() === "") {
      fail("E_EXPORT_OUTPUT_INVALID", `informe o destino do arquivo com extensão .${container}`);
    }
    if (requested.includes("\0")) fail("E_EXPORT_OUTPUT_INVALID", "o destino contém caractere NUL; escolha outro nome ou caminho");
    const output = isAbsolute(requested.trim()) ? resolve(requested.trim()) : resolve(entryDir, requested.trim());
    if (extname(output).toLowerCase() !== `.${container}`) {
      fail("E_EXPORT_OUTPUT_INVALID", `o destino de ${cover ? "uma capa AVIF" : codec} precisa terminar em .${container}`);
    }
    if (pathKey(output) === pathKey(sourceEntry)) fail("E_EXPORT_OUTPUT_INVALID", "o destino não pode ser o próprio arquivo da composição");
    if ([...jobs.values()].some(job => (job.status === "queued" || job.status === "running") && pathKey(job.output) === pathKey(output))) {
      throw new ExportError(409, "E_EXPORT_DESTINATION_RESERVED", `${basename(output)} já é o destino de um item ativo ou na fila. Escolha outro nome.`);
    }

    // O que está em disco agora: edição pendente no navegador não conta (o botão já bloqueia isso).
    const source = await readFile(sourceEntry, "utf8");
    if (batchItem?.revision !== undefined && batchItem.revision !== fingerprint(source)) {
      throw new ExportError(409, "E_EXPORT_STALE", "A sequência mudou. Atualize a lista e confira as opções de exportação.");
    }
    const composition = loadComposition(source);
    if (!composition.ok) {
      throw new ExportError(
        400,
        "E_CONTRACT_INVALID",
        "o contrato da composição está inválido; corrija antes de exportar",
        composition.diagnostics,
      );
    }

    await protectSourceMedia(sourceEntry, source, output);

    if (batchItem?.useSelection) {
      if (frameRange !== undefined) fail("E_FRAME_RANGE", "escolha um intervalo explícito ou use as marcas salvas da sequência");
      frameRange = savedExportFrameRange(source);
      if (frameRange === undefined) fail("E_FRAME_RANGE", "a sequência precisa de marcas I/O salvas");
    }
    const revision = request.enqueue === true || cover ? await captureRevision(sourceEntry, source) : undefined;
    const pair = await ffmpegPair();
    // Avisos do FFmpeg e da licença que o CLI imprime no stderr aparecem aqui no job.
    const startWarnings: string[] = [...pair.warnings];
    try {
      await guard({ pair, codec: codec as VideoCodec, onWarning: (warning) => startWarnings.push(`licença: ${warning}`) });
    } catch (error) {
      if (error instanceof EncodePolicyError) throw new ExportError(400, error.code, error.message);
      throw error;
    }

    const overwrite = request.overwrite === true;
    await outputAvailable(output, overwrite);

    const id = randomUUID();
    const queued: ExportJob = {
      id,
      ...(batchItem === undefined ? {} : { sequence: batchItem.sequence }),
      ...(cover ? { kind: "cover" as const, coverFrame } : {}),
      ...omitCaptions,
      ...delivery,
      status: "queued",
      stage: null,
      percent: 0,
      message: null,
      output,
      preset: preset as Preset,
      codec: codec as VideoCodec,
      warnings: startWarnings,
      error: null,
      result: null,
    };
    return schedule(queued, async signal => {
      const readSource = revision === undefined ? undefined : await verifyRevision(revision, signal);
      if (revision !== undefined) await outputAvailable(output, overwrite);
      signal.throwIfAborted();
      const result = await render({
        entry: sourceEntry,
        ...omitCaptions,
        ...delivery,
        ...(cover ? { cover: true } : {}),
        outPath: output,
        ffmpeg: pair.ffmpeg,
        ffprobe: pair.ffprobe,
        codec: codec as VideoCodec,
        preset: preset as Preset,
        vram: request.vram === true,
        ...(request.vram === true ? { gpu: "hardware" as const } : {}),
        strictVram: request.strictVram === true || (frameRange !== undefined && request.vram === true),
        ...(frameRange === undefined ? {} : { frameRange }),
        ...(readSource === undefined ? {} : { readSource, overwrite }),
        signal,
        onWarning: warning => {
          const job = find(id);
          if (active?.id !== id || job?.status !== "running" || job.warnings.includes(warning)) return;
          publish(id, { warnings: [...job.warnings, warning] });
        },
        onProgress: (stage, percent, message) => {
          if (active?.id !== id || find(id)?.status !== "running") return;
          publish(id, { stage, percent, message: message ?? null });
        },
      });
      let sizeBytes: number | null = null;
      const sizeWarnings: string[] = [];
      try { sizeBytes = (await stat(output)).size; }
      catch (error) { sizeWarnings.push(`Não foi possível medir o tamanho do arquivo: ${(error as Error).message}`); }
      publish(id, {
        status: "done",
        stage: "assemble",
        percent: 100,
        message: null,
        warnings: [...startWarnings, ...result.warnings, ...sizeWarnings],
        result: { frames: result.frames, durationSeconds: result.durationSeconds, hasAudio: result.hasAudio, sizeBytes,
          ...(result.outputSize === undefined ? {} : { outputSize: result.outputSize }),
          ...(result.outputFps === undefined ? {} : { outputFps: result.outputFps }),
          ...(result.outputColorProfile === undefined ? {} : { outputColorProfile: result.outputColorProfile }),
          ...(result.videoRoute === undefined ? {} : { videoRoute: result.videoRoute }) },
      });
    });
  };

  const startReview: Exporter["startReview"] = request => admit(false, async () => {
    if (request.allowH264 !== true) fail("E_H264_NOT_OPTED_IN", "aceite explicitamente o uso de H.264 e o aviso de patentes");
    if (typeof request.input !== "string" || !request.input.trim() || request.input.includes("\0") || typeof request.output !== "string" || !request.output.trim() || request.output.includes("\0")) fail("E_BODY_INVALID", "informe origem e destino válidos");
    const input = resolve(entryDir, request.input.trim());
    const output = resolve(entryDir, request.output.trim());
    if (extname(output).toLowerCase() !== ".mp4" || input.toLowerCase() === output.toLowerCase() || output.toLowerCase() === entry.toLowerCase()) fail("E_REVIEW_DESTINATION", "escolha outro arquivo MP4 para a cópia");
    const pair = await ffmpegPair();
    const id = randomUUID();
    const job: ExportJob = { id, kind: "review", status: "queued", stage: null, percent: 0, message: null, output, preset: "standard", codec: "h264", warnings: [...pair.warnings], error: null, result: null };
    return schedule(job, async signal => {
      await (options.review ?? createIphoneReview)({ input, output, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe, allowH264: true, signal });
      publish(id, { status: "done", percent: 100 });
    });
  });

  const cancel = async (id = currentId): Promise<void> => {
    const index = pending.findIndex(task => task.id === id);
    if (index !== -1) {
      const [task] = pending.splice(index, 1);
      publish(task!.id, { status: "canceled", message: "Export cancelado." });
      return;
    }
    if (!active || active.id !== id || find(id)?.status !== "running") {
      throw new ExportError(409, "E_EXPORT_IDLE", "não há export em andamento");
    }
    active.abort.abort();
    await finished;
  };

  const completedOutput = (id?: string): string => {
    const job = find(id);
    if (job?.status !== "done") throw new ExportError(409, "E_EXPORT_NOT_DONE", "o export ainda não terminou");
    return job.output;
  };

  return {
    job: () => find(),
    jobs: () => [...jobs.values()],
    defaults,
    startReview,
    start: async request => {
      if (request.enqueue !== undefined && typeof request.enqueue !== "boolean") fail("E_BODY_INVALID", '"enqueue" precisa ser booleano');
      return admit(request.enqueue === true, () => begin(request));
    },
    startBatch: async items => admit(true, async () => {
      const results: ExportBatchResult[] = [];
      const destinations = new Set<string>();
      for (const item of items) {
        try {
          const output = item.request.output;
          if (typeof output === "string" && destinations.has(pathKey(resolve(entryDir, output.trim())))) {
            throw new ExportError(409, "E_EXPORT_DESTINATION_RESERVED", "O lote contém outro item com esse destino.");
          }
          const queued = await begin({ ...item.request, enqueue: true }, item);
          destinations.add(pathKey(queued.output));
          results.push({ sequence: item.sequence, ...queued });
        } catch (error) {
          const { code, message } = toErrorPayload(error);
          const itemCode = error instanceof ExportError || error instanceof EditError ? error.code : code;
          results.push({ sequence: item.sequence, error: { code: itemCode, message } });
        }
      }
      return results;
    }),
    cancel,
    reveal: async id => reveal(completedOutput(id)),
    open: async id => {
      const file = completedOutput(id);
      const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") throw new ExportError(404, "E_EXPORT_FILE_MISSING", "o arquivo exportado não foi encontrado; verifique o destino");
        throw error;
      });
      if (!info.isFile()) throw new ExportError(400, "E_EXPORT_OUTPUT_INVALID", "o destino não é um arquivo");
      await open(file);
    },
    idle,
    close: async () => {
      closed = true;
      for (const task of pending.splice(0)) publish(task.id, { status: "canceled", message: "Studio encerrado." });
      active?.abort.abort();
      await idle();
    },
  };
}
