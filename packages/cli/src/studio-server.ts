import { sceneGpuPolicy } from "./studio-scene-gpu.ts";
import { createVideoThumbnailer, detectVulkanScenes, generateProxy, ProxyError } from "@frankframes/producer";
import type { ProxyResult } from "@frankframes/producer";
import { runStudioPreviewExtraction, runStudioPrimary, runStudioProxy, StudioProxies, studioVideoStamp } from "./studio-proxy.ts";
import { streamStudioMedia } from "./studio-media-stream.ts";
import { changedLockedTrack, clipKind, clipTrackKey } from "./studio-track-locks.ts";
import { adjustTimeline } from "./studio-timeline-adjust.ts";
import { createGenerationJobs } from "./studio-generate-jobs.ts";
import { createGenerationInspections } from "./studio-generation-inspection.ts";
import { outputFormat } from "./generate-context.ts";
import type { GenerateOptions } from "./generate.ts";
// FrankFrames — proprietário. Ver LICENSE na raiz.
import { parse } from "parse5";

/** `stat` de um caminho que pode não existir; outros erros de FS continuam falhando. */
async function statIfExists(path: string): Promise<Stats | undefined> {
  try { return await stat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
import type { Stats } from "node:fs";
import { createReadStream, readFileSync, realpathSync, renameSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import type { FSWatcher } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { statIfPresent } from "./fs-util.ts";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { clipSourceTimeAt, clipTimelineTimeAt, describePresets, emitEasing, listPresets, loadComposition, parseComposition, parseMotionValue, parseVideoGrade, parseVideoOverlay, resolveCurve, sampleTracks, sourceTimeAt, speedAt, springSettleSeconds, timelineTimeAt, videoGradeActive } from "@frankframes/contract";
import type { MotionKind, MotionSource, ResolvedClip, VideoOverlay } from "@frankframes/contract";
import { FONT_CATALOG, fontFileName, MediaRotationError, assetPath, injectEngine, warnCleanup } from "@frankframes/engine";
import type { PreviewAudioConfig, VideoOrientation } from "@frankframes/engine";
import {
  analyzeFaces, faceComposition, identifyFaceSource, trackFaces,
  clipLinkGroups, linkClips, unlinkClips, linkedClipMembers, splitLinkedClips, duplicateLinkedClips, removeTimelineInterval, insertFreezeFrame, setPlaybackDirection, setSpeedCurve,
  MAX_CUBE_BYTES, parseCubeLut, readProjectCube,
  buildCaptionComposition,
  applyVariables, collectVariables, VariableError,
  changeCaptionPreset,
  changeCaptionShadow,
  changeCaptionPosition,
  changeCaptionAlignment,
  changeCaptionTextAlignment,
  changeCaptionFontSize,
  changeCaptionFont,
  changeCaptionTextColor,
  changeCaptionHighlightColor,
  changeCaptionBackground,
  changeCaptionStroke,
  CAPTION_STYLES,
  applyStudioClipPatch, applyPatches,
  applyTransition,
  annotateStudioLayers,
  duplicateStudioLayer,
  authoredClipText,
  authoredClipLabels,
  parseTextFormatEdits, TextFormatError, TEXT_FORMAT_ATTR,
  editCaptionText,
  insertCaptionPause,
  removeCaptionInterval,
  shiftCaptions,
  editCaptionTiming,
  splitCaption,
  mergeCaptions,
  editKeyframes,
  copyClipMotion,
  editStudioLayer,
  separateStudioBackground,
  EditError,
  explicitClipIds,
  hasCaptionMeta,
  mergeKeyframePoints,
  compileComposition,
  MAX_DEPTH,
  prepare,
  probeVram,
  physicalVideoGpuPolicy,
  toErrorPayload,
  PreviewAudioError,
  readCaptionFile,
  renderPreviewAudio,
  resolveFfmpeg,
  editMulticam,
  extractClipAudio,
  fadeAudioTrack,
  frameCountFor,
  splitClip,
  deleteClip,
  duplicateClip,
  locateClip,
  topLevelClip,
  editComposition,
  readCompositionFrameRange,
  readCompositionMarkers,
  readCompositionTrackLocks,
  trimClipStart,
} from "@frankframes/producer";
import type { AuthoredLayer, ClipPatch, CompositionPatch, FfmpegPair, KeyframeRequest, PreparedComposition } from "@frankframes/producer";
import { UnknownBlockError, installBlock, listBlocks, motionThumbPath } from "@frankframes/catalog";
import { ExportError, createExporter, exportFrameRange, exportOutputColorProfile, exportOutputFps, exportOutputSize, exportTargetVideoBitrate, savedExportFrameRange } from "./studio-export.ts";
import { captionsSrt, captionsSrtCanReimport } from "./studio/inspector.js";
import { HistoryStaleError } from "./studio-history.ts";
import { StudioProjectHistory } from "./studio-project-history.ts";
import { createStudioProject, resolveStudioProject, StudioProjectError, StudioProjects } from "./studio-projects.ts";
import { parseChangeManifest, TransactionConflictError } from "./studio-change-manifest.ts";
import { JournalError, readJournal, withJournalLock } from "./studio-transaction-journal.ts";
import { BrandKitError, brandMarkup, brandMetadata, brandObject, brandRaster, brandStickerRef, listBrandKits, maxStickerBytes, parseBrandAsset, readBrandKit, readBrandSticker, saveBrandKit, storeBrandSticker } from "./studio-brand.ts";
import { planIndependentBlockCopy } from "./studio-duplicate-block.ts";
import { inlineCopyStyles } from "./studio-copy-styles.ts";
import { pendingTransaction, readTransactionFile, recoverTransaction } from "./studio-transaction.ts";
import { findRelocatedPartialJournal } from "./studio-relocated-journal.ts";
import { planTranscriptCuts, resolveProvider, TranscribeError, transcriptReviewWords, wordsToTimeline } from "@frankframes/transcribe";
import type { ProviderConfig, Segment, Word } from "@frankframes/transcribe";
import { discoverCachedModels, isModelId, resolveCachedModel } from "./studio-models.ts";
import { studioTranscribeConfig } from "./studio-transcribe-config.ts";
import { WaveformError, waveformFor } from "./studio-waveform.ts";
import { syncMulticamAudio } from "./studio-multicam.ts";
import {
  BLOCKS_DIR,
  COMPOSITIONS_DIR,
  IMAGE_SECONDS,
  MediaUploadError,
  isSubCompositionFile,
  measureMedia,
  mediaKind,
  mediaMarkup,
  storeMedia,
  subCompositionMarkup,
  supportedExtensions,
} from "./studio-media.ts";

export interface StudioServer {
  url: string;
  close: () => Promise<void>;
}

export interface StudioOptions {
  entry: string;
  /** Implementações isoladas para testar geração sem chamar o agente externo. */
  generateRun?: typeof import("./generate.ts").runGenerate;
  generateAgent?: GenerateOptions["agent"];
  generateRoot?: string;
  generationInspection?: Omit<Parameters<typeof createGenerationInspections>[0], "entry" | "readSource">;
  exportOptions?: Omit<import("./studio-export.ts").ExporterOptions, "entry" | "onEvent">;
  port?: number;
  /** Cache dos mixes de preview; padrão `cache/preview-audio` do FRANKFRAMES_HOME. */
  audioCacheDir?: string;
  /** Cache das waveforms; padrão `cache/waveform` do FRANKFRAMES_HOME. */
  waveformCacheDir?: string;
  /** Biblioteca de identidade compartilhada, isolável nos testes. */
  brandKitDir?: string;
  projectStoreDir?: string;
  rememberProject?: boolean;
  transcribeProvider?: typeof resolveProvider;
  reframeAnalyze?: typeof analyzeFaces;
  transcribeMeasure?: (source: string, signal: AbortSignal) => Promise<number>;
  transcribeExtract?: (source: string, offset: number, duration: number, signal: AbortSignal, run: (file: string) => Promise<void>) => Promise<void>;
  /** Instrumentação para testar mudanças da mídia enquanto a aplicação aguarda a fila. */
  beforeTranscriptionQueue?: () => Promise<void>;
  /** Cache isolado para testes. */
  modelCacheDir?: string;
  /** Permite controlar a medição da biblioteca em testes. */
  measureLibraryMedia?: (file: string, kind: "audio" | "video") => Promise<number>;
  proxyCacheDir?: string;
  thumbnailCacheDir?: string;
  proxyGenerate?: (file: string, signal: AbortSignal) => Promise<ProxyResult>;
  /** Instrumentação para testes da espera por recursos de proxy. */
  onProxyQueued?: () => void;
  /** Instrumentação para testes da preparação do preview. */
  beforePreviewAudio?: () => Promise<void>;
  /** Instrumentação isolada da detecção de cenas em testes. */
  sceneTestHooks?: { beforeListener?: (res: ServerResponse) => Promise<void>; policy: () => Promise<"nvidia" | "cpu">; detect: (signal: AbortSignal) => Promise<Awaited<ReturnType<typeof detectVulkanScenes>>> };
}

const STUDIO_DIR = fileURLToPath(new URL("./studio/", import.meta.url));
const STUDIO_FILES: Record<string, string> = {
  "/": "index.html",
  "/index.html": "index.html",
  "/app.js": "app.js",
  "/timeline-math.js": "timeline-math.js",
  "/motion.js": "motion.js",
  "/curve-editor.js": "curve-editor.js",
  "/composition.js": "composition.js",
  "/inspector.js": "inspector.js",
  "/layers.js": "layers.js",
  "/brand.js": "brand.js",
  "/projects.js": "projects.js",
  "/text-format.js": "text-format.js",
  "/transcript-review.js": "transcript-review.js",
  "/speed-editor.js": "speed-editor.js",
  "/color-editor.js": "color-editor.js",
  "/overlay-editor.js": "overlay-editor.js",
  "/player-fit.js": "player-fit.js",
  "/style.css": "style.css",
};
const MEDIA_PREFIX = "/__ff_media/";
/** Miniaturas GIF dos presets de motion (`<preset>.gif`), do catálogo. */
const MOTION_PREFIX = "/__ff_motion/";
const MOTION_KINDS: readonly MotionKind[] = ["enter", "exit", "emphasis", "camera", "transition"];
const FONTS_PREFIX = "/__ff_fonts/";
const AUDIO_PREFIX = "/__ff_audio/";
const AUDIO_NAME = /^[0-9a-f]{64}\.wav$/;
/** Arquivos do projeto (ex.: `assets/`) vistos pelo preview via `<base>`. */
const SITE_PREFIX = "/__ff_site/";
const MAX_BODY_BYTES = 1024 * 1024;

interface StudioLayer {
  data: Omit<AuthoredLayer, "ordinal"> & { revision: string; sourceId: string };
  file: string;
  ordinal: number;
}

function sourceRevision(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

export async function hashMedia(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function parseTextParts(input: unknown): NonNullable<ClipPatch["textParts"]> {
  if (!Array.isArray(input)) throw new ReplyError(400, "E_TEXT_NOT_EDITABLE", "os trechos precisam ser uma lista");
  return input.map((item: unknown) => {
    const { index, original, text } = objectBody(item);
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 ||
      typeof original !== "string" || typeof text !== "string") {
      throw new ReplyError(400, "E_TEXT_NOT_EDITABLE", "trecho de texto inválido");
    }
    return { index, original, text };
  });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

/** Erro com status HTTP e código estável; nunca vira 200. */
class ReplyError extends Error {
  readonly status: number;
  readonly code: string;
  readonly diagnostics?: unknown;

  constructor(status: number, code: string, message: string, diagnostics?: unknown) {
    super(message);
    this.name = "ReplyError";
    this.status = status;
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

function send(res: ServerResponse, status: number, body: string | Buffer, contentType: string): void {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, `${JSON.stringify(value)}\n`, "application/json; charset=utf-8");
}

/** Resolve `relative` abaixo de `root`; `undefined` quando escapa da raiz. */
function inside(root: string, relative: string): string | undefined {
  const target = resolve(root, relative);
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep) ? target : undefined;
}

/** Erro cujo `hint` acionável chega ao Studio dentro de `diagnostics`. */
function hintedError(status: number, code: string, message: string, hint: string | undefined): ReplyError {
  return new ReplyError(status, code, message, [{ code, severity: "error", message, ...(hint === undefined ? {} : { hint }) }]);
}

/** Roda uma leitura ou edição de legendas e devolve a recusa do producer com o código e o hint dela. */
function captionsStep<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (!(error instanceof EditError)) throw error;
    throw hintedError(error.code === "E_CAPTIONS_CUE_NOT_FOUND" ? 404 : 400, error.code, error.message, error.hint);
  }
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return "E_STUDIO";
}

async function bodyJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new ReplyError(413, "E_BODY_TOO_LARGE", "corpo acima de 1 MB");
    chunks.push(buffer);
  }
  if (size === 0) return {};
  let text: string;
  try {
    text = Buffer.concat(chunks).toString("utf8");
  } catch (error) {
    throw new ReplyError(400, "E_BODY_INVALID", `corpo ilegível: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new ReplyError(400, "E_BODY_INVALID", `corpo não é JSON válido: ${(error as Error).message}`);
  }
}

function objectBody(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ReplyError(400, "E_BODY_INVALID", "corpo precisa ser um objeto JSON");
  }
  return body as Record<string, unknown>;
}

interface FlatClip {
  clip: ResolvedClip;
  /** Id do clip pai (host de sub-composição) ou `null` na raiz. */
  parentId: string | null;
}

function flattenClips(clips: ResolvedClip[]): FlatClip[] {
  const out: FlatClip[] = [];
  const visit = (list: ResolvedClip[], parentId: string | null): void => {
    for (const clip of list) {
      out.push({ clip, parentId });
      visit(clip.children, clip.id);
    }
  };
  visit(clips, null);
  return out;
}

/** Um atributo de motion como o Studio o mostra: texto bruto e, se a gramática fecha, preset e chaves. */
interface MotionEntry {
  raw: string;
  /** `null` quando o texto não segue `preset chave=valor` (o contrato aponta o erro). */
  preset: string | null;
  params: Record<string, string>;
}

/**
 * Motion do elemento do próprio clip (ordinal 0) para o inspetor. Fonte passiva (só `style`, sem atributo)
 * não tem chave em `attrs`, então não vira entrada. Leitura apenas: a escrita passa por `POST /api/clips/<id>`.
 */
function motionOf(source: MotionSource): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const kind of MOTION_KINDS) {
    const raw = source.attrs[kind];
    if (raw === undefined) continue;
    const parsed = parseMotionValue(raw);
    const entry: MotionEntry = parsed.ok ? { raw, preset: parsed.preset, params: parsed.params } : { raw, preset: null, params: {} };
    out[kind] = entry;
  }
  if (source.split !== undefined) {
    const { mode, order, stagger, explicit } = source.split;
    out["split"] = { mode, order, stagger, explicit };
  }
  return out;
}

/**
 * `transition` ganha a sobreposição (`dur`, o deslocamento negativo de `data-start`) e o parceiro A (o id
 * referenciado). Só leitura: a escrita é `POST /api/clips/<id>/transition`.
 */
function withTransition(motion: Record<string, unknown>, clip: ResolvedClip): Record<string, unknown> {
  const entry = motion["transition"] as MotionEntry | undefined;
  if (entry === undefined) return motion;
  const expr = clip.startExpr;
  return {
    ...motion,
    transition: {
      ...entry,
      dur: expr.kind === "reference" && expr.offset < 0 ? Math.round(-expr.offset * 1e6) / 1e6 : null,
      partner: expr.kind === "reference" ? expr.refId : null,
    },
  };
}

function clipDuration(clip: ResolvedClip): number | null {
  if (clip.authoredDuration !== undefined) return clip.authoredDuration;
  if (clip.start !== undefined && clip.end !== undefined) return clip.end - clip.start;
  return null;
}

interface RootClose {
  index: number;
  tag: string;
}

/** Índice da tag de fechamento do elemento marcado com `data-composition-id`. */
function findRootClose(source: string): RootClose | null {
  const start = /<([a-zA-Z][\w:-]*)\b[^>]*\bdata-composition-id\s*=[^>]*>/.exec(source);
  if (start === null) return null;
  const tag = (start[1] ?? "").toLowerCase();
  const scan = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  scan.lastIndex = (start.index ?? 0) + start[0].length;
  let depth = 1;
  for (let match = scan.exec(source); match !== null; match = scan.exec(source)) {
    if (match[1] === "/") {
      depth -= 1;
      if (depth === 0) return { index: match.index, tag };
    } else if (!match[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return null;
}

function nextClipId(source: string): string {
  let max = 0;
  for (const match of source.matchAll(/\bdata-clip-id\s*=\s*["']clip-(\d+)["']/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > max) max = value;
  }
  const used = new Set(
    [...source.matchAll(/\bdata-clip-id\s*=\s*["']([^"']+)["']/g)].map((match) => match[1] ?? ""),
  );
  let n = max + 1;
  while (used.has(`clip-${n}`)) n += 1;
  return `clip-${n}`;
}

function numeric(record: Record<string, unknown>, field: string): number {
  const value = record[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ReplyError(400, "E_BODY_INVALID", `"${field}" precisa ser número`);
  }
  return value;
}

export async function startStudio(options: StudioOptions, sharedProjects?: StudioProjects): Promise<StudioServer> {
  const entryPath = resolve(options.entry);
  const entryDir = dirname(entryPath);
  const entryName = basename(entryPath);
  const generation = createGenerationJobs({ root: options.generateRoot, run: options.generateRun, agent: options.generateAgent });
  const generationMedia = new Map<string, { root: string; dirs: Set<string> }>();
  const audioCacheDir = resolve(options.audioCacheDir ?? assetPath("cache", "preview-audio"));
  const brandRoot = resolve(options.brandKitDir ?? assetPath("brand-kits"));
  const waveformCacheDir = options.waveformCacheDir === undefined ? undefined : resolve(options.waveformCacheDir);
  const port = options.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`porta inválida: ${String(options.port)}`);
  }
  const info = await stat(entryPath).catch((error: NodeJS.ErrnoException) => {
    throw new Error(`entrada inacessível: ${entryPath} (${error.code ?? error.message})`, { cause: error });
  });
  if (!info.isFile()) throw new Error(`entrada não é arquivo: ${entryPath}`);
  const canonicalEntry = await realpath(entryPath);
  const projects = sharedProjects ?? new StudioProjects(resolve(options.projectStoreDir ?? assetPath("studio-projects")));
  let projectRemembered = sharedProjects !== undefined;
  const transactionDir = join(tmpdir(), "frankframes-studio-transactions", createHash("sha256").update(await realpath(entryDir)).digest("hex"));
  await mkdir(transactionDir, { recursive: true });
  // A pasta pode ter sido renomeada após uma queda. Segure primeiro o journal
  // da localização atual para impedir que outra sessão escreva durante a recuperação.
  withJournalLock(transactionDir, () => {
    let marker;
    try { marker = pendingTransaction(entryDir); }
    catch(error) {
      if(error instanceof JournalError && error.code === "E_JOURNAL_INVALID") {
        if(readJournal(transactionDir)) return;
        const origin=findRelocatedPartialJournal(entryDir,join(tmpdir(),"frankframes-studio-transactions"));
        if(origin){recoverTransaction(entryDir,origin,undefined,{allowMoved:true});return;}
      }
      throw error;
    }
    if (!marker || marker.journal === realpathSync(transactionDir)) return;
    const expected = join(tmpdir(), "frankframes-studio-transactions", createHash("sha256").update(marker.project).digest("hex"));
    let origin: string;
    try { origin = realpathSync(expected); }
    catch { throw new JournalError("E_JOURNAL_MISSING", "o journal da transação pendente não foi encontrado; preserve o projeto para recuperação"); }
    if (origin !== marker.journal) throw new JournalError("E_JOURNAL_PROJECT", "local do journal não corresponde ao projeto original");
    recoverTransaction(entryDir, origin, undefined, { allowMoved: true });
  });
  recoverTransaction(entryDir, transactionDir, undefined, { allowAbsent: true });

  type Pending = {
    clipId: string; revision: string; file: string; sourcePath: string; mediaHash: string;
    provider: NonNullable<ProviderConfig["provider"]>; canTranslate: boolean; segments: Segment[]; words: Word[]; uncertainWords?: Word[];
  };
  // Guardar JSON limita também a sobrecarga de muitos objetos pequenos.
  const pendingTranscriptions = new Map<string, { json: string; expires: number; timer: NodeJS.Timeout }>();
  const pendingReframes = new Map<string, {
    revision: string; file: string; media: string; identity: string; expires: number;
    offset: number; duration: number; tracks: ReturnType<typeof trackFaces>;
    audio: { hasAudio?: boolean; volume?: number };
  }>();
  let reframeRunning = false;
  let pendingBytes = 0;
  const removePending = (token: string) => {
    const item = pendingTranscriptions.get(token);
    if (!item) return;
    clearTimeout(item.timer);
    pendingBytes -= item.json.length * 2;
    pendingTranscriptions.delete(token);
  };
  const savePending = (token: string, pending: Pending) => {
    const json = JSON.stringify(pending);
    const bytes = json.length * 2;
    if (bytes > 8 * 1024 * 1024) throw hintedError(413, "E_TRANSCRIBE_TOO_LARGE", "Transcrição grande demais para revisão.", "Transcreva um arquivo menor ou divida a mídia e tente novamente.");
    while (pendingTranscriptions.size >= 32 || pendingBytes + bytes > 8 * 1024 * 1024) removePending(pendingTranscriptions.keys().next().value!);
    const expires = Date.now() + 30 * 60 * 1000;
    const timer = setTimeout(() => removePending(token), 30 * 60 * 1000);
    timer.unref();
    pendingTranscriptions.set(token, { json, expires, timer });
    pendingBytes += bytes;
  };
  const clients = new Set<ServerResponse>();
  let watcher: FSWatcher | undefined;
  let debounce: NodeJS.Timeout | undefined;
  const previewLifetime = new AbortController();
  let preview: { mtimeMs: number; revision: number; proxyKey: string; prepared: PreparedComposition; html: string; layers: Map<string, StudioLayer>; interpolated: Map<string, { file: string; source: string; stamp: string }>; luts: Map<string,string> } | undefined;
  /** Escritas fora do arquivo de entrada (legendas): o `mtime` dele não muda, então o cache do preview conta aqui. */
  let revision = 0;
  const history = new StudioProjectHistory(entryDir, transactionDir, entryPath);
  let mutations: Promise<unknown> = Promise.resolve();
  let ffmpegPending: Promise<FfmpegPair> | undefined;

  /** Uma escrita por vez: leitura-modificação-escrita do mesmo arquivo não pode intercalar. */
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = mutations.then(task, task);
    // ignora-erro: o erro volta a quem chamou por `run` (retornado); aqui só a fila segue para a próxima escrita
    mutations = run.catch(() => undefined);
    return run;
  };

  // Uma transação pode substituir a entrada e subcomposições. Feche os handles HTML abertos
  // deste Studio antes de publicar, inclusive no Windows, que pode recusar a troca em uso.
  const fileQueues = new Map<string, Promise<void>>();
  const fileSerial = async <T>(file: string, task: () => Promise<T>): Promise<T> => {
    const key = /\.html?$/i.test(file) ? entryPath : resolve(file);
    const previous = fileQueues.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(() => undefined, () => undefined);
    fileQueues.set(key, tail);
    try { return await run; }
    finally { if (fileQueues.get(key) === tail) fileQueues.delete(key); }
  };
  function readLocked(file: string): Promise<Buffer>;
  function readLocked(file: string, encoding: "utf8"): Promise<string>;
  function readLocked(file: string, encoding?: "utf8"): Promise<string | Buffer> {
    return fileSerial<string | Buffer>(file, () => encoding ? readFile(file, encoding) : readFile(file));
  }

  const generationInspections = createGenerationInspections({ ...options.generationInspection, entry: entryPath, readSource: file => readLocked(file, "utf8") });

  const ffmpegPair = (): Promise<FfmpegPair> => {
    const pending = ffmpegPending ?? resolveFfmpeg();
    // Falha não fica em cache: a próxima importação ou waveform tenta resolver de novo.
    ffmpegPending = pending;
    pending.catch(() => {
      if (ffmpegPending === pending) ffmpegPending = undefined;
    });
    return pending;
  };

  const ffprobePath = (): Promise<string> => ffmpegPair().then((pair) => pair.ffprobe);
  const proxies = new StudioProxies();
  const makeThumbnail = createVideoThumbnailer();

  /** Export do arquivo salvo (EDT-46). O progresso chega aos navegadores como `event: export`. */
  const exporter = createExporter({
    ...options.exportOptions,
    entry: entryPath,
    onEvent: (job) => {
      for (const client of clients) client.write(`event: export
data: ${JSON.stringify(job)}

`);
    },
  });

  const scheduleChange = (): void => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = undefined;
      for (const client of clients) client.write("data: change\n\n");
    }, 80);
    debounce.unref();
  };

  const ensureWatcher = (): void => {
    if (watcher !== undefined) return;
    watcher = watch(entryDir, (_event, filename) => {
      if (filename !== null && String(filename) !== entryName) return;
      scheduleChange();
    });
    watcher.on("error", (error: Error) => {
      process.stderr.write(`studio: watcher falhou: ${error.message}\n`);
    });
  };

  const safeProjectFile = async (file: string): Promise<void> => {
    const root = await realpath(entryDir);
    let parent: string;
    try { parent = await realpath(dirname(file)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (!inside(root, relative(root, parent))) throw new ReplyError(400, "E_PATH_UNSAFE", "Caminho fora da pasta da composição.");
    try {
      const info = await lstat(file);
      if (info.isSymbolicLink() || !inside(root, relative(root, await realpath(file)))) throw new ReplyError(400, "E_PATH_UNSAFE", "Caminho de arquivo inseguro.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  };

  const overlayPresetsPath = join(entryDir, ".frankframes-overlay-presets.json");
  const presetName = (value: unknown): value is string => typeof value === "string" && value === value.trim() && value.length >= 1 && value.length <= 80 && !/[\x00-\x1f]/.test(value);
  const overlayPresets = (): Array<{ name: string; overlay: VideoOverlay }> => {
    let value: unknown;
    try { value = JSON.parse(readFileSync(overlayPresetsPath, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new ReplyError(400, "E_VIDEO_OVERLAY_INVALID", "O arquivo de modelos de sobreposição está ilegível.");
    }
    if (!Array.isArray(value) || value.length > 64 || value.some(item => !item || !presetName(item.name) || !parseVideoOverlay(item.overlay))) {
      throw new ReplyError(400, "E_VIDEO_OVERLAY_INVALID", "O arquivo contém modelos de sobreposição inválidos.");
    }
    return value;
  };

  const updateOverlayPreset = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { name, overlay } = objectBody(await bodyJson(req));
    const settings = overlay === null ? null : parseVideoOverlay(overlay);
    if (!presetName(name) || settings === undefined) throw new ReplyError(400, "E_VIDEO_OVERLAY_INVALID", "Informe um nome e valores válidos para o modelo.");
    await safeProjectFile(overlayPresetsPath);
    const presets = withJournalLock(transactionDir, () => {
      const items = overlayPresets();
      const position = items.findIndex(item => item.name.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"));
      if (settings === null) {
        if (position < 0) return items;
        items.splice(position, 1);
      } else {
        if (position >= 0) throw new ReplyError(409, "E_VIDEO_OVERLAY_INVALID", "Já existe um modelo com esse nome.");
        if (items.length >= 64) throw new ReplyError(400, "E_VIDEO_OVERLAY_INVALID", "Exclua um modelo para salvar outro neste projeto.");
        items.push({ name, overlay: settings });
      }
      items.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
      const temporary = `${overlayPresetsPath}.${crypto.randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify(items, null, 2) + "\n", { flag: "wx" });
        renameSync(temporary, overlayPresetsPath);
      } finally {
        try { unlinkSync(temporary); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnCleanup(temporary, error); }
      }
      return items;
    });
    sendJson(res, 200, { presets });
  };

  /** O watcher só olha o arquivo de entrada: escrita em sub-composição recarrega o preview por aqui. */
  const subCompositionChanged = (): void => {
    revision += 1;
    scheduleChange();
  };

  /** Grava uma versão nova e registra no histórico. */
  const protectedTracks = (source: string): Set<string> => new Set(readCompositionTrackLocks(source));
  const lockedTrackError = () => new ReplyError(409, "E_TRACK_LOCKED", "A edição afetaria um clipe em faixa bloqueada. Desbloqueie a faixa para editar.");
  const protectTrackEdit = async (before: string, after: string, files: string[] = []): Promise<void> => {
    const locks = protectedTracks(before);
    if (!locks.size) return;
    if (before !== after && changedLockedTrack(before, after, locks)) throw lockedTrackError();
    if (!files.length) return;
    const editedFiles = new Set(files);
    const visited = new Map<string, number>();
    const visit = async (clips: ResolvedClip[], depth: number): Promise<void> => {
      for (const clip of clips) {
        await visit(clip.children, depth);
        if (!clip.src) continue;
        const path = subCompositionPath(clip.src);
        if (!path || (visited.get(path) ?? Infinity) <= depth) continue;
        if (editedFiles.has(path)) throw lockedTrackError();
        if (depth >= MAX_DEPTH) continue;
        visited.set(path, depth);
        await safeProjectFile(path);
        const html = await readIfPresent(path);
        if (html !== undefined) await visit(loadComposition(html).clips, depth + 1);
      }
    };
    await visit(loadComposition(before).clips.filter(clip => locks.has(clipTrackKey(clip))), 0);
  };

  const commit = async (label: string, before: string, after: string, file = entryPath, editLinkMembership = false): Promise<void> => {
    if (file === entryPath && !editLinkMembership) preserveLinkedTiming(before, after);
    const root = file === entryPath ? before : await readLocked(entryPath, "utf8");
    await protectTrackEdit(root, file === entryPath ? after : root, file === entryPath ? [] : [file]);
    await fileSerial(entryPath, async () => { history.edit(label, file, before, after); });
    if (file !== entryPath) subCompositionChanged();
  };

  const discardUnattached = (file: string, src: string): void => {
    try {
      withJournalLock(transactionDir, () => {
        const pending = readJournal(transactionDir);
        if (pending?.manifest.changes.some(change => change.after?.includes(src))) return;
        if (readTransactionFile(entryDir, entryName)?.includes(src)) return;
        unlinkSync(file);
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnCleanup(file, error);
    }
  };

  const validated = (next: string, message: string): ReturnType<typeof loadComposition> => {
    const composition = loadComposition(next);
    if (!composition.ok) throw new ReplyError(400, "E_CONTRACT_INVALID", message, composition.diagnostics);
    return composition;
  };

  const durationOf = (composition: ReturnType<typeof loadComposition>): number | null =>
    composition.duration.kind === "unresolved" ? null : composition.duration.seconds;

  /** Separa pintura de texto apenas mediante revisão e validação da composição. */
  const separateBackground = async (req: IncomingMessage, res: ServerResponse, duplicate = false): Promise<void> => {
    const { id, revision: expected } = objectBody(await bodyJson(req));
    if (typeof id !== "string" || typeof expected !== "string") throw new ReplyError(400, "E_BODY_INVALID", "informe a camada e sua revisão");
    const { layers } = await loadPreview();
    const layer = layers.get(id);
    if (!layer) throw new ReplyError(404, "E_CLIP_NOT_FOUND", "camada não encontrada");
    await safeProjectFile(layer.file);
    const root = layer.file === entryPath ? undefined : await readLocked(entryPath, "utf8");
    if (root !== undefined) await exclusiveCaption(root, layer.file, "layer");
    const source = await readLocked(layer.file, "utf8");
    if (expected !== sourceRevision(source) || expected !== layer.data.revision) throw new ReplyError(409, "E_HISTORY_STALE", "a camada mudou; selecione-a novamente");
    let next: string;
    try { next = duplicate ? duplicateStudioLayer(source, layer.ordinal) : separateStudioBackground(source, layer.ordinal); }
    catch (error) { if (error instanceof EditError) throw new ReplyError(400, error.code, error.message); throw error; }
    await validatedTree(root ?? next, "a separação deixaria a composição inválida", root === undefined ? undefined : new Map([[layer.file, next]]));
    await safeProjectFile(layer.file);
    if (await readLocked(layer.file, "utf8") !== source || (root !== undefined && await readLocked(entryPath, "utf8") !== root)) throw new ReplyError(409, "E_HISTORY_STALE", "a composição mudou durante a separação");
    if (root !== undefined) await exclusiveCaption(root, layer.file, "layer");
    await commit(duplicate ? "duplicar camada" : "separar fundo", source, next, layer.file);
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), history: history.state() });
  };

  /**
   * Mix do preview (o mesmo grafo do render). Falha do mix não derruba o vídeo: vira `{error}`
   * e aparece na barra do preview.
   */
  const previewAudioConfig = async (prepared: PreparedComposition): Promise<PreviewAudioConfig | null> => {
    const started = performance.now();
    try {
      const { ffmpeg } = await resolveFfmpeg();
      const result = await renderPreviewAudio({ prepared, ffmpeg, cacheDir: audioCacheDir });
      if (result === null) return null;
      if ("disabled" in result) return { disabled: result.disabled };
      process.stderr.write(
        `studio: áudio do preview ${result.key.slice(0, 8)} ${result.cached ? "do cache" : "mixado"} em ${Math.round(performance.now() - started)} ms\n`,
      );
      for (const warning of result.warnings) process.stderr.write(`studio: áudio: ${warning}\n`);
      return { src: `${AUDIO_PREFIX}${result.key}.wav`, warnings: result.warnings };
    } catch (error) {
      const text = error instanceof PreviewAudioError ? `${error.code}: ${error.message} (${error.hint})` : `E_PREVIEW_AUDIO: ${(error as Error).message}`;
      process.stderr.write(`studio: ${text}\n`);
      return { error: text };
    }
  };

  const lutsUnchanged = async (luts: Map<string,string>): Promise<boolean> => {
    for (const [file, stamp] of luts) if (await studioVideoStamp(file) !== stamp) return false;
    return true;
  };
  const loadPreview = async (): Promise<NonNullable<typeof preview>> => {
    const current = await stat(entryPath);
    const activeProxies = await proxies.snapshot();
    const proxyKey = JSON.stringify([...activeProxies].map(([file, proxy]) => [file, proxy.key]).sort());
    // Lida antes do `prepare`: uma escrita durante a preparação deixa o cache vencido.
    const seen = revision;
    const cached = preview;
    if (cached !== undefined && cached.mtimeMs === current.mtimeMs && cached.revision === seen && cached.proxyKey === proxyKey && await lutsUnchanged(cached.luts) && preview === cached) {
      return cached;
    }
    const layers = new Map<string, StudioLayer>();
    const interpolated = new Map<string, { file: string; source: string; stamp: string }>();
    const luts = new Map<string,string>();
    const prepared = await prepare({
      entry: entryPath,
      readGradeLut: async (root, src) => {
        const file = inside(root, src);
        if (!file) throw new Error("A LUT deve estar dentro do projeto.");
        const before = await studioVideoStamp(file);
        const cube = await readProjectCube(root, src);
        if (!before || before !== await studioVideoStamp(file)) throw new ProxyError("E_PROXY_CHANGED", "A LUT mudou durante a leitura.", "Atualize a prévia.");
        luts.set(file, before);
        return cube;
      },
      previewProxyFor: file => activeProxies.get(file),
      schedulePreviewProxyExtraction: runStudioPreviewExtraction,
      previewInterpolatedProxy: async (source, interpolation) => {
        const stamp = await studioVideoStamp(source);
        if (!stamp) throw new ProxyError("E_PROXY_SOURCE", "Arquivo de vídeo ausente.", "Atualize a Biblioteca.");
        const pair = await resolveFfmpeg();
        const proxy = await runStudioPreviewExtraction(signal => generateProxy({ ...pair, source, interpolation, cacheDir: options.proxyCacheDir ?? assetPath("cache", "proxies"), signal }), previewLifetime.signal);
        if (await studioVideoStamp(source) !== stamp) throw new ProxyError("E_PROXY_CHANGED", "O vídeo foi substituído durante a geração.", "Atualize a Biblioteca e tente novamente.");
        interpolated.set(proxy.key, { file: proxy.file, source, stamp });
        return proxy;
      },
      signal: previewLifetime.signal,
      readSource: (file) => readLocked(file, "utf8"),
      annotateSource: (source, file, host) => {
        if (file !== entryPath && host === undefined) return source;
        const digest = sourceRevision(source);
        const sourceId = sourceRevision(file);
        const parent = host ? layers.get(host) : undefined;
        const annotated = annotateStudioLayers(source, host ? host + "." : "", parent ? parent.data.depth + 1 : 0);
        for (const { ordinal, ...data } of annotated.layers) {
          layers.set(data.id, { data: { ...data, revision: digest, sourceId }, file, ordinal });
        }
        return annotated.html;
      },
    });
    await options.beforePreviewAudio?.();
    const audio = await previewAudioConfig(prepared);
    if (!await lutsUnchanged(luts)) throw new ProxyError("E_PROXY_CHANGED", "A LUT mudou durante a preparação.", "Atualize a prévia.");
    const html = injectEngine(prepared.compiledHtml, {
      manifest: prepared.manifest,
      fontsBase: "/__ff_fonts",
      live: true,
      ...(audio !== null ? { audio } : {}),
      // O Studio recarrega pelo próprio /api/events; a barra não abre /__ff_reload (404 aqui).
      // `autoplay: false`: o Studio abre pausado no 0 (§9d); só a recarga pós-edição restaura o play.
      preview: { fps: prepared.fps, frames: prepared.totalFrames, id: prepared.composition.id, reload: false, autoplay: false, clickToToggle: true },
    }).replace(/<head[^>]*>/i, (head) => `${head}<base href="${SITE_PREFIX}">`);
    preview = { mtimeMs: current.mtimeMs, revision: seen, proxyKey, prepared, html, layers, interpolated, luts };
    return preview;
  };

  const serveStatic = async (res: ServerResponse, pathname: string): Promise<void> => {
    const file = STUDIO_FILES[pathname];
    if (file === undefined) {
      send(res, 404, "não encontrado\n", "text/plain; charset=utf-8");
      return;
    }
    const target = join(STUDIO_DIR, file);
    const body = await readLocked(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (body === undefined) {
      send(res, 503, "interface ausente\n", "text/plain; charset=utf-8");
      return;
    }
    send(res, 200, body, MIME[extname(target).toLowerCase()] ?? "application/octet-stream");
  };

  const serveAsset = async (res: ServerResponse, root: string | undefined, relative: string): Promise<void> => {
    if (root === undefined) {
      send(res, 404, "rota não configurada\n", "text/plain; charset=utf-8");
      return;
    }
    if (relative === "" || relative.includes("\0")) {
      send(res, 400, "caminho inválido\n", "text/plain; charset=utf-8");
      return;
    }
    const target = inside(root, relative);
    if (target === undefined) {
      send(res, 403, "fora da raiz\n", "text/plain; charset=utf-8");
      return;
    }
    const info = await statIfPresent(target);
    if (info === undefined || !info.isFile()) {
      send(res, 404, "não encontrado\n", "text/plain; charset=utf-8");
      return;
    }
    send(res, 200, await readLocked(target), MIME[extname(target).toLowerCase()] ?? "application/octet-stream");
  };

  /** Arquivo de um `data-composition-src`: na pasta da entrada, sem URL, `..` nem segmento oculto. */
  const subCompositionPath = (src: string): string | undefined => {
    const hidden = src.split(/[\\/]/).some((part) => part !== "." && part.startsWith("."));
    return /^[a-z][a-z0-9+.-]+:/i.test(src) || isAbsolute(src) || hidden ? undefined : inside(entryDir, src);
  };

  /** `undefined` quando o arquivo não existe (ou é pasta); outra falha de leitura aparece. */
  const readIfPresent = (file: string): Promise<string | undefined> =>
    readLocked(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "EISDIR") return undefined;
      throw error;
    });

  const exportSequences = async () => {
    const directories = [entryDir];
    const candidates = new Set([entryPath]);
    const resourceDirs = new Set(["assets", "blocks", "compositions", "out", "node_modules"]);
    for (const directory of directories) {
      const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      for (const file of files) {
        if (file.name.startsWith(".")) continue;
        const absolute = join(directory, file.name);
        if (file.isFile() && extname(file.name).toLowerCase() === ".html") candidates.add(absolute);
        else if (file.isDirectory() && (directory === entryDir ? file.name === "sequences" : !resourceDirs.has(file.name.toLowerCase()))) {
          await safeProjectFile(absolute);
          directories.push(absolute);
        }
      }
    }
    const sequences = [];
    for (const file of candidates) {
      await safeProjectFile(file);
      const html = await readIfPresent(file);
      if (html === undefined) continue;
      const composition = loadComposition(html);
      if (!composition.id || composition.width === undefined || composition.height === undefined || hasCaptionMeta(html)) continue;
      const id = relative(entryDir, file).replaceAll("\\", "/");
      let selection;
      try { selection = savedExportFrameRange(html); }
      catch (error) { if (!(error instanceof EditError)) throw error; }
      const duration = composition.duration.kind === "unresolved" ? null : composition.duration.seconds;
      sequences.push({ file, id, name: composition.id, current: file === entryPath, revision: sourceRevision(html),
        suggestedOutput: `out/${id.replace(/\.html$/i, "")}.mp4`, selection: selection ?? null, duration,
        selectionDuration: selection === undefined ? null : (selection.endFrame - selection.startFrame) * composition.fps.den / composition.fps.num });
    }
    return sequences.sort((a, b) => Number(b.current) - Number(a.current) || a.id.localeCompare(b.id));
  };

  /** Hosts de legendas (EDT-97): clips de topo cujo `data-composition-src` tem a meta do `captions`. */
  const captionHostIds = async (clips: ResolvedClip[]): Promise<Set<string>> => {
    const ids = new Set<string>();
    for (const clip of clips) {
      const file = clip.src === undefined ? undefined : subCompositionPath(clip.src);
      if (file !== undefined) await safeProjectFile(file);
      const html = file === undefined ? undefined : await readIfPresent(file);
      if (html !== undefined && hasCaptionMeta(html)) ids.add(clip.id);
    }
    return ids;
  };

  const captionsFile = async (hostId: string, composition?: ReturnType<typeof loadComposition>): Promise<{ src: string; file: string; html: string; host: ResolvedClip }> => {
    const root = composition ?? loadComposition(await readLocked(entryPath, "utf8"));
    const host = root.clips.find((clip) => clip.id === hostId);
    if (host === undefined) {
      throw hintedError(404, "E_CLIP_NOT_FOUND", `clip "${hostId}" não existe no topo da composição`, "recarregue a composição e escolha o host das legendas na timeline");
    }
    const refuse = (message: string): ReplyError =>
      hintedError(400, "E_CAPTIONS_HOST", message, "escolha um clip cujo data-composition-src é um arquivo gerado por frankframes captions, dentro da pasta da composição");
    const src = host.src;
    if (src === undefined) throw refuse(`o clip "${hostId}" não tem data-composition-src`);
    const file = subCompositionPath(src);
    if (file === undefined) throw refuse(`o arquivo de "${hostId}" fica fora da pasta da composição: ${src}`);
    await safeProjectFile(file);
    const html = await readIfPresent(file);
    if (html === undefined) throw refuse(`arquivo de legendas não encontrado: ${src}`);
    return { src, file, html, host };
  };

  const fontAvailable = async (family: (typeof FONT_CATALOG)[number]): Promise<boolean> =>
    (await Promise.all(family.weights.map(async weight => (await statIfPresent(join(assetPath("fonts"), fontFileName(family, weight))))?.isFile() === true))).every(Boolean);

  const checkedTextFormat = async (input: unknown) => {
    const edits = parseTextFormatEdits(input);
    const families = new Set(edits.flatMap(({ style }) => typeof style?.family === "string" ? [style.family] : []));
    for (const family of families) {
      if (!await fontAvailable(FONT_CATALOG.find(font => font.name === family)!)) {
        throw new ReplyError(400, "E_FONT_UNAVAILABLE", "Instale a família " + family + " no catálogo de fontes local.");
      }
    }
    return edits;
  };

  const brandCatalog = async (method: string, pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (pathname === "/api/brand/kits") {
      if (method === "GET") {
        const fonts = await Promise.all(FONT_CATALOG.map(async font => ({ name: font.name, available: await fontAvailable(font) })));
        sendJson(res, 200, { kits: listBrandKits(brandRoot), fonts });
        return;
      }
      if (method === "POST") {
        const fields = brandMetadata(await bodyJson(req));
        const kit = saveBrandKit(brandRoot, null, () => ({ ...fields, assets: [] }));
        sendJson(res, 201, { kit });
        return;
      }
    }
    const route = /^\/api\/brand\/kits\/([^/]+)(?:\/assets(?:\/([^/]+)\/(image|insert|delete))?)?$/.exec(pathname);
    if (!route) throw new BrandKitError(404, "E_BRAND_NOT_FOUND", "Ação da biblioteca de identidade não encontrada.");
    const id = route[1]!, assetId = route[2], action = route[3];
    const kit = readBrandKit(brandRoot, id);
    const item = assetId === undefined ? undefined : kit.assets.find(asset => asset.id === assetId);
    if (assetId !== undefined && item === undefined) throw new BrandKitError(404, "E_BRAND_NOT_FOUND", "Ativo de marca não encontrado.");
    if (method === "GET" && action === "image" && item?.kind === "sticker") {
      send(res, 200, readBrandSticker(brandRoot, item.file), MIME[extname(item.file)] ?? "application/octet-stream");
      return;
    }
    if (method !== "POST" || action === "image") throw new BrandKitError(405, "E_BRAND_INVALID", "Método inválido para esta ação.");
    const body = brandObject(await bodyJson(req));
    if (kit.revision !== body.revision) throw new BrandKitError(409, "E_BRAND_CONFLICT", "O kit mudou desde que esta versão foi aberta.");
    const key = { id, revision: kit.revision };
    if (action === "insert" && item) {
      const start = numeric(body, "start");
      if (start < 0) throw new BrandKitError(400, "E_BRAND_INVALID", "Posicione o playhead dentro da composição.");
      if (item.kind === "font" || item.kind === "template") {
        const font = FONT_CATALOG.find(font => font.name === item.family);
        if (!font || !await fontAvailable(font)) {
          throw new BrandKitError(400, "E_FONT_UNAVAILABLE", "Instale a família " + item.family + " no catálogo de fontes local antes de inserir.");
        }
      }
      const source = await readLocked(entryPath, "utf8");
      if (body.compositionRevision !== sourceRevision(source)) {
        throw new BrandKitError(409, "E_SOURCE_STALE", "A composição mudou. Atualize o playhead antes de inserir.");
      }
      const composition = loadComposition(source);
      const duration = Math.min(3, composition.duration.kind === "authored" ? composition.duration.seconds - start : 3);
      const root = findRootClose(source);
      if (root === null || !(duration >= 0.001)) throw new BrandKitError(400, "E_BRAND_INVALID", "Não há espaço para inserir o ativo nesta posição.");
      const clipId = nextClipId(source);
      const second = item.kind === "template" ? nextClipId(source + ' data-clip-id="' + clipId + '"') : undefined;
      const ids = second ? [clipId, second] : [clipId];
      const src = item.kind === "sticker" ? "assets/identidade/" + clipId + "-" + item.file : undefined;
      const markup = brandMarkup(kit, item, ids, topTrack(source), start, duration, composition.width ?? 1920, composition.height ?? 1080, src);
      const next = source.slice(0, root.index) + "\n  " + markup.join("\n  ") + "\n" + source.slice(root.index);
      await validatedTree(next, "O ativo deixaria a composição inválida.");
      const target = src ? join(entryDir, src) : undefined;
      let created = false;
      try {
        if (target && item.kind === "sticker") {
          await safeProjectFile(join(entryDir, "assets"));
          await safeProjectFile(dirname(target));
          await mkdir(dirname(target), { recursive: true });
          await safeProjectFile(target);
          const bytes = readBrandSticker(brandRoot, item.file);
          try { await writeFile(target, bytes, { flag: "wx", flush: true }); created = true; }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            if (!(await readFile(target)).equals(bytes)) throw new BrandKitError(409, "E_BRAND_CONFLICT", "Já existe uma cópia diferente deste adesivo no projeto.");
          }
        }
        await commit("inserir " + item.name, source, next);
      } catch (error) {
        if (target && src && created) discardUnattached(target, src);
        throw error;
      }
      sendJson(res, 200, { ok: true, id: clipId, clips: ids, src, history: history.state() });
      return;
    }
    if (action === "delete" && item) {
      const updated = saveBrandKit(brandRoot, key, () => ({ ...kit, assets: kit.assets.filter(asset => asset.id !== item.id) }));
      sendJson(res, 200, { kit: updated });
      return;
    }
    if (!pathname.endsWith("/assets")) {
      const fields = brandMetadata(body);
      const updated = saveBrandKit(brandRoot, key, () => ({ ...kit, ...fields }));
      sendJson(res, 200, { kit: updated });
      return;
    }
    const draft = brandObject(body.asset);
    const previous = draft.id === undefined ? undefined : kit.assets.find(asset => asset.id === draft.id);
    if (draft.id !== undefined && (!previous || draft.kind !== previous.kind)) {
      throw new BrandKitError(400, "E_BRAND_INVALID", "O ativo não existe no kit ou a categoria mudou.");
    }
    let sticker: { file: string; sourceName: string } | undefined;
    let bytes: Buffer | undefined;
    if (draft.kind === "sticker") {
      if (draft.source === undefined && previous?.kind === "sticker") {
        sticker = { file: previous.file, sourceName: previous.sourceName };
      } else {
        const src = typeof draft.source === "string" ? draft.source : "";
        const input = subCompositionPath(src);
        if (!input || !brandRaster.test(extname(src))) throw new BrandKitError(400, "E_BRAND_INVALID", "Escolha uma imagem PNG, JPEG, WebP ou GIF da pasta deste projeto.");
        await safeProjectFile(input);
        const info = await statIfPresent(input);
        if (!info?.isFile() || info.size > maxStickerBytes) throw new BrandKitError(400, "E_BRAND_INVALID", "Imagem ausente ou maior que 24 MiB.");
        bytes = await readFile(input);
        const file = brandStickerRef(bytes, extname(src));
        try { await measureImageRequest(input, res); }
        catch (error) { throw new BrandKitError(400, "E_MEDIA_PROBE", "A fonte do adesivo não é uma imagem válida: " + (error as Error).message); }
        await safeProjectFile(input);
        if (await hashMedia(input) !== file.split(".")[0]) throw new BrandKitError(409, "E_BRAND_CONFLICT", "A imagem mudou enquanto o adesivo era validado.");
        sticker = { file, sourceName: basename(src) };
      }
    }
    const asset = parseBrandAsset({ ...draft, origin: typeof draft.origin === "string" && draft.origin.trim() ? draft.origin : kit.origin, file: undefined }, sticker);
    const updated = saveBrandKit(brandRoot, key, () => {
      if (asset.kind === "sticker" && bytes !== undefined) storeBrandSticker(brandRoot, asset.file, bytes);
      return { ...kit, assets: previous ? kit.assets.map(item => item.id === asset.id ? asset : item) : [...kit.assets, asset] };
    });
    sendJson(res, 200, { kit: updated, asset });
  };

  /** `GET /api/captions/<hostId>`: as legendas do arquivo, com tempos locais ao host. */
  const listCaptions = async (hostId: string, res: ServerResponse): Promise<void> => {
    const { src, html } = await captionsFile(hostId);
    const fonts = await Promise.all(FONT_CATALOG.map(async family => ({ name: family.name, available: await fontAvailable(family) })));
    const currentFont = /^      font-family: "([^"\r\n]+)", sans-serif;$/m.exec(html)?.[1];
    sendJson(res, 200, { fonts, currentFont, src, revision: sourceRevision(html), compositionRevision: sourceRevision(await readLocked(entryPath, "utf8")), ...captionsStep(() => readCaptionFile(html)) });
  };

  const exportCaptions = async (body: Record<string, unknown>, res: ServerResponse): Promise<void> => {
    if (typeof body.hostId !== "string" || body.hostId.trim() === "" || typeof body.revision !== "string") {
      throw new ReplyError(400, "E_BODY_INVALID", "informe a faixa de legendas e a revisão da composição");
    }
    const range = exportFrameRange(body.frameRange);
    const source = await readLocked(entryPath, "utf8");
    if (sourceRevision(source) !== body.revision) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou. Reabra o export e confira a seleção.");
    const composition = loadComposition(source);
    const duration = durationOf(composition);
    if (!composition.ok || duration === null || duration <= 0 || !composition.fps) {
      throw new ExportError(400, "E_CONTRACT_INVALID", "A composição precisa de duração e FPS válidos para exportar legendas.", composition.diagnostics);
    }
    const fps = composition.fps;
    if (range && range.endFrame > frameCountFor(duration, fps)) throw new ReplyError(400, "E_FRAME_RANGE", "O fim da seleção ultrapassa a composição.");
    const start = range === undefined ? 0 : range.startFrame * fps.den / fps.num;
    const end = range === undefined ? duration : Math.min(duration, range.endFrame * fps.den / fps.num);
    const { host, html } = await captionsFile(body.hostId, composition);
    if (host.start === undefined || host.end === undefined) {
      throw new ReplyError(400, "E_CAPTIONS_HOST", "A faixa precisa ter início e fim resolvidos.");
    }
    const hostStart = host.start;
    const hostEnd = host.end;
    const { cues } = captionsStep(() => readCaptionFile(html));
    const roundToMilliseconds = (seconds: number): number => Math.round(seconds * 1000) / 1000;
    const visible = cues.flatMap(cue => {
      const from = roundToMilliseconds(Math.max(start, hostStart + cue.start) - start);
      const to = roundToMilliseconds(Math.min(end, hostStart + cue.end, hostEnd) - start);
      return to > from ? [{ start: from, end: to, text: cue.text }] : [];
    });
    if (visible.length === 0) throw new ReplyError(400, "E_CAPTIONS_EMPTY_RANGE", "A faixa escolhida não tem legendas no trecho.");
    if (source !== await readLocked(entryPath, "utf8")) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou. Reabra o export e confira a seleção.");
    try {
      const length = roundToMilliseconds(end - start);
      const srt = captionsSrt(visible, 0, length);
      sendJson(res, 200, { srt, reimportable: captionsSrtCanReimport(visible, 0, length) });
    } catch (error) {
      throw new ReplyError(400, "E_CAPTIONS_SRT", (error as Error).message);
    }
  };

  /** Só aceita exclusividade demonstrável em toda a árvore de referências. */
  const exclusiveCaption = async (entry: string, target: string, kind: "caption" | "layer" = "caption"): Promise<void> => {
    const code = kind === "caption" ? "E_CAPTIONS_SHARED" : "E_LAYER_SHARED";
    const deny = (): never => { throw hintedError(400, code, kind === "caption" ? "Não foi possível provar exclusividade da legenda." : "Não foi possível provar exclusividade da camada.", "remova referências compartilhadas ou inseguras e recarregue"); };
    const targetReal = await realpath(target);
    if ((await stat(target)).nlink !== 1) deny();
    let references = 0;
    const walk = async (html: string, ancestors: Set<string>): Promise<void> => {
      const doc = parse(html) as any;
      const sources: string[] = [];
      const visit = (node: any): void => {
        for (const attr of node.attrs ?? []) if (attr.name === "data-composition-src") sources.push(attr.value);
        for (const child of node.childNodes ?? []) visit(child);
        if (node.content) visit(node.content);
      };
      visit(doc);
      for (const src of sources) {
        const file = subCompositionPath(src);
        if (!file) return deny();
        try {
          await safeProjectFile(file);
          const actual = await realpath(file);
          if (actual === targetReal) { references++; continue; }
          if (ancestors.has(actual)) return deny();
          const child = await readLocked(file, "utf8");
          await walk(child, new Set([...ancestors, actual]));
        } catch (error) {
          if (error instanceof ReplyError && error.code === code) throw error;
          return deny();
        }
      }
    };
    await walk(entry, new Set([await realpath(entryPath)]));
    if (references !== 1) deny();
  };

  const changePreset = async (hostId: string, req: IncomingMessage, res: ServerResponse, position: boolean | "font" | "fontSize" | "color" | "highlight" | "background" | "align" | "textAlign" | "stroke" | "shadow" = false): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    if ((position === "shadow" && (typeof body.color !== "string" || typeof body.opacity !== "number" || typeof body.blur !== "number")) || (position === "stroke" && (typeof body.color !== "string" || typeof body.width !== "number")) || ((position === "align" || position === "textAlign") && typeof body.align !== "string") || (position === "background" && (typeof body.color !== "string" || typeof body.opacity !== "number")) || (!position && (typeof body.preset !== "string" || !Object.hasOwn(CAPTION_STYLES, body.preset))) || (position === true && typeof body.bottom !== "number") || (position === "fontSize" && typeof body.fontSize !== "number") || (position === "font" && typeof body.font !== "string") || ((position === "color" || position === "highlight") && typeof body.color !== "string") || typeof body.revision !== "string" || typeof body.compositionRevision !== "string")
      throw hintedError(400, "E_BODY_INVALID", position === "shadow" ? "Sombra e revisões são obrigatórias." : position === "stroke" ? "Contorno e revisões são obrigatórios." : (position === "align" || position === "textAlign") ? "Alinhamento e revisões são obrigatórios." : position === "background" ? "Fundo e revisões são obrigatórios." : (position === "color" || position === "highlight") ? "Cor e revisões são obrigatórias." : position === "font" ? "Fonte e revisões são obrigatórias." : position === "fontSize" ? "Tamanho e revisões são obrigatórios." : position ? "Posição e revisões são obrigatórias." : "Preset e revisões são obrigatórios.", position === "shadow" ? "envie color, opacity, blur, revision e compositionRevision" : position === "stroke" ? "envie color, width, revision e compositionRevision" : (position === "align" || position === "textAlign") ? "envie align, revision e compositionRevision" : position === "background" ? "envie color, opacity, revision e compositionRevision" : (position === "color" || position === "highlight") ? "envie color, revision e compositionRevision obtidas na leitura" : position === "font" ? "envie font, revision e compositionRevision obtidas na leitura" : position === "fontSize" ? "envie fontSize, revision e compositionRevision obtidas na leitura" : position ? "envie bottom, revision e compositionRevision obtidas na leitura" : "envie preset, revision e compositionRevision obtidas na leitura");
    const entry = await readLocked(entryPath, "utf8");
    if (sourceRevision(entry) !== body.compositionRevision) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
    const { file, html } = await captionsFile(hostId);
    if (sourceRevision(html) !== body.revision) throw new ReplyError(409, "E_SOURCE_STALE", "A legenda mudou; recarregue.");
    await exclusiveCaption(entry, file);
    let availableFonts: string[] = [];
    if (position === "font") {
      const family = FONT_CATALOG.find(item => item.name === body.font);
      if (!family || !(await fontAvailable(family)))
        throw hintedError(400, "E_FONT_UNAVAILABLE", "Fonte indisponível no FrankFrames.", "instale as fontes com frankframes setup e escolha uma fonte do catálogo");
      availableFonts = [family.name];
    }
    const next = captionsStep(() => position === "shadow" ? changeCaptionShadow(html, body.color as string, body.opacity as number, body.blur as number) : position === "stroke" ? changeCaptionStroke(html, body.color as string, body.width as number) : position === "textAlign" ? changeCaptionTextAlignment(html, body.align as string) : position === "align" ? changeCaptionAlignment(html, body.align as string) : position === "background" ? changeCaptionBackground(html, body.color as string, body.opacity as number) : position === "font" ? changeCaptionFont(html, body.font as string, availableFonts) : position === "highlight" ? changeCaptionHighlightColor(html, body.color as string) : position === "color" ? changeCaptionTextColor(html, body.color as string) : position === "fontSize" ? changeCaptionFontSize(html, body.fontSize as number) : position ? changeCaptionPosition(html, body.bottom as number) : changeCaptionPreset(html, body.preset as import("@frankframes/producer").CaptionStyle));
    const composition = await validatedTree(entry, position === "shadow" ? "a sombra deixaria o contrato inválido" : position === "stroke" ? "o contorno deixaria o contrato inválido" : position === "background" ? "o fundo deixaria o contrato inválido" : position === "font" ? "a fonte deixaria o contrato inválido" : (position === "color" || position === "highlight") ? "a cor deixaria o contrato inválido" : position === "fontSize" ? "o tamanho deixaria o contrato inválido" : position ? "a posição deixaria o contrato inválido" : "o preset deixaria o contrato inválido", new Map([[file, next]]));
    await safeProjectFile(file);
    if (await readLocked(entryPath, "utf8") !== entry || await readLocked(file, "utf8") !== html) throw new ReplyError(409, "E_EDIT_CONFLICT", "A composição ou legenda mudou durante a edição.");
    if (next !== html) await commit(`${position === "shadow" ? "sombra" : position === "stroke" ? "contorno" : position === "textAlign" ? "alinhamento do texto" : position === "background" ? "fundo" : position === "font" ? "fonte" : (position === "color" || position === "highlight") ? "cor" : position === "fontSize" ? "tamanho" : position ? "posição" : "preset"} legenda ${hostId}`, html, next, file);
    sendJson(res, 200, { ok: true, changed: next !== html, revision: sourceRevision(next), compositionRevision: sourceRevision(entry), duration: durationOf(composition), diagnostics: composition.diagnostics, history: history.state() });
  };

  const shiftCaptionBatch = async (hostId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    if (typeof body.delta !== "number" || typeof body.revision !== "string" || typeof body.compositionRevision !== "string")
      throw hintedError(400, "E_BODY_INVALID", "Deslocamento e revisões são obrigatórios.", "recarregue e informe segundos");
    const entry = await readLocked(entryPath, "utf8");
    const { file, html } = await captionsFile(hostId);
    if (sourceRevision(entry) !== body.compositionRevision || sourceRevision(html) !== body.revision) throw new ReplyError(409, "E_SOURCE_STALE", "A legenda ou composição mudou; recarregue.");
    await exclusiveCaption(entry, file);
    const host = loadComposition(entry).clips.find(clip => clip.id === hostId);
    if (!host) throw new ReplyError(409, "E_EDIT_CONFLICT", "A composição ou legenda mudou durante a edição.");
    if (host.start === undefined || host.end === undefined || !Number.isFinite(host.start) || !Number.isFinite(host.end) || host.offset !== 0 || host.playbackRate !== 1)
      throw hintedError(400, "E_ATTRIBUTE_INVALID", "Host sem intervalo simples resolvido.", "use um host sem offset ou alteração de velocidade");
    const next = captionsStep(() => shiftCaptions(html, body.delta as number, 0, host.end! - host.start!));
    const composition = await validatedTree(entry, "o deslocamento deixaria o contrato inválido", new Map([[file, next]]));
    await safeProjectFile(file);
    if (await readLocked(entryPath, "utf8") !== entry || await readLocked(file, "utf8") !== html) throw new ReplyError(409, "E_EDIT_CONFLICT", "A composição ou legenda mudou durante a edição.");
    if (next !== html) await commit(`deslocar legendas ${hostId}`, html, next, file);
    sendJson(res, 200, { ok: true, changed: next !== html, revision: sourceRevision(next), compositionRevision: sourceRevision(entry), duration: durationOf(composition), diagnostics: composition.diagnostics, history: history.state() });
  };

  const restructureCaptions = async (hostId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    if (typeof body.revision !== "string" || typeof body.compositionRevision !== "string" || typeof body.id !== "string" ||
      !((body.op === "split" && typeof body.wordCount === "number" && (body.time === undefined || typeof body.time === "number")) || (body.op === "merge" && typeof body.secondId === "string")))
      throw hintedError(400, "E_BODY_INVALID", "Operação e revisões inválidas.", "informe a operação e recarregue as legendas");
    const entry = await readLocked(entryPath, "utf8");
    const { file, html } = await captionsFile(hostId);
    if (sourceRevision(entry) !== body.compositionRevision || sourceRevision(html) !== body.revision) throw new ReplyError(409, "E_SOURCE_STALE", "A legenda ou composição mudou; recarregue.");
    await exclusiveCaption(entry, file);
    const next = captionsStep(() => body.op === "split" ? splitCaption(html, body.id as string, body.wordCount as number, body.time as number | undefined) : mergeCaptions(html, body.id as string, body.secondId as string));
    const composition = await validatedTree(entry, "a legenda deixaria o contrato inválido", new Map([[file, next]]));
    await safeProjectFile(file);
    if (await readLocked(entryPath, "utf8") !== entry || await readLocked(file, "utf8") !== html) throw new ReplyError(409, "E_EDIT_CONFLICT", "A composição ou legenda mudou durante a edição.");
    await commit(`${body.op === "split" ? "dividir" : "unir"} legenda ${body.id}`, html, next, file);
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), compositionRevision: sourceRevision(entry), duration: durationOf(composition), diagnostics: composition.diagnostics, history: history.state() });
  };

  const editCaptionBatch = async (hostId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    if (!Array.isArray(body.edits) || !body.edits.length || typeof body.revision !== "string" || typeof body.compositionRevision !== "string" ||
        body.edits.some((edit: any) => !edit || typeof edit.id !== "string" || typeof edit.text !== "string") ||
        new Set(body.edits.map((edit: any) => edit.id)).size !== body.edits.length)
      throw hintedError(400, "E_BODY_INVALID", "Edições e revisões inválidas.", "informe legendas distintas e recarregue as revisões");
    const { file, html } = await captionsFile(hostId);
    const entry = await readLocked(entryPath, "utf8");
    if (sourceRevision(html) !== body.revision || sourceRevision(entry) !== body.compositionRevision) throw new ReplyError(409, "E_SOURCE_STALE", "A legenda ou composição mudou; recarregue.");
    await exclusiveCaption(entry, file);
    let next = html;
    for (const edit of body.edits) next = captionsStep(() => editCaptionText(next, edit.id, edit.text));
    const composition = await validatedTree(entry, "a legenda deixaria o contrato inválido", new Map([[file, next]]));
    if (next !== html) {
      await safeProjectFile(file);
      if (await readLocked(file, "utf8") !== html || await readLocked(entryPath, "utf8") !== entry) throw new ReplyError(409, "E_EDIT_CONFLICT", "A legenda ou composição mudou durante a edição.");
      await commit("editar textos de legendas", html, next, file);
    }
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), compositionRevision: sourceRevision(entry), duration: durationOf(composition), diagnostics: composition.diagnostics, history: history.state() });
  };

  /** `POST /api/captions/<hostId>/<cueId>` com `{text}`; ver `editCaptionText`. A árvore valida antes de gravar. */
  const editCaption = async (hostId: string, cueId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const text = body.text;
    const timing = body.start !== undefined || body.end !== undefined;
    if (!timing && typeof text !== "string") throw hintedError(400, "E_BODY_INVALID", '"text" precisa ser texto', 'envie {"text": "texto da legenda"}');
    const { file, html } = await captionsFile(hostId);
    const entry = await readLocked(entryPath, "utf8");
    if (!hasCaptionMeta(html)) captionsStep(() => readCaptionFile(html));
    if ((timing && (typeof body.start !== "number" || typeof body.end !== "number")) || typeof body.revision !== "string" || typeof body.compositionRevision !== "string") throw hintedError(400, "E_BODY_INVALID", "Dados e revisões são obrigatórios.", "recarregue as legendas");
    if (sourceRevision(html) !== body.revision || sourceRevision(entry) !== body.compositionRevision) throw new ReplyError(409, "E_SOURCE_STALE", "A legenda ou composição mudou; recarregue.");
    await exclusiveCaption(entry, file);
    const next = captionsStep(() => timing ? editCaptionTiming(html, cueId, body.start as number, body.end as number) : editCaptionText(html, cueId, text as string));
    const composition = await validatedTree(entry, "a legenda deixaria o contrato inválido", new Map([[file, next]]));
    const changed = next !== html;
    if (changed) {
      await safeProjectFile(file);
      if (await readLocked(file, "utf8") !== html || await readLocked(entryPath, "utf8") !== entry) throw new ReplyError(409, "E_EDIT_CONFLICT", "A legenda ou composição mudou durante a edição.");
      await commit(`editar legenda ${cueId}`, html, next, file);
    }
    sendJson(res, 200, {
      ok: true,
      id: cueId,
      changed,
      revision: sourceRevision(next),
      compositionRevision: sourceRevision(entry),
      duration: durationOf(composition),
      diagnostics: composition.diagnostics,
      history: history.state(),
    });
  };

  // Aceita apenas a estrutura gerada pelo reenquadramento; troca os valores sem reserializar o HTML.
  const swapFaces = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const source = await readLocked(entryPath, "utf8");
    if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
    const doc = parse(source, { sourceCodeLocationInfo: true });
    type Node = { tagName?: string; attrs?: { name: string; value: string }[]; childNodes?: Node[]; sourceCodeLocation?: { attrs?: Record<string, { startOffset: number; endOffset: number }> } };
    const nodes: Node[] = [];
    const walk = (node: Node): void => { nodes.push(node); for (const child of node.childNodes ?? []) walk(child); };
    walk(doc as Node);
    const attr = (node: Node, name: string): string | undefined => node.attrs?.find(a => a.name === name)?.value;
    const roots = nodes.filter(n => attr(n, "data-portrait-stack") !== undefined);
    const incompatible = () => new ReplyError(400, "E_REFRAME_UNSUPPORTED", "O reenquadramento precisa de painéis superior e inferior com o mesmo intervalo e a mesma mídia.");
    if (roots.length !== 1) throw incompatible();
    const composition = validated(source, "A composição de reenquadramento é inválida.");
    const clips = new Map(composition.clips.map(clip => [clip.id, clip]));
    type Panel = { node: Node; clip: ResolvedClip };
    const pairs = new Map<number, { superior?: Panel; inferior?: Panel }>();
    for (const node of roots[0]!.childNodes ?? []) {
      if (node.tagName !== "video") continue;
      const id = attr(node, "data-clip-id") ?? "";
      const side = attr(node, "data-portrait-panel") ?? (id === "rosto-superior" ? "superior" : id === "rosto-inferior" ? "inferior" : undefined);
      const clip = clips.get(id);
      if ((side !== "superior" && side !== "inferior") || !clip || clip.start === undefined || clip.end === undefined) throw incompatible();
      const pair = pairs.get(clip.start) ?? {};
      if (pair[side]) throw incompatible();
      pair[side] = { node, clip };
      pairs.set(clip.start, pair);
    }
    if (!pairs.size) throw incompatible();
    const cameraOnly = (node: Node): boolean => {
      try {
        const keys: unknown = JSON.parse(attr(node, "data-keyframes") ?? "null");
        const allowed = new Set(["time", "zoom", "focusX", "focusY", "curve"]);
        return Array.isArray(keys) && keys.length > 0 && keys.every(key =>
          key && typeof key === "object" && Object.keys(key).every(name => allowed.has(name)) &&
          Number.isFinite(key.time) && ["zoom", "focusX", "focusY"].some(name => name in key) &&
          ["zoom", "focusX", "focusY"].every(name => !(name in key) || Number.isFinite(key[name])) &&
          (key.curve === undefined || typeof key.curve === "string"));
      } catch { return false; }
    };
    const patches: { start: number; end: number; text: string }[] = [];
    let previousEnd = 0;
    for (const [start, pair] of [...pairs].sort((a, b) => a[0] - b[0])) {
      const { superior, inferior } = pair;
      if (!superior || !inferior || start < previousEnd) throw incompatible();
      const { node: top, clip: first } = superior;
      const { node: bottom, clip: second } = inferior;
      if (!first.mediaSrc || first.mediaSrc !== second.mediaSrc || first.end !== second.end || first.offset !== second.offset ||
          first.playbackRate !== second.playbackRate || first.reversePlayback !== second.reversePlayback || first.freezeFrame !== second.freezeFrame ||
          first.animationElapsed !== second.animationElapsed || first.animationDuration !== second.animationDuration ||
          JSON.stringify(first.speedCurve) !== JSON.stringify(second.speedCurve) ||
          second.hasAudio !== false || attr(top, "muted") !== undefined || attr(bottom, "muted") === undefined ||
          ![top, bottom].every(node => /^object-position:\s*(?:0|100)%\s+50%\s*;?$/.test(attr(node, "style") ?? ""))) throw incompatible();
      previousEnd = first.end!;
      if (!cameraOnly(top) || !cameraOnly(bottom)) throw new ReplyError(400, "E_REFRAME_UNSUPPORTED", "Os painéis contêm keyframes que não são apenas de câmera.");
      for (const name of ["style", "data-keyframes"]) {
        const a = top.sourceCodeLocation?.attrs?.[name];
        const b = bottom.sourceCodeLocation?.attrs?.[name];
        if (!a || !b) throw new ReplyError(400, "E_REFRAME_UNSUPPORTED", "Os painéis precisam ter estilo e trajetórias explícitos.");
        patches.push({ start: a.startOffset, end: a.endOffset, text: source.slice(b.startOffset, b.endOffset) },
          { start: b.startOffset, end: b.endOffset, text: source.slice(a.startOffset, a.endOffset) });
      }
    }
    let next = source;
    for (const patch of patches.sort((a, b) => b.start - a.start)) next = next.slice(0, patch.start) + patch.text + next.slice(patch.end);
    await validatedTree(next, "A inversão deixaria a composição inválida.");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou durante a inversão.");
    await commit("inverter painéis", source, next);
    sendJson(res, 200, { ok: true, history: history.state(), revision: sourceRevision(next) });
  };

  const analyzeReframe = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const controller = new AbortController();
    const signal = controller.signal;
    const disconnect = () => { if (!res.writableFinished) controller.abort(); };
    res.on("close", disconnect);
    if (res.destroyed) disconnect();
    let ownsAnalysis = false;
    try {
      const { clipId, revision, start, end } = objectBody(await bodyJson(req));
      signal.throwIfAborted();
      if (typeof clipId !== "string" || typeof revision !== "string" ||
          typeof start !== "number" || !Number.isFinite(start) || start < 0 ||
          typeof end !== "number" || !Number.isFinite(end) || end <= start) {
        throw new ReplyError(400, "E_REFRAME_INTERVAL", "Escolha um intervalo dentro do vídeo com o fim posterior ao início.");
      }
      const source = await readLocked(entryPath, "utf8");
      if (sourceRevision(source) !== revision) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou. Abra o reenquadramento novamente.");
      const composition = validated(source, "Corrija a composição antes de reenquadrar.");
      const [clip] = composition.clips;
      if (composition.clips.length !== 1 || !clip || clip.id !== clipId || clip.tag !== "video" || clip.children.length > 0 ||
          clip.start === undefined || clip.end === undefined || clip.playbackRate !== 1 || clip.freezeFrame || clip.reversePlayback || clip.speedCurve || !clip.mediaSrc) {
        throw new ReplyError(400, "E_REFRAME_UNSUPPORTED", "Use uma composição com apenas um vídeo de velocidade normal.");
      }
      if (end > clip.end - clip.start + 1e-9) throw new ReplyError(400, "E_REFRAME_INTERVAL", "O fim escolhido ultrapassa o clipe.");
      const media = clip.mediaSrc;
      const file = !isAbsolute(media) && !/^[a-z][a-z0-9+.-]*:/i.test(media) &&
        !media.split(/[\\/]/).some(part => part.startsWith(".")) ? inside(entryDir, media) : undefined;
      if (!file) throw new ReplyError(400, "E_REFRAME_SOURCE", "Use um vídeo local dentro da pasta da composição.");
      await safeProjectFile(file);
      if (!await stat(file).then(info => info.isFile(), () => false)) throw new ReplyError(400, "E_REFRAME_SOURCE", "O vídeo está inacessível.");
      signal.throwIfAborted();
      if (reframeRunning) throw new ReplyError(409, "E_REFRAME_BUSY", "Já há uma análise de rostos neste Studio.");
      reframeRunning = ownsAnalysis = true;
      const identity = await identifyFaceSource(file);
      const offset = clip.offset + start;
      let analysis: Awaited<ReturnType<typeof analyzeFaces>>;
      let tracks: ReturnType<typeof trackFaces>;
      try {
        analysis = await runStudioPrimary(() => (options.reframeAnalyze ?? analyzeFaces)(file, offset, end - start, signal), signal);
        signal.throwIfAborted();
        tracks = trackFaces(analysis.samples, analysis.aspect);
      } catch (error) {
        signal.throwIfAborted();
        throw new ReplyError(422, "E_REFRAME_ANALYSIS", (error as Error).message);
      }
      await safeProjectFile(file);
      if (await identifyFaceSource(file) !== identity || sourceRevision(await readLocked(entryPath, "utf8")) !== revision) {
        throw new ReplyError(409, "E_SOURCE_STALE", "A composição ou a mídia mudou. Analise o trecho novamente.");
      }
      signal.throwIfAborted();
      for (const [token, item] of pendingReframes) if (item.expires <= Date.now()) pendingReframes.delete(token);
      while (pendingReframes.size >= 8) pendingReframes.delete(pendingReframes.keys().next().value!);
      const token = crypto.randomUUID();
      const audio = { ...(clip.hasAudio === undefined ? {} : { hasAudio: clip.hasAudio }), ...(clip.volume === undefined ? {} : { volume: clip.volume }) };
      pendingReframes.set(token, { revision, file, media, identity, offset, duration: analysis.duration, tracks, audio, expires: Date.now() + 600_000 });
      sendJson(res, 200, {
        token, duration: analysis.duration, adapter: analysis.adapter, decoder: analysis.videoDecoder,
        samples: analysis.samples.length, left: tracks.left.found, right: tracks.right.found,
        review: tracks.left.recovered || tracks.right.recovered || tracks.left.missed || tracks.right.missed,
        missedRanges: { left: tracks.left.missedRanges, right: tracks.right.missedRanges },
      });
    } finally {
      res.off("close", disconnect);
      if (ownsAnalysis) reframeRunning = false;
    }
  };

  const applyReframe = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { token, swap } = objectBody(await bodyJson(req));
    if (typeof token !== "string" || typeof swap !== "boolean") throw new ReplyError(400, "E_BODY_INVALID", "Resultado ou ordem dos painéis inválidos.");
    const item = pendingReframes.get(token);
    if (!item || item.expires <= Date.now()) {
      pendingReframes.delete(token);
      throw new ReplyError(409, "E_REFRAME_EXPIRED", "Analise o trecho novamente.");
    }
    const source = await readLocked(entryPath, "utf8");
    if (item.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou. Analise o trecho novamente.");
    const next = faceComposition(item.media, item.offset, item.duration, item.tracks, swap, item.audio);
    await validatedTree(next, "O reenquadramento deixaria a composição inválida.");
    await safeProjectFile(item.file);
    // ignora-erro: falha ao reler a identidade é tratada como mídia alterada e exige nova análise
    if (await identifyFaceSource(item.file).catch(() => null) !== item.identity) {
      throw new ReplyError(409, "E_SOURCE_STALE", "A mídia mudou. Analise o trecho novamente.");
    }
    if (res.destroyed) return;
    await commit("reenquadrar podcast", source, next, entryPath, true);
    pendingReframes.delete(token);
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), history: history.state() });
  };

  const compositionPayload = async (nextRootRevision?: string): Promise<unknown> => {
    const source = await readLocked(entryPath, "utf8");
    const composition = loadComposition(source);
    const captionHosts = await captionHostIds(composition.clips);
    let exportHasCaptions = captionHosts.size > 0;
    const explicit = explicitClipIds(source);
    const authoredText = authoredClipText(source);
    const labels = authoredClipLabels(source);
    const brandOrigins = source.includes("data-ff-brand-origin")
      ? authoredClipLabels(source, "data-ff-brand-origin") : undefined;
    const linkGroups = clipLinkGroups(source);
    const instances: Array<{ id: string; instanceId: string; parentInstanceId: string | null; origin: string; absoluteStart: number | null; absoluteEnd: number | null }> = [];
    const instanceSources = new Map<string, string>([[entryPath, sourceRevision(source)]]);
    const visitInstances = async (clips: ResolvedClip[], origin: string, path: string[], base: number | null, ancestors: string[]): Promise<void> => {
      for (const clip of clips) {
        const segments = [...path, clip.id];
        const instanceId = segments.map(encodeURIComponent).join("/");
        const absoluteStart = base === null || clip.start === undefined ? null : base + clip.start;
        instances.push({ id: clip.id, instanceId, parentInstanceId: path.length ? path.map(encodeURIComponent).join("/") : null, origin, absoluteStart, absoluteEnd: absoluteStart === null || clip.end === undefined || clip.start === undefined ? null : absoluteStart + clip.end - clip.start });
        await visitInstances(clip.children, origin, segments, absoluteStart, ancestors);
        if (clip.src !== undefined) {
          const file = subCompositionPath(clip.src);
          if (file === undefined || ancestors.includes(file) || ancestors.length - 1 >= MAX_DEPTH) continue;
          await safeProjectFile(file);
          const html = await readIfPresent(file);
          const digest = html === undefined ? "missing" : sourceRevision(html);
          if (instanceSources.has(file) && instanceSources.get(file) !== digest) throw new ReplyError(409, "E_SOURCE_STALE", "A fonte mudou durante a leitura; recarregue.");
          instanceSources.set(file, digest);
          if (html !== undefined) {
            if (!exportHasCaptions) exportHasCaptions = hasCaptionMeta(html);
            await visitInstances(loadComposition(html).clips, relative(entryDir, file).replaceAll("\\", "/"), segments, absoluteStart, [...ancestors, file]);
          }
        }
      }
    };
    await visitInstances(composition.clips, relative(entryDir, entryPath).replaceAll("\\", "/"), [], 0, [entryPath]);
    // Elemento próprio de cada clip (ordinal 0): é o que o inspetor edita.
    const ownMotion = new Map<string, MotionSource>();
    // Tempos (locais ao clip) dos keyframes dos descendentes: o Studio os mostra, só leitura.
    const descendantTimes = new Map<string, Set<number>>();
    for (const item of parseComposition(source).motion) {
      if (item.own && item.ordinal === 0) ownMotion.set(item.clipId, item);
      if (item.ordinal > 0 && item.keyframes !== undefined) {
        const times = descendantTimes.get(item.clipId) ?? new Set<number>();
        for (const point of item.keyframes) times.add(point.time);
        descendantTimes.set(item.clipId, times);
      }
    }
    type ReviewNode = { attrs?: { name: string; value: string }[]; childNodes?: ReviewNode[] };
    const hasReview = (node: ReviewNode): boolean =>
      (node.attrs?.some(a => a.name === "data-portrait-stack") === true && node.attrs?.some(a => a.name === "data-tracking-review" && ["reacquisition", "occlusion"].includes(a.value)) === true) ||
      (node.childNodes?.some(hasReview) ?? false);
    return {
      trackingReview: hasReview(parse(source) as ReviewNode),
      exportHasCaptions,
      entry: entryPath,
      markers: readCompositionMarkers(source),
      frameRange: readCompositionFrameRange(source),
      trackLocks: readCompositionTrackLocks(source),
      audioMixer: composition.audioMixer ?? [],
      audioNormalization: composition.audioNormalization !== false,
      revision: sourceRevision(source),
      id: composition.id,
      instances,
      instanceRevision: sourceRevision(JSON.stringify([...instanceSources].sort(([a], [b]) => a.localeCompare(b)))),
      nextInstanceRevision: nextRootRevision ? sourceRevision(JSON.stringify([...new Map(instanceSources).set(entryPath, nextRootRevision)].sort(([a], [b]) => a.localeCompare(b)))) : undefined,
      instanceColors: Object.fromEntries([...source.matchAll(/<style data-ff-instance-color-([A-Za-z0-9_-]+)>[^<]*\{color:(#[0-9a-f]{6})\}<\/style>/g)].map(match => [Buffer.from(match[1]!, "base64url").toString(), match[2]])),
      instanceProperties: Object.fromEntries([...source.matchAll(/<style data-ff-instance-(font-size|background-color|opacity)-([A-Za-z0-9_-]+)>[^<]*\{[^:]+:([^}]+)\}<\/style>/g)].map(match => [`${Buffer.from(match[2]!, "base64url").toString()}:${match[1]}`, match[3]])),
      fps: composition.fps,
      duration: composition.duration.kind === "unresolved" ? null : composition.duration.seconds,
      // Raiz como o arquivo a declara (inspetor de Composição): `durationKind` diz se `data-duration` manda;
      // `contentEnd` é o fim do último clip de topo, o que "derivada" daria.
      width: composition.width ?? null,
      height: composition.height ?? null,
      durationKind: composition.duration.kind,
      contentEnd: composition.clips.reduce<number | null>(
        (latest, clip) => (clip.end === undefined ? latest : Math.max(latest ?? 0, clip.end)),
        null,
      ),
      clips: flattenClips(composition.clips).map(({ clip, parentId }) => ({
        id: clip.id,
        linkGroup: parentId === null ? linkGroups.get(clip.id) ?? null : null,
        label: parentId === null && explicit.has(clip.id) ? labels.get(clip.id) ?? null : null,
        brandOrigin: parentId === null && explicit.has(clip.id) ? brandOrigins?.get(clip.id) ?? null : null,
        tag: clip.tag,
        start: clip.start ?? null,
        duration: clipDuration(clip),
        hasExplicitDuration: clip.authoredDuration !== undefined,
        end: clip.end ?? null,
        offset: clip.offset,
        playbackRate: clip.playbackRate,
        audioEq: clip.audioEq ?? null,
        speedCurve: clip.speedCurve ?? null,
        videoGrade: clip.videoGrade ?? null,
        videoOverlay: clip.videoOverlay ?? null,
        freezeFrame: clip.freezeFrame === true,
        reversePlayback: clip.reversePlayback === true,
        preservePitch: clip.preservePitch !== false,
        frameInterpolation: clip.frameInterpolation ?? null,
        videoDenoise: clip.videoDenoise ?? 0,
        videoStabilize: clip.videoStabilize ?? 0,
        videoMatte: clip.videoMatte ?? 0,
        volume: clip.volume ?? 1,
        role: clip.audioRole ?? null,
        text: authoredText.get(clip.id)?.text ?? null,
        textParts: parentId === null ? authoredText.get(clip.id)?.parts ?? [] : [],
        track: clip.track,
        kind: clipKind(clip),
        hasAudio: clip.hasAudio === true,
        mediaSrc: clip.mediaSrc ?? null,
        fadeIn: clip.fadeIn ?? null,
        fadeOut: clip.fadeOut ?? null,
        hasKeyframes: clip.keyframes !== undefined,
        animationElapsed: clip.animationElapsed ?? 0,
        volumeElapsed: clip.volumeElapsed ?? 0,
        separateVolumeKeyframes: parentId === null && explicit.has(clip.id) && (locateClip(source, clip.id).node.attrs ?? []).some(item => item.name === "data-volume-keyframes"),
        motion: withTransition(
          motionOf(ownMotion.get(clip.id) ?? { clipId: clip.id, ordinal: 0, tag: clip.tag, own: true, attrs: {} }),
          clip,
        ),
        // Um ponto por tempo, volume e propriedades visuais juntos (docs/contract.md §9d); o que a rota
        // `/keyframes` edita. Os descendentes só aparecem como tempos, sem edição.
        keyframes: mergeKeyframePoints([...(clip.keyframes ?? []), ...(clip.volumeExtensionKeyframes ?? [])].map(point => ({ ...point, time: Math.round((point.time - (clip.volumeElapsed ?? 0)) * 1000) / 1000 })), (ownMotion.get(clip.id)?.keyframes ?? [])
          .map(point => ({ ...point, time: Math.round((point.time - (clip.animationElapsed ?? 0)) * 1000) / 1000 })))
          .filter(point => point.time >= 0 && point.time <= (clipDuration(clip) ?? Infinity)),
        descendantKeyframeTimes: [...(descendantTimes.get(clip.id) ?? [])]
          .map(time => Math.round((time - (clip.animationElapsed ?? 0)) * 1000) / 1000)
          .filter(time => time >= 0 && time <= (clipDuration(clip) ?? Infinity)).sort((a, b) => a - b),
        hasChildren: clip.children.length > 0 || clip.isSubComposition,
        isSubComposition: clip.isSubComposition,
        captions: parentId === null && captionHosts.has(clip.id),
        parentId,
        // Só clip de topo com data-clip-id explícito aceita ferramentas de edição.
        editable: parentId === null && explicit.has(clip.id),
      })),
      diagnostics: composition.diagnostics,
    };
  };

  const refuseLinkedTiming = (source: string, ids: string[]): void => {
    const groups = clipLinkGroups(source);
    const linked = ids.find((id) => groups.has(id));
    if (linked) throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", `O clip "${linked}" está vinculado; desvincule antes de cortar ou mover.`);
  };

  const preserveLinkedTiming = (before: string, after: string): void => {
    const groups = clipLinkGroups(before);
    validated(after, "a edição deixaria o contrato inválido");
    const afterGroups = clipLinkGroups(after);
    if (groups.size !== afterGroups.size || [...groups].some(([id, group]) => afterGroups.get(id) !== group)) {
      throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", "A edição alteraria membros de um vínculo; desvincule antes.");
    }
    if (!groups.size) return;
    const oldClips = loadComposition(before).clips;
    const newClips = loadComposition(after).clips;
    for (const id of groups.keys()) {
      const a = oldClips.find((clip) => clip.id === id);
      const b = newClips.find((clip) => clip.id === id);
      if (!a || !b || a.start !== b.start || a.end !== b.end || a.offset !== b.offset || a.playbackRate !== b.playbackRate) {
        throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", `A edição alteraria o tempo do clip vinculado "${id}"; desvincule antes de mover ou cortar.`);
      }
    }
  };

  const editLinks = async (mode: "link" | "unlink", req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const source = await readLocked(entryPath, "utf8");
    if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
    if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== "string")) throw new ReplyError(400, "E_BODY_INVALID", "Informe os IDs dos clips.");
    let next: string;
    try {
      next = mode === "link" ? linkClips(source, body.ids as string[], body.groupId as string) : unlinkClips(source, body.ids as string[]);
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    validated(next, "o vínculo deixaria o contrato inválido");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "O arquivo mudou durante a edição; recarregue.");
    if (next !== source) await commit(mode === "link" ? "vincular clips" : "desvincular clips", source, next, entryPath, true);
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), history: history.state() });
  };

  const updateTrackLock = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const source = await readLocked(entryPath, "utf8");
    if (body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
    if (typeof body.kind !== "string" || !["audio", "video", "text"].includes(body.kind) || typeof body.track !== "number" ||
        !Number.isSafeInteger(body.track) || typeof body.locked !== "boolean") {
      throw new ReplyError(400, "E_BODY_INVALID", "Informe a faixa e se ela deve ficar bloqueada.");
    }
    const key = `${body.kind}:${body.track}`;
    const locks = protectedTracks(source);
    if (body.locked && !loadComposition(source).clips.some(clip => clipTrackKey(clip) === key)) throw new ReplyError(400, "E_BODY_INVALID", "Faixa não encontrada.");
    if (locks.has(key) !== body.locked) {
      if (body.locked) locks.add(key); else locks.delete(key);
      const next = editComposition(source, { trackLocks: [...locks].sort() });
      await commit(body.locked ? "bloquear faixa" : "desbloquear faixa", source, next);
    }
    sendJson(res, 200, { ok: true, history: history.state() });
  };

  const fadeTrack = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const source = await readLocked(entryPath, "utf8");
    if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
    if (typeof body.track !== "number" || typeof body.fadeIn !== "number" || typeof body.fadeOut !== "number") throw new ReplyError(400, "E_BODY_INVALID", "Informe faixa e fades numéricos.");
    if (body.group !== undefined && body.group !== "audio" && body.group !== "visual") throw new ReplyError(400, "E_BODY_INVALID", "Grupo inválido.");
    if (body.replaceExisting !== undefined && typeof body.replaceExisting !== "boolean") throw new ReplyError(400, "E_BODY_INVALID", "Opção de substituição inválida.");
    let videoIds: Set<string> | undefined;
    const checked: { file: string; realFile: string; hash: string }[] = [];
    if (body.group === "visual") {
      videoIds = new Set<string>();
      for (const clip of loadComposition(source).clips.filter(c => c.tag === "video" && c.track === body.track && c.hasAudio === true)) {
        const src = clip.mediaSrc;
        if (!src || isAbsolute(src) || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.split(/[\\/]/).some(part => part.startsWith("."))) throw new ReplyError(400, "E_FADE_TRACK_SOURCE", "Vídeo precisa ser local e acessível dentro do projeto.");
        const file = inside(entryDir, src);
        let realFile: string;
        try {
          if (!file) throw new Error("fora do projeto");
          const root = await realpath(entryDir); realFile = await realpath(file);
          if (!inside(root, relative(root, realFile)) || !(await stat(realFile)).isFile()) throw new Error("fora do projeto");
        } catch { throw new ReplyError(400, "E_FADE_TRACK_SOURCE", "Vídeo inacessível ou fora do projeto."); }
        const hash = await hashMedia(realFile);
        let streams: unknown;
        try {
          const { stdout } = await promisify(execFile)(await ffprobePath(), ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "json", "--", realFile]);
          streams = (JSON.parse(stdout) as { streams?: unknown }).streams;
          if (!Array.isArray(streams)) throw new Error("resposta inválida");
        } catch { throw new ReplyError(400, "E_FADE_TRACK_PROBE", "Não foi possível verificar o áudio do vídeo."); }
        if ((streams as unknown[]).length) videoIds.add(clip.id);
        checked.push({ file: file!, realFile, hash });
      }
    }
    let next: string;
    try { next = fadeAudioTrack(source, body.track, body.fadeIn, body.fadeOut, videoIds, body.replaceExisting === true); }
    catch (error) { if (error instanceof EditError) throw new ReplyError(400, error.code, error.message); throw error; }
    validated(next, "fades inválidos");
    for (const media of checked) if (await realpath(media.file) !== media.realFile || await hashMedia(media.realFile) !== media.hash) throw new ReplyError(409, "E_EDIT_CONFLICT", "A mídia mudou durante a edição.");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "O arquivo mudou durante a edição.");
    if (next !== source) await commit("aplicar fades à faixa", source, next);
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), history: history.state() });
  };

  const patchClip = async (clipId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const patch: ClipPatch = { clipId };
    if (body.attributes !== undefined) {
      const attributes = objectBody(body.attributes);
      const parsed: Record<string, string | null> = {};
      for (const [name, value] of Object.entries(attributes)) {
        if (value !== null && typeof value !== "string") {
          throw new ReplyError(400, "E_ATTRIBUTE_INVALID", `atributo "${name}" precisa ser texto ou null`);
        }
        parsed[name] = value;
      }
      patch.attributes = parsed;
    }
    if (body.text !== undefined) {
      if (typeof body.text !== "string") {
        throw new ReplyError(400, "E_TEXT_NOT_EDITABLE", '"text" precisa ser texto');
      }
      patch.text = body.text;
    }
    if (body.textParts !== undefined) {
      patch.textParts = parseTextParts(body.textParts);
    }

    const source = await readLocked(entryPath, "utf8");
    if (patch.attributes && Object.hasOwn(patch.attributes, TEXT_FORMAT_ATTR)) throw new ReplyError(400, "E_TEXT_FORMAT", "Use os controles de formatação por trecho.");
    if (patch.attributes && Object.hasOwn(patch.attributes, "data-playback-reverse")) throw new ReplyError(400, "E_MEDIA_REVERSE_INVALID", "Use a edição vinculada de direção da reprodução.");
    if (patch.attributes && Object.hasOwn(patch.attributes, "data-speed-curve")) throw new ReplyError(400, "E_MEDIA_SPEED_CURVE_INVALID", "Use a edição vinculada de curva de velocidade.");
    if (body.textFormat !== undefined) {
      if (body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "O texto mudou. Reabra o clipe antes de formatar.");
      patch.textFormat = await checkedTextFormat(body.textFormat);
    }
    if (patch.attributes && Object.hasOwn(patch.attributes, "data-ff-link-group")) throw new ReplyError(400, "E_ATTRIBUTE_INVALID", "Use a API de vínculos.");
    if (patch.attributes && ["data-start", "data-duration", "data-end", "data-offset"].some((key) => Object.hasOwn(patch.attributes!, key))) {
      try { refuseLinkedTiming(source, [clipId]); }
      catch (error) { if (error instanceof EditError) throw new ReplyError(400, error.code, error.message); throw error; }
    }
    if (patch.attributes && Object.hasOwn(patch.attributes, "data-ff-label")) {
      if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
      if (!explicitClipIds(source).has(clipId) || !loadComposition(source).clips.some((clip) => clip.id === clipId)) throw new ReplyError(400, "E_CLIP_NOT_FOUND", "nome editável apenas em clip de topo com ID explícito");
    }
    let next: string;
    try {
      next = applyStudioClipPatch(source, patch);
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    preserveLinkedTiming(source, next);
    const composition = patch.textFormat || ((patch.textParts || patch.text !== undefined) && next.includes(TEXT_FORMAT_ATTR))
      ? await validatedTree(next, "a edição deixaria o contrato inválido") : validated(next, "a edição deixaria o contrato inválido");
    await commit(`editar ${clipId}`, source, next);
    sendJson(res, 200, {
      ok: true,
      duration: durationOf(composition),
      diagnostics: composition.diagnostics,
      history: history.state(),
    });
  };

  /**
   * `POST /api/composition` com `{duration?, width?, height?, fps?}`; ver `editComposition`. `duration: null`
   * remove `data-duration` (derivada). O contrato valida o resultado antes de ir ao arquivo e à história.
   */
  const patchComposition = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const patch: CompositionPatch = {};
    if (body.duration !== undefined) patch.duration = body.duration === null ? null : numeric(body, "duration");
    if (body.width !== undefined) patch.width = numeric(body, "width");
    if (body.height !== undefined) patch.height = numeric(body, "height");
    if (body.fps !== undefined) {
      // `30` (número) e `"30"` valem igual; racional só como texto.
      if (typeof body.fps === "number" && Number.isFinite(body.fps)) patch.fps = String(body.fps);
      else if (typeof body.fps === "string") patch.fps = body.fps;
      else throw new ReplyError(400, "E_BODY_INVALID", '"fps" precisa ser texto ("30", "30000/1001") ou número');
    }

    const source = await readLocked(entryPath, "utf8");
    if (body.revision !== undefined && (typeof body.revision !== "string" || body.revision !== sourceRevision(source))) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
    if (body.audioNormalization !== undefined) {
      if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
      if (typeof body.audioNormalization !== "boolean") throw new ReplyError(400, "E_BODY_INVALID", "normalização precisa ser booleana");
      patch.audioNormalization = body.audioNormalization;
    }
    if (body.audioMixer !== undefined) {
      if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição antes de editar o mixer");
      if (!Array.isArray(body.audioMixer)) throw new ReplyError(400, "E_BODY_INVALID", "mixer precisa ser uma lista");
      patch.audioMixer = body.audioMixer;
    }
    if (body.markers !== undefined) {
      if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição antes de editar marcadores");
      if (!Array.isArray(body.markers) || body.markers.some((n: unknown) => typeof n !== "number" || !Number.isFinite(n) || n < 0)) throw new ReplyError(400, "E_BODY_INVALID", "marcadores inválidos");
      patch.markers = body.markers as number[];
    }
    if (body.frameRange !== undefined) {
      if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
      const r: any = body.frameRange;
      if (r !== null && (!r || typeof r !== "object" || Array.isArray(r) || Object.keys(r).sort().join(",") !== "in,out" || [r.in, r.out].some((n: unknown) => n !== null && (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)) || (r.in !== null && r.out !== null && r.in > r.out))) throw new ReplyError(400, "E_BODY_INVALID", "intervalo de quadros inválido");
      patch.frameRange = r;
    }
    let next: string;
    try {
      next = editComposition(source, patch);
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    const composition = validated(next, "a edição da composição deixaria o contrato inválido");
    if (patch.audioMixer !== undefined && composition.clips.some(clip => clip.isSubComposition)) {
      await validatedTree(next, "o mixer deixaria a árvore da composição inválida");
    }
    const range = readCompositionFrameRange(next);
    if (range) {
      const duration = durationOf(composition);
      const fps = composition.fps;
      const frames = duration === null || !fps ? 0 : Math.ceil(duration * fps.num / fps.den);
      if ([range.in, range.out].some(n => n !== null && n >= frames)) throw new ReplyError(400, "E_BODY_INVALID", "intervalo fora da composição");
    }
    if (body.revision !== undefined && await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
    if (next !== source) await commit("editar composição", source, next);
    sendJson(res, 200, { ok: true, duration: durationOf(composition), diagnostics: composition.diagnostics, history: history.state() });
  };

  const insertClip = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const template = body.template;
    // Templates explícitos; blocos do catálogo usam `POST /api/blocks`.
    if (template !== "text" && template !== "rectangle") {
      const message = `template desconhecido: ${JSON.stringify(template)}`;
      throw new ReplyError(400, "E_TEMPLATE_INVALID", message, [
        { code: "E_TEMPLATE_INVALID", severity: "error", message, hint: 'use "text" ou "rectangle"; para um bloco do catálogo use POST /api/blocks' },
      ]);
    }
    const start = numeric(body, "start");
    const duration = numeric(body, "duration");
    if (template === "rectangle" && start < 0) throw new ReplyError(400, "E_BODY_INVALID", '"start" precisa ser >= 0');
    if (duration <= 0) throw new ReplyError(400, "E_BODY_INVALID", '"duration" precisa ser > 0');

    const source = await readLocked(entryPath, "utf8");
    const root = findRootClose(source);
    if (root === null) {
      throw new ReplyError(400, "E_ROOT_NOT_FOUND", "elemento com data-composition-id não encontrado");
    }
    const id = nextClipId(source);
    const track = topTrack(source);
    // `position:absolute` porque a camada (`z-index`, §4) só vale em elemento posicionado.
    const style = template === "text" ? "position:absolute;left:0;right:0;top:45%;text-align:center" : "position:absolute;left:25%;top:25%;width:50%;height:50%;background-color:#ffffff;opacity:1";
    const markup = `\n  <div data-clip-id="${id}" data-start="${start}" data-duration="${duration}" data-track="${track}" class="clip" style="${style}">${template === "text" ? "Texto" : ""}</div>\n`;
    const next = source.slice(0, root.index) + markup + source.slice(root.index);

    validated(next, "o clip novo deixaria o contrato inválido");
    await commit(template === "text" ? "inserir texto" : "inserir retângulo", source, next);
    sendJson(res, 200, { ok: true, id, history: history.state() });
  };

  /** Faixa de um clip visual novo (EDT-44): uma acima da maior faixa visual da raiz, 0 se não há nenhuma. */
  const topTrack = (source: string): number => {
    const visualTracks = loadComposition(source)
      .clips.filter((clip) => clipKind(clip) !== "audio")
      .map((clip) => clip.track);
    return visualTracks.length === 0 ? 0 : Math.max(...visualTracks) + 1;
  };

  /**
   * Valida a árvore inteira, sub-composições incluídas (`loadComposition` sozinho só lê o arquivo de entrada): id
   * duplicado entre arquivos, raiz ausente ou duração sem resolver no arquivo inlinado barram a mutação.
   */
  const validatedTree = async (next: string, message: string, files?: ReadonlyMap<string, string>): Promise<ReturnType<typeof loadComposition>> => {
    const compiled = await compileComposition({ entryHtml: next, entryDir, entryPath, ...(files === undefined ? {} : { files }) });
    if (!compiled.composition.ok) throw new ReplyError(400, "E_CONTRACT_INVALID", message, compiled.composition.diagnostics);
    return compiled.composition;
  };

  const patchLayer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { id, revision: expected, style, text, name, positionLocked, textFormat } = objectBody(await bodyJson(req));
    if (typeof id !== "string" || typeof expected !== "string" ||
      (style !== undefined && typeof style !== "string") || (name !== undefined && typeof name !== "string") || (positionLocked !== undefined && typeof positionLocked !== "boolean") || (style === undefined && text === undefined && name === undefined && positionLocked === undefined && textFormat === undefined)) {
      throw new ReplyError(400, "E_BODY_INVALID", "informe a camada, a versão e o estilo ou texto a editar");
    }
    const patch = { ...(positionLocked !== undefined ? { positionLocked } : {}), ...(name !== undefined ? { name } : {}), ...(style !== undefined ? { style } : {}), ...(text !== undefined ? { textParts: parseTextParts(text) } : {}), ...(textFormat !== undefined ? { textFormat: await checkedTextFormat(textFormat) } : {}) };
    const { layers } = await loadPreview();
    const layer = layers.get(id);
    if (!layer) throw new ReplyError(404, "E_CLIP_NOT_FOUND", "camada não encontrada no preview");
    if (name !== undefined && layer.file !== entryPath) throw new ReplyError(400, "E_ATTRIBUTE_INVALID", "nomear camadas de subcomposições ainda não é suportado");
    const fileFromRoot = relative(await realpath(entryDir), await realpath(layer.file));
    if (isAbsolute(fileFromRoot) || fileFromRoot === ".." || fileFromRoot.startsWith(".." + sep)) {
      throw new ReplyError(403, "E_BODY_INVALID", "arquivo da camada fora da composição");
    }
    if (layer.file !== entryPath) await exclusiveCaption(await readLocked(entryPath, "utf8"), layer.file, "layer");
    const source = await readLocked(layer.file, "utf8");
    if (expected !== sourceRevision(source) || expected !== layer.data.revision) {
      throw new ReplyError(409, "E_HISTORY_STALE", "a composição mudou desde que esta camada foi aberta");
    }
    let next: string;
    try {
      next = editStudioLayer(source, layer.ordinal, patch);
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    if (next !== source) {
      const files = layer.file === entryPath ? undefined : new Map([[layer.file, next]]);
      await validatedTree(files === undefined ? next : await readLocked(entryPath, "utf8"), "a camada deixaria o contrato inválido", files);
      if (await readLocked(layer.file, "utf8") !== source) {
        throw new ReplyError(409, "E_HISTORY_STALE", "o arquivo mudou enquanto a edição da camada era validada");
      }
      await commit("editar camada " + layer.data.label, source, next, layer.file);
    }
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), history: history.state() });
  };

  /**
   * `POST /api/blocks` com `{slug, start}` (EDT-88): copia o bloco do catálogo para `blocks/<slug>/` com a mesma rotina do
   * `frankframes blocks add` e insere um host `data-composition-src` no tempo pedido, com a duração do bloco. Os arquivos
   * copiados ficam no projeto mesmo se o clip for desfeito ou apagado; copiar de novo nunca sobrescreve edição sua.
   */
  const insertBlock = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const slug = body.slug;
    if (typeof slug !== "string" || slug === "") throw new ReplyError(400, "E_BODY_INVALID", '"slug" precisa ser texto');
    const start = numeric(body, "start");
    if (start < 0) throw new ReplyError(400, "E_BODY_INVALID", '"start" precisa ser >= 0');

    let block: ReturnType<typeof listBlocks>[number] | undefined;
    try {
      block = listBlocks().find((candidate) => candidate.slug === slug);
    } catch (error) {
      throw new ReplyError(500, "E_CATALOG", (error as Error).message);
    }
    if (block === undefined) {
      const unknown = new UnknownBlockError(slug);
      throw new ReplyError(404, unknown.code, unknown.message, [
        { code: unknown.code, severity: "error", message: unknown.message, hint: unknown.hint },
      ]);
    }

    const source = await readLocked(entryPath, "utf8");
    const root = findRootClose(source);
    if (root === null) throw new ReplyError(400, "E_ROOT_NOT_FOUND", "elemento com data-composition-id não encontrado");

    const target = join(entryDir, BLOCKS_DIR, slug);
    const reused = (await statIfPresent(target)) !== undefined;
    if (!reused) await installBlock(slug, target);

    const id = nextClipId(source);
    const src = `${BLOCKS_DIR}/${slug}/index.html`;
    const markup = `\n  ${subCompositionMarkup(id, src, start, block.durationSeconds, topTrack(source))}\n`;
    const next = source.slice(0, root.index) + markup + source.slice(root.index);
    await validatedTree(next, `o bloco ${slug} deixaria o contrato inválido`);
    await commit(`inserir bloco ${slug}`, source, next);
    sendJson(res, 200, { ok: true, id, slug, src, duration: block.durationSeconds, reused, history: history.state() });
  };

  /**
   * `.html` local pelo Importar (EDT-88): vira sub-composição no tempo pedido, com a duração derivada da raiz do arquivo
   * (§5). O arquivo vai para `compositions/`; se não for uma composição válida, é descartado e nada muda no projeto.
   */
  const importSubComposition = async (name: string, start: number, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const source = await readLocked(entryPath, "utf8");
    const root = findRootClose(source);
    if (root === null) throw new ReplyError(400, "E_ROOT_NOT_FOUND", "elemento com data-composition-id não encontrado");

    let stored: Awaited<ReturnType<typeof storeMedia>>;
    try {
      stored = await storeMedia(req, entryDir, name, COMPOSITIONS_DIR);
    } catch (error) {
      if (error instanceof MediaUploadError) throw new ReplyError(error.status, error.code, error.message);
      throw error;
    }
    try {
      const inner = loadComposition(await readLocked(stored.file, "utf8"));
      if (!inner.ok) throw new ReplyError(400, "E_CONTRACT_INVALID", `${name} não é uma sub-composição válida`, inner.diagnostics);
      if (inner.duration.kind === "unresolved") {
        throw new ReplyError(400, "E_CONTRACT_INVALID", `${name} não tem duração resolvida`, [
          { code: "E_DURATION_UNRESOLVED", severity: "error", message: "duração da sub-composição não resolvida", hint: "declare data-duration na raiz do arquivo" },
        ]);
      }
      const duration = inner.duration.seconds;
      const id = nextClipId(source);
      const markup = `\n  ${subCompositionMarkup(id, stored.src, start, duration, topTrack(source))}\n`;
      const next = source.slice(0, root.index) + markup + source.slice(root.index);
      await validatedTree(next, `a sub-composição ${name} deixaria o contrato inválido`);
      await commit(`importar ${stored.src}`, source, next);
      sendJson(res, 200, { ok: true, id, src: stored.src, kind: "composition", duration, reused: !stored.created, history: history.state() });
    } catch (error) {
      if (stored.created) discardUnattached(stored.file, stored.src);
      throw error;
    }
  };

  const insertCaptions = async (segments: Parameters<typeof buildCaptionComposition>[0], name: string, res: ServerResponse, expected?: string, style?: import("@frankframes/producer").CaptionStyle, preserveText = false, verifyMedia?: () => Promise<void>): Promise<void> => {
    const source = await readLocked(entryPath, "utf8");
    if (expected !== undefined && sourceRevision(source) !== expected) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; transcreva novamente.");
    const root = findRootClose(source);
    if (!root) throw new ReplyError(400, "E_ROOT_NOT_FOUND", "elemento com data-composition-id não encontrado");
    const composition = loadComposition(source);
    if (preserveText) {
      if (composition.duration.kind === "unresolved") throw hintedError(400, "E_SRT_INVALID", "A duração da composição ainda não está resolvida.", "Defina a duração ou resolva os tempos dos clipes antes de importar.");
      for (const [index, segment] of segments.entries()) {
        if (segment.end > composition.duration.seconds) throw hintedError(400, "E_SRT_INVALID", `Cue ${index + 1} termina em ${segment.end}s, além da duração ${composition.duration.seconds}s.`, "Ajuste o SRT ou aumente a duração da composição.");
      }
    }
    const id = nextClipId(source);
    const html = buildCaptionComposition(segments, { width: composition.width ?? 1920, height: composition.height ?? 1080, fps: composition.fps, ...(style ? { style } : {}), ...(preserveText ? { preserveText: true } : {}) })
      .replace(/data-clip-id="cap-(\d+)"/g, `data-clip-id="${id}-cap-$1"`);
    const hash = createHash("sha256").update(html).digest("hex").slice(0, 16);
    const src = `${COMPOSITIONS_DIR}/srt-${hash}.html`;
    const file = join(entryDir, src);
    await mkdir(dirname(file), { recursive: true });
    await safeProjectFile(file);
    let created = false;
    try { await writeFile(file, html, { encoding: "utf8", flag: "wx" }); created = true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await readLocked(file, "utf8") !== html) throw new ReplyError(409, "E_SRT_EXISTS", "arquivo de legendas existente foi alterado");
    }
    try {
      const duration = Math.max(...segments.map((segment) => segment.end));
      const markup = `\n  ${subCompositionMarkup(id, src, 0, duration, topTrack(source))}\n`;
      const next = source.slice(0, root.index) + markup + source.slice(root.index);
      await validatedTree(next, "o SRT deixaria o contrato inválido");
      await verifyMedia?.();
      if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; transcreva novamente.");
      await commit(`importar ${name}`, source, next);
      sendJson(res, 200, { ok: true, id, src, duration, reused: !created, history: history.state() });
    } catch (error) { if (created) discardUnattached(file, src); throw error; }
  };

  const reviewTranscription = async (req: IncomingMessage, res: ServerResponse, apply: boolean): Promise<void> => {
    const controller = new AbortController();
    const signal = controller.signal;
    const disconnected = () => { if (!res.writableFinished) controller.abort(); };
    res.once("close", disconnected);
    try {
      if (res.destroyed) controller.abort();
      const { token, clipId, revision, selected } = objectBody(await bodyJson(req));
      const item = typeof token === "string" ? pendingTranscriptions.get(token) : undefined;
      if (!item || item.expires <= Date.now()) throw new ReplyError(409, "E_TRANSCRIBE_EXPIRED", "A transcrição expirou. Transcreva o clipe novamente.");
      const pending = JSON.parse(item.json) as Pending;
      if (clipId !== pending.clipId || revision !== pending.revision) throw new ReplyError(409, "E_TRANSCRIBE_STALE", "A seleção mudou. Reabra a transcrição.");
      const source = await readLocked(entryPath, "utf8");
      if (sourceRevision(source) !== pending.revision || await realpath(pending.sourcePath).catch(() => "") !== pending.file) {
        throw new ReplyError(409, "E_SOURCE_STALE", "A composição ou a mídia mudou. Transcreva o clipe novamente.");
      }
      const composition = loadComposition(source);
      const clip = composition.clips.find(item => item.id === clipId);
      if (!composition.ok || !clip || clip.start === undefined || clip.end === undefined) throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "O tempo do clipe não está resolvido.");
      if (!pending.words.length) throw new ReplyError(400, "E_TRANSCRIBE_WORDS", "Escolha uma transcrição com tempos por palavra para revisar cortes.");
      if (selected !== undefined && (!Array.isArray(selected) || selected.some(value => !Number.isSafeInteger(value)))) {
        throw new ReplyError(400, "E_TRANSCRIPT_CUT", "Seleção de palavras inválida.");
      }
      if (await hashMedia(pending.file, signal) !== pending.mediaHash) {
        throw new ReplyError(409, "E_SOURCE_STALE", "A mídia mudou. Transcreva o clipe novamente.");
      }
      const window = { start: clip.start, offset: clip.offset, playbackRate: clip.playbackRate, duration: clip.end - clip.start, speedCurve: clip.speedCurve };
      try {
        const uncertain = wordsToTimeline(pending.uncertainWords ?? [], window);
        const words = transcriptReviewWords(pending.words, window).map(word => ({...word, ...(uncertain.some(item => item.start===word.start && item.end===word.end && item.word===word.word) ? {uncertain:true,suggested:false} : {})}));
        if (Array.isArray(selected) && words.some(word => word.uncertain && selected.includes(word.index))) throw hintedError(400, "E_TRANSCRIBE_TIMING", "Uma palavra selecionada termina fora do trecho e não pode ser cortada com precisão.", "Amplie o trecho e transcreva novamente antes de cortar essa palavra.");
        const cuts = planTranscriptCuts(words, selected ?? [], window, composition.fps);
        let next = source;
        const captionChanges = new Map<string, { before: string; after: string }>();
        if (apply) {
          if (!cuts.length) throw new ReplyError(400, "E_TRANSCRIPT_CUT", "Selecione pelo menos uma palavra para aplicar.");
          const frameTime = (frame: number) => frame * composition.fps.den / composition.fps.num;
          const hosts = await captionHostIds(composition.clips);
          for (const cut of cuts.toReversed()) {
            const start = frameTime(cut.startFrame);
            const end = frameTime(cut.endFrame);
            const current = loadComposition(next);
            const retimed = new Set<string>();
            for (const host of current.clips) {
              if (!hosts.has(host.id) || host.start === undefined || host.end === undefined ||
                  host.end <= start || host.start >= end || (host.start >= start && host.end <= end)) continue;
              if (host.offset !== 0 || host.playbackRate !== 1 || current.motion[host.id]) {
                throw new ReplyError(400, "E_TRANSCRIPT_CUT", "O corte atravessa uma faixa de legendas com janela ou animação personalizada.");
              }
              const { file, html } = await captionsFile(host.id, current);
              await exclusiveCaption(source, file);
              const existing = captionChanges.get(file);
              const after = removeCaptionInterval(existing?.after ?? html, Math.max(0, start - host.start), Math.min(end, host.end) - host.start);
              captionChanges.set(file, { before: existing?.before ?? html, after });
              retimed.add(host.id);
            }
            next = removeTimelineInterval(next, start, end, () => `corte-${crypto.randomUUID()}`, retimed);
          }
          await validatedTree(next, "O corte por transcrição deixaria a composição inválida.", new Map([...captionChanges].map(([file, change]) => [file, change.after])));
        }
        if (sourceRevision(await readLocked(entryPath, "utf8")) !== pending.revision ||
            await realpath(pending.sourcePath).catch(() => "") !== pending.file) {
          throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou durante a revisão.");
        }
        if (apply) {
          if (await hashMedia(pending.file, signal) !== pending.mediaHash) throw new ReplyError(409, "E_SOURCE_STALE", "A mídia mudou durante a revisão.");
          const changes = [...captionChanges].flatMap(([file, change]) =>
            change.before === change.after ? [] : [{ path: relative(entryDir, file).replaceAll("\\", "/"), ...change }]);
          signal.throwIfAborted();
          if (changes.length) {
            await protectTrackEdit(source, next, changes.map(change => join(entryDir, change.path)));
            signal.throwIfAborted();
            await fileSerial(entryPath, async () => {
              history.commit("cortar pela transcrição", { version: 1, changes: [{ path: entryName, before: source, after: next }, ...changes] });
            });
            subCompositionChanged();
          } else {
            await commit("cortar pela transcrição", source, next, entryPath, true);
          }
          removePending(token as string);
          sendJson(res, 200, { ok: true, cuts, history: history.state() });
          return;
        }
        sendJson(res, 200, { words, cuts, start: clip.start, end: clip.end, fps: composition.fps });
      } catch (error) {
        if (error instanceof TranscribeError || error instanceof EditError) throw new ReplyError(400, error.code, error.message);
        throw error;
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      res.off("close", disconnected);
    }
  };

  const applyStudioTranscription = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { token, clipId, revision, style, translateTo } = objectBody(await bodyJson(req));
    if (style !== undefined && (typeof style !== "string" || !Object.hasOwn(CAPTION_STYLES, style))) {
      throw new ReplyError(400, "E_CAPTION_STYLE", "Modelo de legenda inválido.");
    }
    let target: string | undefined;
    if (translateTo !== undefined) {
      try {
        if (typeof translateTo !== "string" || !translateTo.trim()) throw new RangeError();
        target = Intl.getCanonicalLocales(translateTo.trim())[0];
      } catch {
        throw new ReplyError(400, "E_BODY_INVALID", "Informe o código do idioma da tradução, como en ou es.");
      }
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const disconnected = () => { if (!res.writableFinished) controller.abort(); };
    res.once("close", disconnected);
    try {
      if (res.destroyed) controller.abort();
      const item = typeof token === "string" ? pendingTranscriptions.get(token) : undefined;
      if (typeof token !== "string" || !item || item.expires <= Date.now()) {
        if (typeof token === "string" && item) removePending(token);
        throw hintedError(409, "E_TRANSCRIBE_EXPIRED", "A transcrição expirou ou não está mais disponível.", "Transcreva novamente para aplicar as legendas.");
      }
      const pending = JSON.parse(item.json) as Pending;
      if (clipId !== pending.clipId || revision !== pending.revision) {
        throw new ReplyError(409, "E_TRANSCRIBE_STALE", "Seleção ou transcrição alterada; transcreva novamente.");
      }
      if (target && !pending.canTranslate) throw new ReplyError(400, "E_TRANSLATION_FAILED", "Este provedor não oferece tradução configurada.");
      const checkSource = async () => {
        const html = await readLocked(entryPath, "utf8");
        if (sourceRevision(html) !== pending.revision || await realpath(pending.sourcePath).catch(() => "") !== pending.file ||
            await hashMedia(pending.file, signal) !== pending.mediaHash) {
          throw new ReplyError(409, "E_SOURCE_STALE", "A origem mudou; transcreva novamente.");
        }
        return html;
      };
      const source = await checkSource();
      const composition = loadComposition(source);
      const clip = composition.clips.find(item => item.id === clipId);
      if (!clip || clip.start === undefined || clip.end === undefined) throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "O tempo do clip não está resolvido.");
      const window = { start: clip.start, offset: clip.offset, playbackRate: clip.playbackRate, duration: clip.end - clip.start, speedCurve: clip.speedCurve };
      let cues: Parameters<typeof buildCaptionComposition>[0];
      if (pending.words.length) {
        const words = wordsToTimeline(pending.words, window);
        const groups: Word[][] = [];
        for (const word of words) {
          const group = groups.at(-1);
          const text = group?.map(w => w.word).join(" ") ?? "";
          if (!group || group.length >= 7 || word.end - group[0]!.start > 4 || text.length + word.word.length + 1 > 42 || /[.!?…]["'”’)]*$/.test(group.at(-1)!.word)) groups.push([word]);
          else group.push(word);
        }
        cues = groups.map(group => ({ start: group[0]!.start, end: Math.max(...group.map(w => w.end)), text: group.map(w => w.word).join(" "), words: group }));
      } else {
        cues = wordsToTimeline(pending.segments.map(segment => ({ word: segment.text, start: segment.start, end: segment.end })), window)
          .map(segment => ({ start: segment.start, end: segment.end, text: segment.word }));
      }
      if (!cues.length) throw new ReplyError(400, "E_TRANSCRIBE_WORDS", pending.words.length || pending.segments.length ?
        "Nenhuma fala está dentro do trecho selecionado." : "A transcrição não contém palavras ou segmentos com tempo.");
      const preset = style as import("@frankframes/producer").CaptionStyle | undefined;
      if (target) {
        const original = readCaptionFile(buildCaptionComposition(cues, {
          width: composition.width, height: composition.height, fps: composition.fps, style: preset,
        })).cues;
        try {
          const config = await studioTranscribeConfig(pending.provider);
          const transcriber = await (options.transcribeProvider ?? resolveProvider)({ provider: pending.provider, ...config });
          if (!transcriber.translate) throw new ReplyError(400, "E_TRANSLATION_FAILED", "A tradução foi desativada ou não está disponível.");
          signal.throwIfAborted();
          const lines = await transcriber.translate(original.map(cue => cue.text), { to: target, signal });
          if (lines.length !== original.length || lines.some(line => typeof line !== "string" || !line.trim())) {
            throw new TranscribeError("E_TRANSLATION_FAILED", "Resposta de tradução incompleta.");
          }
          cues = original.map((cue, index) => ({ start: cue.start, end: cue.end, text: cue.text + "\n" + lines[index]!.replace(/\s+/g, " ").trim() }));
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof ReplyError) throw error;
          throw new ReplyError(502, "E_TRANSLATION_FAILED", "Não foi possível traduzir todas as legendas. Confira o modelo de tradução do provedor e tente novamente.");
        }
      }
      await options.beforeTranscriptionQueue?.();
      await serial(async () => {
        signal.throwIfAborted();
        if (pendingTranscriptions.get(token) !== item || item.expires <= Date.now()) {
          throw new ReplyError(409, "E_TRANSCRIBE_EXPIRED", "A transcrição expirou ou já foi aplicada.");
        }
        signal.throwIfAborted();
        await insertCaptions(cues, target ? "legendas bilíngues" : "transcrição", res, pending.revision, preset, target !== undefined, async () => { await checkSource(); });
        removePending(token);
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof TranscribeError || error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    } finally {
      res.off("close", disconnected);
    }
  };

  /** `POST /api/media?name=<arquivo>&start=<s>` com o arquivo cru no corpo. */
  const measureImageRequest = async (file: string, res: ServerResponse): Promise<Awaited<ReturnType<typeof measureMedia>>> => {
    const controller = new AbortController();
    const closed = () => { if (!res.writableFinished) controller.abort(); };
    res.once("close", closed);
    try {
      if (res.destroyed) controller.abort();
      return await measureMedia(await ffprobePath(), file, "img", controller.signal);
    } finally { res.removeListener("close", closed); }
  };

  const importMedia = async (url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const name = url.searchParams.get("name") ?? "";
    const libraryOnly = url.searchParams.get("libraryOnly") === "1";
    if (libraryOnly && !["img", "video"].includes(mediaKind(name) ?? "")) {
      throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "Escolha um arquivo de imagem ou vídeo para a biblioteca.");
    }
    if (extname(name).toLowerCase() === ".srt") {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_BODY_BYTES) throw new ReplyError(413, "E_SRT_INVALID", "SRT excede 1 MB");
        chunks.push(bytes);
      }
      let decoded: string;
      try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)); }
      catch { throw hintedError(400, "E_SRT_INVALID", "O arquivo SRT não está em UTF-8 válido.", "Salve o arquivo como UTF-8 e importe novamente."); }
      const text = decoded.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
      const time = (value: string, index: number): number => {
        const m = /^(\d{2,}):(\d{2}):(\d{2}),(\d{3})$/.exec(value);
        if (!m || Number(m[2]) > 59 || Number(m[3]) > 59 || !Number.isSafeInteger(Number(m[1])) || !Number.isSafeInteger(Number(m[1]) * 3600000)) throw hintedError(400, "E_SRT_INVALID", `Cue ${index + 1}: tempo SRT inválido: ${value}.`, "Use minutos e segundos entre 00 e 59 e horas representáveis.");
        return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
      };
      const segments = text.split(/\n[ \t]*\n(?=\d+\n[^\n]*-->)/).map((block, index) => {
        const lines = block.split("\n");
        if (!/^\d+$/.test(lines[0] ?? "")) throw hintedError(400, "E_SRT_INVALID", `Cue ${index + 1}: índice SRT inválido.`, "Informe um índice numérico antes do tempo.");
        const match = /^(\d{2,}:\d{2}:\d{2},\d{3})[ \t]+-->[ \t]+(\d{2,}:\d{2}:\d{2},\d{3})$/.exec(lines[1] ?? "");
        if (!match) throw hintedError(400, "E_SRT_INVALID", `Cue ${index + 1}: linha de tempo SRT inválida.`, "Use tempos não negativos no formato HH:MM:SS,mmm --> HH:MM:SS,mmm.");
        const start = time(match[1]!, index); const end = time(match[2]!, index); const caption = lines.slice(2).join("\n");
        if (end <= start || !caption.trim()) throw hintedError(400, "E_SRT_INVALID", `Cue ${index + 1}: texto vazio ou intervalo inválido (${match[1]} --> ${match[2]}).`, "Preencha o texto e coloque o fim depois do início.");
        return { start, end, text: caption };
      });
      for (let i = 1; i < segments.length; i++) {
        if (segments[i]!.start < segments[i - 1]!.end) throw hintedError(400, "E_SRT_INVALID", `Cue ${i + 1} está fora de ordem ou sobreposto ao cue ${i}.`, "Ordene os cues e ajuste seus intervalos para não se sobreporem.");
      }
      await insertCaptions(segments, name, res, undefined, undefined, true);
      return;
    }
    if (isSubCompositionFile(name)) {
      const htmlStart = Number(url.searchParams.get("start") ?? "0");
      if (!Number.isFinite(htmlStart) || htmlStart < 0) throw new ReplyError(400, "E_BODY_INVALID", '"start" precisa ser número >= 0');
      await importSubComposition(name, htmlStart, req, res);
      return;
    }
    const kind = mediaKind(name);
    if (kind === undefined) {
      const message = `tipo de arquivo não suportado: ${name || "(sem nome)"}`;
      throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", message, [
        { severity: "error", message, hint: `use ${supportedExtensions().join(", ")}` },
      ]);
    }
    const start = Number(url.searchParams.get("start") ?? "0");
    if (!Number.isFinite(start) || start < 0) throw new ReplyError(400, "E_BODY_INVALID", '"start" precisa ser número >= 0');

    const volumeParam = url.searchParams.get("volume");
    const volume = volumeParam === null ? null : Number(volumeParam);
    if (volumeParam !== null && (kind !== "audio" || volumeParam.trim() === "" || !Number.isFinite(volume) || volume! < 0 || volume! > 1))
      throw new ReplyError(400, "E_BODY_INVALID", '"volume" precisa ser número entre 0 e 1 para áudio');
    const source = await readLocked(entryPath, "utf8");
    const root = findRootClose(source);
    if (root === null) throw new ReplyError(400, "E_ROOT_NOT_FOUND", "elemento com data-composition-id não encontrado");

    let stored: Awaited<ReturnType<typeof storeMedia>>;
    try {
      await safeProjectFile(join(entryDir, "assets"));
      stored = await storeMedia(req, entryDir, name);
    } catch (error) {
      if (error instanceof MediaUploadError) throw new ReplyError(error.status, error.code, error.message);
      throw error;
    }
    const discard = async (): Promise<void> => {
      if (stored.created) await unlink(stored.file);
    };

    let duration = IMAGE_SECONDS;
    let orientation: VideoOrientation | undefined;
    {
      try {
        const measured = kind === "img" ? await measureImageRequest(stored.file, res) : await measureMedia(await ffprobePath(), stored.file, kind);
        // Precisão do probe, sem arredondar: arredondar para cima encurtaria/estenderia a fonte (§9d).
        duration = measured.duration;
        orientation = measured.orientation;
      } catch (error) {
        await discard();
        if (error instanceof MediaRotationError) {
          throw new ReplyError(400, "E_MEDIA_ROTATION", error.message, [
            { severity: "error", message: error.message, hint: error.hint },
          ]);
        }
        const message = `não foi possível medir ${name}: ${(error as Error).message}`;
        throw new ReplyError(400, "E_MEDIA_PROBE", message, [
          { severity: "error", message, hint: "confira se o arquivo abre num player; rode `frankframes doctor` se o ffprobe faltar" },
        ]);
      }
    }

    if (libraryOnly) {
      sendJson(res, 200, { ok: true, src: stored.src, kind, duration, orientation, reused: !stored.created });
      return;
    }
    const id = nextClipId(source);
    const markup = `\n  ${mediaMarkup(kind, id, stored.src, start, duration).replace("<audio ", volume === null ? "<audio " : `<audio data-volume="${volume}" `)}\n`;
    const next = source.slice(0, root.index) + markup + source.slice(root.index);
    try {
      validated(next, "a mídia nova deixaria o contrato inválido");
    } catch (error) {
      await discard();
      throw error;
    }
    await commit(`importar ${stored.src}`, source, next);
    sendJson(res, 200, { ok: true, id, src: stored.src, kind, duration, orientation, reused: !stored.created, history: history.state() });
  };

  // Fontes declaradas na composição principal; caminhos externos e ocultos não são expostos.
  const library = async () => {
    const source = await readLocked(entryPath, "utf8");
    const clips = flattenClips(loadComposition(source).clips);
    const sources = [...new Set(clips.map(({ clip }) => clip.mediaSrc).filter((src): src is string => typeof src === "string"))];
    const root = await realpath(entryDir);
    // Não seguir symlinks na descoberta evita ciclos e travessia para fora de assets.
    const scan = async (folder: string, prefix: string): Promise<void> => {
      let entries;
      try { entries = await readdir(folder, { withFileTypes: true }); }
      catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
        throw error;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const src = `${prefix}/${entry.name}`;
        if (entry.isDirectory()) await scan(join(folder, entry.name), src);
        else if (entry.isFile() && mediaKind(src) && !sources.includes(src)) sources.push(src);
      }
    };
    const assets = join(entryDir, "assets");
    try { if ((await lstat(assets)).isDirectory()) await scan(assets, "assets"); }
    catch (error) { if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
    return Promise.all(sources.map(async (src) => {
      const kind = mediaKind(src);
      const path = subCompositionPath(src);
      let available = false;
      if (path && kind) {
        try {
          const actual = await realpath(path);
          available = inside(root, relative(root, actual)) !== undefined && (await stat(actual)).isFile();
        } catch (error) {
          if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        }
      }
      const proxy = available && kind === "video" && path ? await proxies.get(path) : undefined;
      return { src, kind: kind ?? null, available, ...(proxy && { proxy: { key: proxy.key, route: proxy.route } }) };
    }));
  };

  const updateLibraryProxy = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const controller = new AbortController();
    const disconnected = () => { if (!res.writableFinished) controller.abort(); };
    res.on("close", disconnected);
    if (res.destroyed) disconnected();
    try {
      const { src, enabled } = objectBody(await bodyJson(req));
      if (typeof src !== "string" || typeof enabled !== "boolean") throw new ReplyError(400, "E_BODY_INVALID", "Selecione um vídeo da Biblioteca.");
      const item = (await library()).find(entry => entry.src === src && entry.kind === "video" && entry.available);
      if (!item) throw new ReplyError(404, "E_MEDIA_MISSING", "Vídeo indisponível na Biblioteca.");
      const file = subCompositionPath(src)!;
      await safeProjectFile(file);
      if (!enabled) {
        proxies.disable(file);
        scheduleChange();
        sendJson(res, 200, { active: false });
        return;
      }
      const result = await proxies.enable(file, verifySource => {
        options.onProxyQueued?.();
        return runStudioProxy(controller.signal, async signal => {
          signal.throwIfAborted();
          await verifySource();
          signal.throwIfAborted();
          if (options.proxyGenerate) return options.proxyGenerate(file, signal);
          const pair = await ffmpegPair();
          return generateProxy({ ...pair, source: file, cacheDir: options.proxyCacheDir ?? assetPath("cache", "proxies"), signal });
        });
      }, controller.signal);
      scheduleChange();
      sendJson(res, 200, { active: true, proxy: { key: result.key, route: result.route }, cached: result.cached });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ProxyError) {
        const status = ["E_STUDIO_PROXY_BUSY", "E_STUDIO_PROXY_PREEMPTED", "E_PROXY_CHANGED"].includes(error.code) ? 409 : 422;
        // Mensagens de FFmpeg e de cache podem trazer caminhos locais; envie o motivo e a ação.
        const message = error.cause === undefined ? error.message : "Não foi possível gerar o proxy para este vídeo.";
        const hint = error.code === "E_PROXY_CACHE" ? "Confira o cache de proxies do FrankFrames." : error.hint;
        throw hintedError(status, error.code, message, hint);
      }
      throw error;
    } finally { res.off("close", disconnected); }
  };

  const sendThumbnail = async (url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const src = url.searchParams.get("src") ?? "";
    const time = url.searchParams.get("t") ?? "0";
    if (!/^\d{1,6}(?:\.\d{1,3})?$/.test(time)) throw new ReplyError(400, "E_THUMBNAIL_TIME", "O instante da miniatura deve ser expresso em segundos.");
    const file = subCompositionPath(src);
    if (!file || mediaKind(src) !== "video") throw new ReplyError(404, "E_MEDIA_MISSING", "Vídeo indisponível para miniatura.");
    if (!inside(join(entryDir, "assets"), relative(join(entryDir, "assets"), file))) {
      const declared = flattenClips(loadComposition(await readLocked(entryPath, "utf8")).clips);
      if (!declared.some(({ clip }) => clip.tag === "video" && clip.mediaSrc === src)) {
        throw new ReplyError(404, "E_MEDIA_MISSING", "Vídeo indisponível para miniatura.");
      }
    }
    await safeProjectFile(file);
    const before = await studioVideoStamp(file);
    if (!before) throw new ReplyError(404, "E_MEDIA_MISSING", "Vídeo indisponível para miniatura.");
    const proxy = await proxies.get(file);
    const input = proxy?.file ?? file;
    const proxyStamp = proxy && await studioVideoStamp(input);
    if (proxy && !proxyStamp) throw new ReplyError(409, "E_THUMBNAIL_CHANGED", "O proxy mudou. Atualize a miniatura.");
    const cancel = new AbortController();
    const close = () => { if (!res.writableFinished) cancel.abort(); };
    res.on("close", close);
    if (res.destroyed) close();
    const signal = AbortSignal.any([previewLifetime.signal, cancel.signal]);
    try {
      const pair = await ffmpegPair();
      const thumbnail = await makeThumbnail({ ...pair, input, inputIdentity: JSON.stringify([before, proxyStamp]),
        second: Number(time), signal, root: options.thumbnailCacheDir ?? assetPath("cache", "thumbnails"),
        scheduleExtraction: runStudioPreviewExtraction });
      if (before !== await studioVideoStamp(file) || proxy && proxyStamp !== await studioVideoStamp(input)) {
        throw new ReplyError(409, "E_THUMBNAIL_CHANGED", "A mídia mudou. Atualize a miniatura.");
      }
      signal.throwIfAborted();
      const etag = '"' + thumbnail.key + '"';
      const headers = { "Cache-Control": "private, no-cache", ETag: etag, "X-FrankFrames-Video-Route": thumbnail.route };
      if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers); res.end(); return; }
      res.writeHead(200, { ...headers, "Content-Type": "image/jpeg", "Content-Length": thumbnail.jpeg.length });
      res.end(thumbnail.jpeg);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ReplyError) throw error;
      const code = errorCode(error);
      if (code.startsWith("E_THUMBNAIL_GPU_") && error instanceof Error) throw new ReplyError(422, code, error.message);
      throw new ReplyError(422, "E_THUMBNAIL_FAILED", "O Studio não conseguiu gerar a miniatura para este vídeo.");
    } finally { res.off("close", close); }
  };

  const relinkLibrary = async (req: IncomingMessage, res: ServerResponse) => {
    const { clipId, src, revision: expected } = objectBody(await bodyJson(req));
    if (typeof clipId !== "string" || !clipId || typeof src !== "string" || !src || typeof expected !== "string")
      throw new ReplyError(400, "E_BODY_INVALID", "informe clipId, src e revision");
    const source = await readLocked(entryPath, "utf8");
    if (expected !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
    const composition = loadComposition(source);
    const clip = composition.clips.find((item) => item.id === clipId);
    if (!clip || !explicitClipIds(source).has(clipId) || !["img", "audio", "video"].includes(clip.tag) || clip.isSubComposition || !clip.mediaSrc || !subCompositionPath(clip.mediaSrc))
      throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "clip de mídia da composição raiz não suportado");
    await safeProjectFile(subCompositionPath(clip.mediaSrc)!);
    const item = (await library()).find((entry) => entry.src === src);
    if (!item || !item.kind || item.kind !== clip.tag || !subCompositionPath(src))
      throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "fonte não listada ou de tipo diferente");
    if (!item.available) throw new ReplyError(404, "E_MEDIA_MISSING", `arquivo de mídia não encontrado: ${src}`);
    const file = subCompositionPath(src)!;
    await safeProjectFile(file);
    const realFile = await realpath(file);
    const mediaHash = await hashMedia(realFile);
    if (item.kind === "img") {
      try { await measureImageRequest(realFile, res); }
      catch (error) { throw new ReplyError(400, "E_MEDIA_PROBE", `não foi possível ler ${src}: ${(error as Error).message}`); }
    } else {
      const duration = clipDuration(clip);
      if (duration === null || !Number.isFinite(duration))
        throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "duração do clip não resolvida; defina data-duration");
      let measured: number, embeddedAudioDuration: number | undefined;
      try {
        if (options.measureLibraryMedia) measured = await options.measureLibraryMedia(realFile, item.kind);
        else {
          const info = await measureMedia(await ffprobePath(), realFile, item.kind);
          measured = info.duration;
          embeddedAudioDuration = info.audioDuration;
        }
        if (!Number.isFinite(measured) || measured <= 0) throw new Error("duração medida inválida");
      } catch (error) { throw new ReplyError(400, "E_MEDIA_PROBE", `não foi possível medir ${src}: ${(error as Error).message}`); }
      if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "o arquivo mudou durante a edição; atualize e tente novamente");
      await safeProjectFile(file);
      if (await realpath(file) !== realFile)
        throw new ReplyError(409, "E_EDIT_CONFLICT", "a mídia mudou durante a medição; tente novamente");
      let required = clip.offset + (clip.freezeFrame ? composition.fps.den / composition.fps.num : clipSourceTimeAt(duration, clip.playbackRate, clip.speedCurve));
      let audioRequired = required;
      // O compositor reconstrói a janela original de interpolação/estabilização,
      // não apenas os quadros que permaneceram visíveis após o aparo.
      const originalWindow = clip.fadeDuration !== undefined && (clip.frameInterpolation !== undefined ||
        (clip.videoStabilize !== undefined && !clip.reversePlayback && !clip.speedCurve));
      if (originalWindow) {
        const elapsed = clip.fadeElapsed ?? 0;
        const extent = clip.reversePlayback ? duration + elapsed : clip.fadeDuration! - elapsed;
        required = Math.max(required, clip.offset + extent * clip.playbackRate);
      }
      if (clip.hasAudio && clip.fadeDuration !== undefined && !clip.speedCurve) {
        const elapsed = clip.fadeElapsed ?? 0;
        const before = clip.reversePlayback ? Math.max(0, clip.fadeDuration - duration - elapsed) : elapsed;
        const start = clip.offset - before * clip.playbackRate;
        const padding = clip.reversePlayback || clip.fadeSourcePadding ? Math.max(0, -start) : 0;
        audioRequired = Math.max(audioRequired, Math.max(0, start) + clip.fadeDuration * clip.playbackRate - padding);
      }
      if (clip.hasAudio && clip.speedCurve) {
        const curve = clip.speedCurve, curveEnd = curve.points.at(-1)!.time;
        const fadeStart = curve.elapsed - (clip.fadeElapsed ?? 0);
        const start = Math.min(0, fadeStart);
        const end = Math.max(curveEnd, fadeStart + (clip.fadeDuration ?? duration), curve.elapsed + duration);
        const sourceAt = (time: number) => sourceTimeAt(time, 1, curve.points);
        const origin = clip.offset - (clip.reversePlayback ? sourceAt(curveEnd) - sourceAt(curve.elapsed + duration) : sourceAt(curve.elapsed));
        audioRequired = Math.max(audioRequired, clip.reversePlayback ? origin + sourceAt(curveEnd) - sourceAt(start) : origin + sourceAt(end));
      }
      required = Math.max(required, audioRequired);
      // O ffprobe serializa duração em microssegundos e a soma dos tempos é binária.
      const tolerance = 0.5e-6 + Number.EPSILON * Math.max(measured, required);
      if (!Number.isFinite(required) || required - measured > tolerance)
        throw new ReplyError(400, "E_MEDIA_TOO_SHORT", `mídia ${src} tem ${measured} s; o clip precisa de ${required} s (offset ${clip.offset} s, duração ${duration} s, velocidade ${clip.playbackRate})`);
      if (item.kind === "video" && clip.hasAudio && embeddedAudioDuration !== undefined &&
          audioRequired - embeddedAudioDuration > 0.5e-6 + Number.EPSILON * Math.max(audioRequired, embeddedAudioDuration))
        throw new ReplyError(400, "E_MEDIA_TOO_SHORT", `áudio de ${src} tem ${embeddedAudioDuration} s; o clip precisa de ${audioRequired} s`);
    }
    let next: string;
    try { next = applyPatches(source, [{ clipId, attributes: { src } }]); }
    catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    await validatedTree(next, "o relink deixaria o contrato inválido");
    await safeProjectFile(file);
    if (await realpath(file) !== realFile || await hashMedia(realFile) !== mediaHash) throw new ReplyError(409, "E_EDIT_CONFLICT", "a mídia mudou durante a edição; tente novamente");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "o arquivo mudou durante a edição; atualize e tente novamente");
    if (next !== source) await commit(`relink ${clipId}`, source, next);
    sendJson(res, 200, { ok: true, revision: sourceRevision(next), history: history.state() });
  };

  const insertLibrary = async (req: IncomingMessage, res: ServerResponse) => {
    const body = objectBody(await bodyJson(req));
    const src = body.src;
    const start = body.start;
    if (typeof src !== "string" || typeof start !== "number" || !Number.isFinite(start) || start < 0)
      throw new ReplyError(400, "E_BODY_INVALID", "fonte e início inválidos");
    const source = await readLocked(entryPath, "utf8");
    const item = (await library()).find((entry) => entry.src === src);
    if (!item || !item.kind) throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "fonte não suportada ou não listada");
    if (!item.available) throw new ReplyError(404, "E_MEDIA_MISSING", `arquivo de mídia não encontrado: ${src}`);
    const file = subCompositionPath(src)!;
    await safeProjectFile(file);
    const realFile = await realpath(file);
    const mediaHash = await hashMedia(realFile);
    let duration = IMAGE_SECONDS;
    if (item.kind === "img") {
      try { await measureImageRequest(realFile, res); }
      catch (error) { throw new ReplyError(400, "E_MEDIA_PROBE", `não foi possível ler ${src}: ${(error as Error).message}`); }
    } else {
      try { duration = options.measureLibraryMedia ? await options.measureLibraryMedia(realFile, item.kind) : (await measureMedia(await ffprobePath(), realFile, item.kind)).duration; }
      catch (error) { throw new ReplyError(400, "E_MEDIA_PROBE", `não foi possível medir ${src}: ${(error as Error).message}`); }
    }
    let offset = 0;
    if (body.in !== undefined || body.out !== undefined) {
      if (item.kind === "img" || typeof body.in !== "number" || typeof body.out !== "number" ||
          !Number.isFinite(body.in) || !Number.isFinite(body.out) || body.in < 0 || body.out <= body.in || body.out > duration)
        throw new ReplyError(400, "E_BODY_INVALID", "intervalo de fonte inválido");
      offset = body.in;
      duration = body.out - body.in;
    }
    if (!Number.isFinite(duration) || duration <= 0) throw new ReplyError(400, "E_MEDIA_PROBE", "duração da mídia inválida");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "o arquivo mudou durante a edição; atualize e tente novamente");
    const root = findRootClose(source);
    if (!root) throw new ReplyError(400, "E_ROOT_NOT_FOUND", "composição não encontrada");
    const id = nextClipId(source);
    const next = source.slice(0, root.index) + `\n  ${mediaMarkup(item.kind, id, src, start, duration, offset)}\n` + source.slice(root.index);
    validated(next, "a mídia deixaria o contrato inválido");
    try {
      await safeProjectFile(file);
      if (await realpath(file) !== realFile || await hashMedia(realFile) !== mediaHash) throw new Error("mídia alterada");
    } catch {
      throw new ReplyError(409, "E_EDIT_CONFLICT", "a mídia mudou durante a edição; tente novamente");
    }
    await commit(`inserir ${src}`, source, next);
    sendJson(res, 200, { ok: true, id, duration, history: history.state() });
  };

  const extractAudio = async (clipId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const source = await readLocked(entryPath, "utf8");
    if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "a composição mudou; recarregue");
    refuseLinkedTiming(source, [clipId]);
    const id = nextClipId(source);
    let next: string;
    try { next = extractClipAudio(source, { clipId, newId: id }); }
    catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    const clip = loadComposition(source).clips.find((item) => item.id === clipId);
    const src = clip?.mediaSrc;
    if (!src || isAbsolute(src) || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.split(/[\\/]/).some((part) => part.startsWith("."))) throw new ReplyError(400, "E_EXTRACT_AUDIO_SOURCE", "Selecione um vídeo local dentro do projeto.");
    const file = inside(entryDir, src);
    let realFile: string;
    try {
      if (!file) throw new Error("fora do projeto");
      const root = await realpath(entryDir);
      realFile = await realpath(file);
      if (!inside(root, relative(root, realFile)) || !(await stat(realFile)).isFile()) throw new Error("fora do projeto");
    } catch {
      throw new ReplyError(400, "E_EXTRACT_AUDIO_SOURCE", "Arquivo de mídia inacessível ou fora do projeto.");
    }
    const mediaHash = await hashMedia(realFile);
    let streams: unknown;
    try {
      const { stdout } = await promisify(execFile)(await ffprobePath(), ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "json", "--", realFile]);
      streams = (JSON.parse(stdout) as { streams?: unknown }).streams;
      if (!Array.isArray(streams)) throw new Error("resposta inválida");
    } catch {
      throw new ReplyError(400, "E_EXTRACT_AUDIO_PROBE", "Não foi possível verificar o áudio da mídia com ffprobe.");
    }
    if (streams.length === 0) throw new ReplyError(400, "E_EXTRACT_AUDIO_NO_STREAM", "O vídeo não contém faixa de áudio.");
    if (await realpath(file!) !== realFile || await hashMedia(realFile) !== mediaHash) throw new ReplyError(409, "E_EDIT_CONFLICT", "A mídia mudou durante a edição; recarregue.");
    const composition = validated(next, "a separação deixaria o contrato inválido");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "o arquivo mudou durante a edição; recarregue");
    await commit(`separar áudio ${clipId}`, source, next);
    sendJson(res, 200, { ok: true, id, revision: sourceRevision(next), duration: durationOf(composition), history: history.state() });
  };

  const multicam = async (req: IncomingMessage, res: ServerResponse, apply: boolean, signal: AbortSignal): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const { clipId, alternate, revision, mediaRevision } = body;
    if (typeof clipId !== "string" || typeof alternate !== "string" || typeof revision !== "string") {
      throw new ReplyError(400, "E_BODY_INVALID", "Selecione um vídeo principal e outra câmera.");
    }
    const source = await readLocked(entryPath, "utf8");
    if (revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou. Abra a multicâmera novamente.");
    refuseLinkedTiming(source, [clipId]);
    const composition = loadComposition(source);
    const clip = composition.clips.find(item => item.id === clipId);
    if (!clip || clip.tag !== "video" || !clip.hasAudio || !clip.mediaSrc ||
      clip.start === undefined || clip.end === undefined || !explicitClipIds(source).has(clipId)) {
      throw new ReplyError(400, "E_EXTRACT_AUDIO_UNSUPPORTED", "Selecione um vídeo editável da composição principal com áudio habilitado.");
    }
    const primaryPath = subCompositionPath(clip.mediaSrc);
    const alternatePath = subCompositionPath(alternate);
    if (!primaryPath || !alternatePath || mediaKind(alternate) !== "video") {
      throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "As duas câmeras precisam ser arquivos de vídeo locais do projeto.");
    }
    const snapshot = async (path: string) => {
      await safeProjectFile(path);
      const file = await realpath(path).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ReplyError(404, "E_MEDIA_MISSING", "Um dos arquivos de câmera está ausente.");
        throw error;
      });
      const info = await stat(file);
      if (!info.isFile()) throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "As fontes das câmeras precisam ser arquivos.");
      return { file, size: info.size, mtime: info.mtimeMs, ctime: info.ctimeMs };
    };
    const files = () => Promise.all([snapshot(primaryPath), snapshot(alternatePath)]);
    const initial = await files();
    const [primary, secondary] = initial;
    if (primary.file === secondary.file) throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "Escolha dois arquivos de câmera distintos.");
    const fingerprint = (value: typeof initial) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const cameraRevision = fingerprint(initial);
    const verify = async () => {
      signal.throwIfAborted();
      if (await readLocked(entryPath, "utf8") !== source || fingerprint(await files()) !== cameraRevision) {
        throw new ReplyError(409, "E_EDIT_CONFLICT", "A composição ou os arquivos mudaram. Abra a multicâmera novamente.");
      }
      signal.throwIfAborted();
    };
    if (!apply) {
      const { ffmpeg } = await ffmpegPair();
      const result = await syncMulticamAudio(ffmpeg, primary.file, secondary.file, clip.offset, clipSourceTimeAt(clip.end - clip.start, clip.playbackRate, clip.speedCurve), signal)
        .catch(error => {
          if (error instanceof WaveformError) throw new ReplyError(422, error.code, error.message);
          throw error;
        });
      await verify();
      sendJson(res, 200, { alignment: result, mediaRevision: cameraRevision });
      return;
    }
    if (mediaRevision !== undefined && mediaRevision !== cameraRevision) throw new ReplyError(409, "E_EDIT_CONFLICT", "A mídia mudou desde a sincronização. Analise novamente.");
    const { frames, startWithAlternate } = body;
    const shift = numeric(body, "shift");
    if (!Array.isArray(frames) || frames.length > 500 || !frames.every(frame => Number.isSafeInteger(frame) && frame >= 0) || typeof startWithAlternate !== "boolean") {
      throw new ReplyError(400, "E_BODY_INVALID", "Informe os quadros das trocas e a câmera inicial.");
    }
    const ffprobe = await ffprobePath();
    const [{ duration }, { stdout }] = await Promise.all([
      measureMedia(ffprobe, secondary.file, "video", signal),
      promisify(execFile)(ffprobe, ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", "--", primary.file], { signal }),
    ]).catch(error => { throw new ReplyError(422, "E_MEDIA_PROBE", "Falha ao ler as câmeras: " + (error as Error).message); });
    if (!stdout.trim()) throw new ReplyError(422, "E_EXTRACT_AUDIO_NO_STREAM", "A câmera principal precisa ter áudio para preservar a fala.");
    const audioId = nextClipId(source);
    let reserved = source + ' data-clip-id="' + audioId + '"';
    const cuts = frames.map(frame => {
      const id = nextClipId(reserved);
      reserved += ' data-clip-id="' + id + '"';
      return { time: frame * composition.fps.den / composition.fps.num, id };
    });
    let next: string;
    try { next = editMulticam(source, { clipId, audioId, alternate: { src: alternate, duration, shift }, startWithAlternate, cuts }); }
    catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    await validatedTree(next, "a montagem multicâmera deixaria o contrato inválido");
    await verify();
    await commit("montar multicâmera", source, next);
    sendJson(res, 200, { ok: true, audioId, revision: sourceRevision(next), history: history.state() });
  };

  const split = async (clipId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const at = numeric(body, "at");
    const source = await readLocked(entryPath, "utf8");
    const group = clipLinkGroups(source).get(clipId);
    if ((group || body.revision !== undefined) && (typeof body.revision !== "string" || body.revision !== sourceRevision(source))) throw new ReplyError(409, "E_SOURCE_STALE", "a composição mudou; recarregue");
    let newId = nextClipId(source);
    let next: string;
    try {
      if (group) {
        const members = linkedClipMembers(source, group);
        let reserved = source;
        const newIds: Record<string, string> = {};
        for (const id of members) { const fresh = nextClipId(reserved); newIds[id] = fresh; reserved += ` data-clip-id="${fresh}"`; }
        newId = newIds[clipId]!;
        let newGroupId = `group-${crypto.randomUUID()}`;
        while (linkedClipMembers(source, newGroupId).length) newGroupId = `group-${crypto.randomUUID()}`;
        next = splitLinkedClips(source, { groupId: group, at, newGroupId, newIds });
      } else next = splitClip(source, { clipId, at, newId });
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    if (!group) preserveLinkedTiming(source, next);
    const composition = validated(next, "o corte deixaria o contrato inválido");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "a composição mudou; recarregue");
    await commit(`dividir ${clipId}`, source, next, entryPath, !!group);
    sendJson(res, 200, { ok: true, id: newId, duration: durationOf(composition), history: history.state() });
  };

  // A área de transferência pertence à sessão do servidor e conserva a versão capturada.
  const clipSnapshots = new Map<string, { source: string; id: string; members: string[]; luts?: Map<string, string>; block?: { content: string; src: string } }>();
  const maxClipSnapshots = 4;
  const maxSnapshotSourceLength = 1_000_000;
  const snapshotCopy = async (id: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    await bodyJson(req);
    const source = await readLocked(entryPath, "utf8");
    try {
      const composition = validated(source, "composição inválida");
      if (source.length > maxSnapshotSourceLength) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "composição muito grande para snapshot em memória");
      const host = topLevelClip(composition, id, "E_COPY_UNSUPPORTED");
      const group = clipLinkGroups(source).get(id);
      if (host.isSubComposition && host.src && !group) {
        const node = locateClip(source, id).node as { attrs?: Array<{ name: string; value: string }> };
        const isolated = node.attrs?.some(a => a.name === "data-ff-isolate-css" && a.value === "true") === true;
        const blockFile = subCompositionPath(host.src);
        if (!blockFile || host.src.includes("\\") || host.src.startsWith("./") || /<(?:style|script|link)\b/i.test(source)) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "bloco com dependências externas na composição principal");
        await safeProjectFile(blockFile);
        const original = await readIfPresent(blockFile);
        if (original === undefined) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "arquivo do bloco não encontrado");
        if (/<(?:script|base)\b|data-composition-src\s*=/i.test(original) || (/<(?:style|link)\b/i.test(original) && !isolated)) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "bloco exige estilos isolados e não pode conter scripts ou subcomposições aninhadas");
        let content = original;
        let sources = new Map<string, string>();
        if (isolated) {
          try {
            const prepared = await inlineCopyStyles(entryDir, blockFile, original, async file => { await safeProjectFile(file); return readLocked(file, "utf8"); });
            content = prepared.html; sources = prepared.sources;
          } catch (error) { throw new ReplyError(400, "E_COPY_UNSUPPORTED", `não foi possível capturar os estilos: ${(error as Error).message}`); }
        }
        if (source.length + content.length > maxSnapshotSourceLength) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "bloco muito grande para snapshot em memória");
        await validatedTree(source, "bloco copiado inválido", new Map([[blockFile, content]]));
        if (await readLocked(entryPath, "utf8") !== source || await readLocked(blockFile, "utf8") !== original) throw new ReplyError(409, "E_EDIT_CONFLICT", "a composição ou o bloco mudou durante a cópia");
        for (const [file, previous] of sources) if (await readLocked(file, "utf8") !== previous) throw new ReplyError(409, "E_EDIT_CONFLICT", "uma folha de estilo mudou durante a cópia");
        const token = crypto.randomUUID();
        if (clipSnapshots.size >= maxClipSnapshots) clipSnapshots.delete(clipSnapshots.keys().next().value!);
        clipSnapshots.set(token, { source, id, members: [id], block: { content, src: host.src } });
        sendJson(res, 200, { ok: true, id, token, mode: "snapshot", count: 1, sharedMedia: true });
        return;
      }
      const members = group ? linkedClipMembers(source, group) : [id];
      if (group && members.length < 2) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "grupo incompleto");
      let sharedMedia = false;
      const luts = new Map<string, string>();
      for (const member of members) {
        const memberClip = topLevelClip(composition, member, "E_COPY_UNSUPPORTED");
        const lutSrc = memberClip.videoGrade?.lut?.src;
        if (lutSrc && !luts.has(lutSrc)) {
          try {
            const file = join(entryDir, lutSrc);
            await safeProjectFile(file);
            const info = await lstat(file);
            if (!info.isFile() || info.size > MAX_CUBE_BYTES) throw new Error("LUT ausente ou grande demais");
            const content = readTransactionFile(entryDir, lutSrc);
            if (content === null || Buffer.byteLength(content, "utf8") !== info.size) throw new Error("LUT alterada ou inválida");
            parseCubeLut(content);
            luts.set(lutSrc, content);
          } catch { throw new ReplyError(400, "E_COPY_UNSUPPORTED", "não foi possível capturar a LUT"); }
        }
        const location = locateClip(source, member);
        const node = location.node as any;
        const allowed = new Set(["data-clip-id", "data-start", "data-duration", "data-track", "style", "data-enter", "data-exit", "data-emphasis", "data-keyframes", "data-animation-elapsed", "data-animation-duration"]);
        if (group) for (const name of ["data-ff-link-group", "data-transition", "data-transition-duration", "data-transition-elapsed", "data-transition-partner-trim-offset"]) allowed.add(name);
        const media = node.nodeName === "audio" || node.nodeName === "video";
        const image = node.nodeName === "img";
        const asset = media || image;
        sharedMedia ||= asset;
        if (media) for (const name of ["src", "data-offset", "data-playback-rate", "data-speed-curve", "data-preserve-pitch", "data-playback-reverse", "data-volume", "data-audio-eq", "data-keyframes", "data-volume-keyframes", "data-volume-elapsed", "data-volume-window-start", "data-volume-window-duration", "data-volume-extension-keyframes", "data-has-audio", "data-audio-role", "data-fade-in", "data-fade-out", "data-fade-elapsed", "data-fade-duration", "muted", "playsinline", "preload"]) allowed.add(name);
        if (node.nodeName === "video") for (const name of ["data-video-phase-elapsed", "data-video-phase-duration", "data-video-denoise", "data-video-stabilize", "data-video-matte", "data-frame-interpolation", "data-video-grade", "data-freeze-frame", "data-video-overlay"]) allowed.add(name);
        if (image) for (const name of ["src", "alt", "data-keyframes"]) allowed.add(name);
        const src = asset ? node.attrs.find((a: any) => a.name === "src")?.value : undefined;
        if ((!asset && node.nodeName !== "div") || node.childNodes?.some((child: any) => child.nodeName !== "#text" || (asset && (child.value ?? "").trim())) ||
            node.attrs.some((a: any) => !allowed.has(a.name)) ||
            (asset && (typeof src !== "string" || !src || /^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(src) || /[?#%\\]/.test(src) || src.split("/").some((part: string) => part === ".."))) ||
            (!group && asset && !node.attrs.some((a: any) => a.name === "data-start" && /^(?:\d+)(?:\.\d+)?$/.test(a.value))) ||
            !node.attrs.some((a: any) => a.name === "data-duration" && /^(?:\d+)(?:\.\d+)?$/.test(a.value)) ||
            node.attrs.some((a: any) => a.name === "style" && /url\s*\(|var\s*\(|animation|@|\\/i.test(a.value)) ||
            /<(?:style|script|link)\b/i.test(source)) {
          throw new ReplyError(400, "E_COPY_UNSUPPORTED", "cópia aceita texto simples ou mídia local simples, sem dependências externas");
        }
      }
      if (source.length + [...luts.values()].reduce((sum, content) => sum + Buffer.byteLength(content, "utf8"), 0) > MAX_CUBE_BYTES) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "LUTs grandes demais para snapshot");
      if (luts.size) {
        if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "a composição mudou durante a cópia");
        for (const [path, content] of luts) if (readTransactionFile(entryDir, path) !== content) throw new ReplyError(409, "E_EDIT_CONFLICT", "a LUT mudou durante a cópia");
      }
      if (group) {
        let reserved = source;
        const newIds = new Map<string, string>();
        for (const member of members) {
          const newId = nextClipId(reserved);
          reserved += ` data-clip-id="${newId}"`;
          newIds.set(member, newId);
        }
        const starts = members.map(member => composition.clips.find(clip => clip.id === member)?.start);
        if (starts.some(start => start === undefined)) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "início de grupo não resolvido");
        duplicateLinkedClips(source, { groupId: group, newGroupId: `group-${crypto.randomUUID()}`, newIds, at: Math.min(...starts as number[]) });
      }
      const token = crypto.randomUUID();
      if (clipSnapshots.size >= maxClipSnapshots) clipSnapshots.delete(clipSnapshots.keys().next().value!);
      clipSnapshots.set(token, { source, id, members, ...(luts.size ? { luts } : {}) });
      sendJson(res, 200, { ok: true, id, token, mode: "snapshot", count: members.length, sharedMedia });
    } catch (error) {
      if ((error instanceof ReplyError && ["E_COPY_UNSUPPORTED", "E_LINKED_TIMING_UNSUPPORTED"].includes(error.code)) || error instanceof EditError) {
        sendJson(res, 200, { ok: true, id, mode: "reference" });
        return;
      }
      throw error;
    }
  };
  const snapshotPaste = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const at = numeric(body, "at");
    const clipSnapshot = typeof body.token === "string" ? clipSnapshots.get(body.token) : undefined;
    if (!clipSnapshot) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "cópia expirada ou indisponível; copie o clipe novamente");
    const source = await readLocked(entryPath, "utf8");
    if (/<(?:style|script|link)\b/i.test(source)) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "a composição agora contém dependências não suportadas");
    const root = findRootClose(source);
    if (!root) throw new ReplyError(400, "E_ROOT_NOT_FOUND", "raiz não encontrada");
    if (clipSnapshot.block) {
      const id = nextClipId(source + "\n" + clipSnapshot.source);
      const src = clipSnapshot.block.src;
      const slash = src.lastIndexOf("/");
      const copySrc = `${slash < 0 ? "" : src.slice(0, slash + 1)}ff-copy-${crypto.randomUUID()}.html`;
      const copyFile = join(entryDir, copySrc);
      await safeProjectFile(copyFile);
      let planned: ReturnType<typeof planIndependentBlockCopy>;
      try { planned = planIndependentBlockCopy({ entryPath: entryName, entry: clipSnapshot.source, block: clipSnapshot.block.content, copyPath: copySrc, clipId: clipSnapshot.id, newId: id, at }); }
      catch (error) { throw new ReplyError(400, "E_COPY_UNSUPPORTED", (error as Error).message); }
      const frozenEntry = planned.manifest.changes.find(item => item.path === entryName)!.after!;
      const location = locateClip(frozenEntry, id);
      const next = source.slice(0, root.index) + "\n  " + frozenEntry.slice(location.start, location.end) + "\n" + source.slice(root.index);
      const composition = await validatedTree(next, "colar deixaria o contrato inválido", new Map([[copyFile, clipSnapshot.block.content]]));
      preserveLinkedTiming(source, next);
      if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "a composição mudou; recarregue");
      await protectTrackEdit(source, next);
      const manifest = parseChangeManifest({ version: 1, changes: [
        { path: copySrc, before: null, after: clipSnapshot.block.content },
        { path: entryName, before: source, after: next },
      ] });
      await fileSerial(entryPath, async () => { history.commit(`colar ${clipSnapshot.id}`, manifest); });
      subCompositionChanged();
      sendJson(res, 200, { ok: true, id, duration: durationOf(composition), warnings: planned.warnings, history: history.state() });
      return;
    }
    const captured = loadComposition(clipSnapshot.source);
    const anchor = captured.clips.find(clip => clip.id === clipSnapshot.id)?.start;
    if (anchor === undefined) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "início do clip copiado indisponível");
    let reserved = source + "\n" + clipSnapshot.source;
    const ids = new Map<string, string>();
    const groupId = clipSnapshot.members.length > 1 ? `group-${crypto.randomUUID()}` : null;
    const snippets: string[] = [];
    for (const member of clipSnapshot.members) {
      const id = nextClipId(reserved);
      reserved += ` data-clip-id="${id}"`;
      ids.set(member, id);
    }
    if (groupId) {
      const originalGroup = clipLinkGroups(clipSnapshot.source).get(clipSnapshot.id)!;
      const roots = clipSnapshot.members.map(member => captured.clips.find(clip => clip.id === member)!);
      if (roots.some(clip => clip.start === undefined || at + clip.start - anchor < 0)) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "a cópia começaria antes da timeline");
      let copy: ReturnType<typeof duplicateLinkedClips>;
      try {
        copy = duplicateLinkedClips(clipSnapshot.source, { groupId: originalGroup, newGroupId: groupId, newIds: ids, at: Math.min(...roots.map(clip => clip.start!)) });
        const copied = loadComposition(copy.source);
        const patches = [...ids.values()].flatMap(id => {
          const clip = copied.clips.find(item => item.id === id)!;
          return clip.startExpr.kind === "reference" ? [] : [{ clipId: id, attributes: { "data-start": String(Number((at + clip.start! - anchor).toFixed(12))) } }];
        });
        copy.source = applyPatches(copy.source, patches);
      } catch (error) { if (error instanceof EditError) throw new ReplyError(400, error.code, error.message); throw error; }
      for (const member of clipSnapshot.members) {
        const location = locateClip(copy.source, ids.get(member)!);
        snippets.push(copy.source.slice(location.start, location.end));
      }
    } else {
      const member = clipSnapshot.id;
      const id = ids.get(member)!;
      const start = captured.clips.find(clip => clip.id === member)?.start;
      if (start === undefined) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "início de membro copiado indisponível");
      let copy: ReturnType<typeof duplicateClip>;
      try {
        copy = duplicateClip(clipSnapshot.source, { clipId: member, at: at + start - anchor, newId: id });
      } catch (error) { if (error instanceof EditError) throw new ReplyError(400, error.code, error.message); throw error; }
      const location = locateClip(copy.source, id);
      snippets.push(copy.source.slice(location.start, location.end));
    }
    const id = ids.get(clipSnapshot.id)!;
    let next = source.slice(0, root.index) + "\n  " + snippets.join("\n  ") + "\n" + source.slice(root.index);
    const lutChanges: Array<{path:string;before:null;after:string}> = [];
    if (clipSnapshot.luts?.size) {
      const paths = new Map<string, string>();
      for (const [path, content] of clipSnapshot.luts) {
        const slash = path.lastIndexOf("/");
        const destination = `${slash < 0 ? "" : path.slice(0, slash + 1)}ff-copy-${crypto.randomUUID()}.cube`;
        await safeProjectFile(join(entryDir, destination));
        paths.set(path, destination); lutChanges.push({path:destination,before:null,after:content});
      }
      const copied = loadComposition(next);
      const patches = [...ids.values()].flatMap(id => {
        const grade = copied.clips.find(clip => clip.id === id)?.videoGrade;
        const destination = grade?.lut && paths.get(grade.lut.src);
        return grade && grade.lut && destination ? [{clipId:id,attributes:{"data-video-grade":JSON.stringify({...grade,lut:{...grade.lut,src:destination}})},singleQuoted:["data-video-grade"]}] : [];
      });
      next = applyPatches(next, patches);
    }
    const composition = validated(next, "colar deixaria o contrato inválido");
    if (groupId) preserveLinkedTiming(source, unlinkClips(next, [...ids.values()]));
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "a composição mudou; recarregue");
    if (lutChanges.length) {
      if (!groupId) preserveLinkedTiming(source, next);
      await protectTrackEdit(source, next);
      const manifest = parseChangeManifest({version:1,changes:[...lutChanges,{path:entryName,before:source,after:next}]});
      await fileSerial(entryPath, async () => { history.commit(`colar ${clipSnapshot.id}`, manifest); });
    } else await commit(`colar ${clipSnapshot.id}`, source, next, entryPath, !!groupId);
    sendJson(res, 200, { ok: true, id, ...(groupId ? { ids: [...ids.values()] } : {}), duration: durationOf(composition), warnings: [], history: history.state() });
  };

  /**
   * `POST /api/clips/<id>/duplicate` com `{}` (cópia no fim do original) ou `/paste` com `{at}`; ver
   * `duplicateClip`. O id novo sai do servidor; nenhum clip existente se move.
   */
  const copy = async (clipId: string, mode: "duplicate" | "paste", req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const source = await readLocked(entryPath, "utf8");
    const groupId = clipLinkGroups(source).get(clipId);
    if (mode === "duplicate" && (groupId || body.revision !== undefined) && body.revision !== sourceRevision(source)) {
      throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
    }
    if (mode === "duplicate" && groupId) {
      const newIds = new Map<string, string>();
      let reserved = source;
      for (const member of linkedClipMembers(source, groupId)) {
        const id = nextClipId(reserved);
        newIds.set(member, id);
        reserved += ` data-clip-id="${id}"`;
      }
      let result: ReturnType<typeof duplicateLinkedClips>;
      try {
        result = duplicateLinkedClips(source, { groupId, newGroupId: `group-${crypto.randomUUID()}`, newIds });
      } catch (error) {
        if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
        throw error;
      }
      const composition = validated(result.source, "duplicar o grupo deixaria o contrato inválido");
      await commit(`duplicar grupo ${groupId}`, source, result.source, entryPath, true);
      sendJson(res, 200, {
        ok: true, id: newIds.get(clipId), ids: [...newIds.values()], duration: durationOf(composition),
        warnings: result.warnings, history: history.state(),
      });
      return;
    }
    let at = 0;
    if (mode === "paste") at = numeric(body, "at");
    else {
      const original = loadComposition(source).clips.find((item) => item.id === clipId);
      if (original !== undefined) {
        if (original.end === undefined) throw new ReplyError(400, "E_COPY_UNSUPPORTED", `clip "${clipId}" não tem fim resolvido; defina data-duration`);
        at = original.end;
      }
    }
    const newId = nextClipId(source);
    refuseLinkedTiming(source, [clipId]);
    const host = loadComposition(source).clips.find(item => item.id === clipId);
    if (host?.isSubComposition && host.src) {
      const blockFile = subCompositionPath(host.src);
      if (!blockFile || host.src.includes("\\") || host.src.startsWith("./")) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "caminho da subcomposição não é suportado");
      await safeProjectFile(blockFile);
      const block = await readLocked(blockFile, "utf8");
      const isolated = (locateClip(source, clipId).node as { attrs?: Array<{ name: string; value: string }> }).attrs?.some(a => a.name === "data-ff-isolate-css" && a.value === "true") === true;
      if (/<(?:script|base)\b|data-composition-src\s*=/i.test(block) || (/<(?:style|link)\b/i.test(block) && !isolated)) throw new ReplyError(400, "E_COPY_UNSUPPORTED", "duplicação independente exige estilos isolados e ainda não suporta scripts ou subcomposições aninhadas");
      let copiedBlock = block;
      let styleSources = new Map<string, string>();
      if (isolated) {
        try {
          const prepared = await inlineCopyStyles(entryDir, blockFile, block, async file => { await safeProjectFile(file); return readLocked(file, "utf8"); });
          copiedBlock = prepared.html; styleSources = prepared.sources;
        } catch (error) { throw new ReplyError(400, "E_COPY_UNSUPPORTED", `não foi possível copiar os estilos: ${(error as Error).message}`); }
      }
      const slash = host.src.lastIndexOf("/");
      const folder = slash < 0 ? "" : host.src.slice(0, slash + 1);
      const copySrc = `${folder}ff-copy-${crypto.randomUUID()}.html`;
      const copyFile = join(entryDir, copySrc);
      let planned: ReturnType<typeof planIndependentBlockCopy>;
      try { planned = planIndependentBlockCopy({ entryPath: entryName, entry: source, block: copiedBlock, copyPath: copySrc, clipId, newId, at }); }
      catch (error) { throw new ReplyError(400, "E_COPY_UNSUPPORTED", (error as Error).message); }
      const next = planned.manifest.changes.find(item => item.path === entryName)!.after!;
      let composition: ReturnType<typeof loadComposition>;
      try { composition = await validatedTree(next, "a cópia deixaria o contrato inválido", new Map([[copyFile, copiedBlock]])); }
      catch (error) {
        if (error instanceof ReplyError) throw error;
        throw new ReplyError(400, "E_COPY_UNSUPPORTED", `não foi possível isolar o CSS do bloco: ${(error as Error).message}`);
      }
      preserveLinkedTiming(source, next);
      if (await readLocked(entryPath, "utf8") !== source || await readLocked(blockFile, "utf8") !== block) throw new ReplyError(409, "E_SOURCE_STALE", "a composição ou o bloco mudou; recarregue");
      for (const [file, previous] of styleSources) if (await readLocked(file, "utf8") !== previous) throw new ReplyError(409, "E_SOURCE_STALE", "uma folha de estilo mudou; recarregue");
      await protectTrackEdit(source, next);
      await fileSerial(entryPath, async () => {
        history.commit(`${mode === "paste" ? "colar" : "duplicar"} ${clipId}`, planned.manifest);
      });
      subCompositionChanged();
      sendJson(res, 200, { ok: true, id: newId, duration: durationOf(composition), warnings: planned.warnings, history: history.state() });
      return;
    }
    let result: ReturnType<typeof duplicateClip>;
    try {
      result = duplicateClip(source, { clipId, at, newId });
    } catch (error) {
      if (error instanceof EditError) {
        const message = mode === "paste" && error.code === "E_CLIP_NOT_FOUND" ? "o clip copiado não existe mais" : error.message;
        throw new ReplyError(400, error.code, message);
      }
      throw error;
    }
    const composition = validated(result.source, mode === "paste" ? "colar deixaria o contrato inválido" : "duplicar deixaria o contrato inválido");
    await commit(`${mode === "paste" ? "colar" : "duplicar"} ${clipId}`, source, result.source);
    sendJson(res, 200, { ok: true, id: newId, duration: durationOf(composition), warnings: result.warnings, history: history.state() });
  };

  /** `POST /api/clips/<id>/trim` com `{start}`; ver `trimClipStart`. O offset de mídia sai do servidor. */
  const trim = async (clipId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const start = numeric(body, "start");
    const source = await readLocked(entryPath, "utf8");
    const group = clipLinkGroups(source).get(clipId);
    if (group && (typeof body.revision !== "string" || body.revision !== sourceRevision(source))) throw new ReplyError(409, "E_SOURCE_STALE", "a composição mudou; recarregue");
    let next = source;
    try {
      if (group) {
        const members = linkedClipMembers(source, group);
        const before = loadComposition(source).clips;
        const target = before.find(c => c.id === clipId);
        if (!target || members.some(id => { const c = before.find(item => item.id === id); return !c || (c.tag !== "audio" && c.tag !== "video") || c.start !== target.start; })) throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", "O aparo exige mídias vinculadas com início alinhado.");
        for (const id of members) next = trimClipStart(next, { clipId: id, start });
        const after = validated(next, "aparar deixaria o contrato inválido").clips;
        const flatten = (clips: typeof before): typeof before => clips.flatMap(c => [c, ...flatten(c.children)]);
        const allAfter = flatten(after);
        for (const c of flatten(before)) {
          const result = allAfter.find(item => item.id === c.id);
          const selected = members.includes(c.id);
          const close = (a: number | undefined, b: number | undefined, rounding = 0) => a === undefined || b === undefined ? a === b : Math.abs(a - b) <= rounding + 8 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
          const offset = selected && !c.freezeFrame && !c.reversePlayback ? c.offset + clipSourceTimeAt((result?.start ?? start) - c.start!, c.playbackRate, c.speedCurve) : c.offset;
          if (!result || !close(result.start, selected ? start : c.start, 1e-12) || !close(result.end, c.end, 1e-12) || !close(result.offset, offset, selected ? 0.5e-12 : 0) || result.playbackRate !== c.playbackRate) throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", "O aparo alteraria outros tempos ou perderia sincronismo.");
        }
      } else next = trimClipStart(source, { clipId, start });
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    if (!group) preserveLinkedTiming(source, next);
    const composition = validated(next, "aparar deixaria o contrato inválido");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "a composição mudou; recarregue");
    if (next !== source) await commit(`aparar ${clipId}`, source, next, entryPath, !!group);
    sendJson(res, 200, { ok: true, id: clipId, duration: durationOf(composition), history: history.state() });
  };

  /** Move clips de topo como uma única edição atômica. */
  const moveBatch = async (req: IncomingMessage, res: ServerResponse, closeGap = false): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    let ids = body.ids;
    let gapDelta: number | undefined;
    if (closeGap) {
      const source = await readLocked(entryPath, "utf8");
      if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
      const composition = validated(source, "composição inválida");
      const anchor = composition.clips.find(c => c.id === body.clipId);
      if (!anchor || anchor.start === undefined || !explicitClipIds(source).has(anchor.id)) throw new ReplyError(400, "E_CLOSE_GAP", "Selecione um clip da raiz com início resolvido e ID explícito.");
      const boundary = anchor.start;
      if (composition.clips.some(c => c.start === undefined || c.end === undefined || !Number.isFinite(c.start) || !Number.isFinite(c.end))) throw new ReplyError(400, "E_CLOSE_GAP", "Resolva os tempos de todos os clips antes de fechar a lacuna.");
      const before = composition.clips.filter(c => c.start! < boundary);
      const previousEnd = Math.max(0, ...before.map(c => c.end!));
      if (previousEnd >= boundary) throw new ReplyError(400, "E_CLOSE_GAP", "Não há lacuna livre em todas as faixas antes do clip selecionado.");
      gapDelta = previousEnd - boundary;
      ids = composition.clips.filter(c => c.start! >= boundary).map(c => c.id);
    }
    if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== "string" || id.length === 0) || new Set(ids).size !== ids.length) {
      throw new ReplyError(400, "E_BODY_INVALID", '"ids" precisa ser uma lista não vazia de IDs distintos');
    }
    const delta = gapDelta ?? numeric(body, "delta");
    const source = await readLocked(entryPath, "utf8");
    if (typeof body.revision !== "string" || body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
    const { source: next, composition: result } = moveTimelineClips(source, new Map((ids as string[]).map(id => [id, delta])));
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "o arquivo mudou durante a edição; atualize e tente novamente");
    if (next !== source) await commit(`mover ${ids.length} clips`, source, next, entryPath, true);
    sendJson(res, 200, { ok: true, duration: durationOf(result), history: history.state() });
  };

  const moveTimelineClips = (source: string, deltas: ReadonlyMap<string, number>) => {
    const groups = clipLinkGroups(source);
    const offsets = (id: string) => deltas.get(id) ?? 0;
    for (const [id, delta] of deltas) {
      const group = groups.get(id);
      if (group && linkedClipMembers(source, group).some(member => deltas.get(member) !== delta)) {
        throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", "Mova todos os membros do vínculo pelo mesmo intervalo.");
      }
    }
    const composition = loadComposition(source);
    const explicit = explicitClipIds(source);
    for (const [id, delta] of deltas) {
      const clip = composition.clips.find((item) => item.id === id);
      if (!Number.isFinite(delta) || !clip || !explicit.has(id) || clip.start === undefined || !Number.isFinite(clip.start) || clip.start + delta < 0) {
        throw new ReplyError(400, "E_BODY_INVALID", `clip inválido ou início não resolvido: ${id}`);
      }
    }
    // A gramática de tempo não aceita notação exponencial.
    const decimal = (value: number): string => {
      const text = String(value);
      if (!text.includes("e")) return text;
      const [mantissa, exponent] = text.split("e");
      const sign = mantissa!.startsWith("-") ? "-" : "";
      const digits = mantissa!.replace("-", "").replace(".", "");
      const point = (mantissa!.replace("-", "").indexOf(".") < 0 ? mantissa!.replace("-", "").length : mantissa!.replace("-", "").indexOf(".")) + Number(exponent);
      return sign + (point <= 0 ? `0.${"0".repeat(-point)}${digits}` : point >= digits.length ? digits + "0".repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`);
    };
    const flatten = (clips: typeof composition.clips): typeof composition.clips => clips.flatMap((clip) => [clip, ...flatten(clip.children)]);
    const allClips = flatten(composition.clips);
    const patches: ClipPatch[] = [];
    for (const clip of allClips) {
      const delta = offsets(clip.id);
      const expr = clip.startExpr;
      if (expr.kind === "absolute") {
        if (delta !== 0) patches.push({ clipId: clip.id, attributes: { "data-start": decimal(clip.start! + delta) } });
      } else if (delta !== offsets(expr.refId)) {
        if (!explicit.has(clip.id) || clip.start === undefined) throw new ReplyError(400, "E_MOVE_RELATIVE", `não é possível preservar o início de "${clip.id}"; defina um ID e resolva suas referências`);
        const offset = expr.offset + delta - offsets(expr.refId);
        if (!Number.isFinite(offset)) throw new ReplyError(400, "E_MOVE_RELATIVE", `deslocamento inválido em "${clip.id}"`);
        patches.push({ clipId: clip.id, attributes: { "data-start": `${expr.refId} ${offset < 0 ? "-" : "+"} ${decimal(Math.abs(offset))}` } });
      }
    }
    let next: string;
    try { next = applyPatches(source, patches); }
    catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    const result = validated(next, "o movimento deixaria o contrato inválido");
    const afterGroups = clipLinkGroups(next);
    if (groups.size !== afterGroups.size || [...groups].some(([id, group]) => afterGroups.get(id) !== group)) throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", "O movimento alteraria vínculos.");
    for (const [id] of groups) {
      const before = composition.clips.find(c => c.id === id), after = result.clips.find(c => c.id === id);
      if (!before || !after || before.offset !== after.offset || before.playbackRate !== after.playbackRate || (before.end === undefined || after.end === undefined || Math.abs(after.end - (before.end + offsets(id))) > 8 * Number.EPSILON * Math.max(1, Math.abs(after.end)))) throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", "O movimento alteraria mídia vinculada.");
    }
    const resultClips = flatten(result.clips);
    for (const clip of allClips) {
      const actual = resultClips.find((item) => item.id === clip.id)?.start;
      const expected = clip.start === undefined ? undefined : clip.start + offsets(clip.id);
      if (actual === undefined ? expected !== undefined : expected === undefined || Math.abs(actual - expected) > 8 * Number.EPSILON * Math.max(1, Math.abs(expected))) {
        throw new ReplyError(400, "E_MOVE_RELATIVE", `não é possível preservar com segurança o início de "${clip.id}"`);
      }
    }
    return { source: next, composition: result };
  };

  const rippleDeltas = (source: string, selected: ReadonlySet<string>, groups: ReadonlyMap<string, string>): Map<string, number> => {
    const clips = loadComposition(source).clips;
    const epsilon = 1e-9;
    const fail = (message: string): never => { throw new ReplyError(400, "E_RIPPLE_UNSUPPORTED", message); };
    const intervals = new Map<string, { start: number; end: number }[]>();
    for (const id of selected) {
      const clip = clips.find(item => item.id === id);
      if (clip?.start === undefined || clip.end === undefined || clip.end <= clip.start) return fail(`Resolva o intervalo de "${id}" antes de excluir com ripple.`);
      const key = clipTrackKey(clip);
      const row = intervals.get(key) ?? [];
      row.push({ start: clip.start, end: clip.end });
      intervals.set(key, row);
    }
    for (const [key, row] of intervals) {
      const merged: typeof row = [];
      for (const current of row.sort((a, b) => a.start - b.start)) {
        const last = merged.at(-1);
        if (last && current.start <= last.end + epsilon) last.end = Math.max(last.end, current.end);
        else merged.push(current);
      }
      intervals.set(key, merged);
    }
    const remaining = clips.filter(clip => !selected.has(clip.id));
    const deltas = new Map<string, number>();
    for (const clip of remaining) {
      const row = intervals.get(clipTrackKey(clip));
      if (!row) continue;
      const { start, end } = clip;
      if (start === undefined || end === undefined) return fail(`Resolva os tempos de "${clip.id}" antes de fechar o intervalo.`);
      if (row.some(span => start < span.end - epsilon && end > span.start + epsilon)) {
        return fail(`"${clip.id}" se sobrepõe à seleção na mesma faixa. Ajuste a seleção antes de fechar o intervalo.`);
      }
      const elapsed = row.reduce((sum, span) => span.end <= start + epsilon ? sum + (span.end - span.start) : sum, 0);
      deltas.set(clip.id, -elapsed);
    }
    for (const [id, delta] of deltas) {
      const group = groups.get(id);
      if (!group || delta === 0) continue;
      for (const [member, key] of groups) {
        if (key !== group) continue;
        const planned = deltas.get(member);
        if (planned !== undefined && Math.abs(planned - delta) > epsilon) return fail(`As faixas do vínculo de "${id}" precisam fechar o mesmo intervalo.`);
        deltas.set(member, delta);
      }
    }
    const affectedRows = new Set(remaining.filter(clip => deltas.get(clip.id)).map(clipTrackKey));
    for (const key of affectedRows) {
      const row = remaining.filter(clip => clipTrackKey(clip) === key);
      if (row.some(clip => clip.start === undefined || clip.end === undefined)) return fail("Resolva os tempos da faixa antes de mover os vínculos.");
      row.sort((a, b) => a.start! - b.start!);
      for (const [index, clip] of row.entries()) {
        const shift = deltas.get(clip.id) ?? 0;
        for (let later = index + 1; later < row.length; later++) {
          const neighbor = row[later]!;
          const neighborShift = deltas.get(neighbor.id) ?? 0;
          if (Math.abs(shift - neighborShift) <= epsilon) continue;
          if (clip.end! > neighbor.start! + epsilon || clip.end! + shift > neighbor.start! + neighborShift + epsilon) {
            return fail(`Mover o vínculo alteraria a sobreposição entre "${clip.id}" e "${neighbor.id}".`);
          }
        }
      }
    }
    return new Map([...deltas].filter(([, delta]) => delta !== 0));
  };

  /** Exclui e, quando solicitado, fecha o intervalo em uma única versão. */
  const removeBatch = async (req: IncomingMessage, res: ServerResponse, ripple = false): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== "string" || id.length === 0) || new Set(ids).size !== ids.length) {
      throw new ReplyError(400, "E_BODY_INVALID", '"ids" precisa ser uma lista não vazia de IDs distintos');
    }
    const source = await readLocked(entryPath, "utf8");
    const groups = clipLinkGroups(source);
    const selected = new Set<string>(ids);
    if (ripple) {
      const selectedGroups = new Set([...selected].map(id => groups.get(id)).filter(id => id !== undefined));
      for (const [id, group] of groups) if (selectedGroups.has(group)) selected.add(id);
    }
    const linked = [...selected].filter(id => groups.has(id));
    if ((ripple || linked.length) && body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "arquivo alterado; recarregue a composição");
    for (const id of linked) {
      if (linkedClipMembers(source, groups.get(id)!).some(member => !selected.has(member))) throw new ReplyError(400, "E_LINKED_TIMING_UNSUPPORTED", "Selecione todos os membros do vínculo.");
    }
    const deltas = ripple ? rippleDeltas(source, selected, groups) : new Map<string, number>();
    let next = source;
    try {
      for (const id of selected) next = deleteClip(next, { clipId: id });
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    preserveLinkedTiming(linked.length ? unlinkClips(source, linked) : source, next);
    if (deltas.size) next = moveTimelineClips(next, deltas).source;
    const composition = validated(next, "a exclusão deixaria o contrato inválido");
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_EDIT_CONFLICT", "o arquivo mudou durante a edição; atualize e tente novamente");
    await commit(ripple ? "excluir com ripple" : `excluir ${ids.length} clips`, source, next, entryPath, ripple || linked.length > 0);
    sendJson(res, 200, { ok: true, count: selected.size, duration: durationOf(composition), history: history.state() });
  };

  /** `POST /api/clips/<id>/delete` com `{}`; ver `deleteClip`. */
  const remove = async (clipId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    objectBody(await bodyJson(req));
    const source = await readLocked(entryPath, "utf8");
    let next: string;
    try {
      next = deleteClip(source, { clipId });
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    preserveLinkedTiming(source, next);
    const composition = validated(next, "a exclusão deixaria o contrato inválido");
    await commit(`excluir ${clipId}`, source, next);
    sendJson(res, 200, { ok: true, id: clipId, duration: durationOf(composition), history: history.state() });
  };

  const adjustTimelineRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const { clipId, mode, frames, revision } = body;
    if (typeof clipId !== "string" || !clipId || (mode !== "roll" && mode !== "slip" && mode !== "slide") ||
        typeof frames !== "number" || !Number.isSafeInteger(frames) || frames === 0) {
      throw new ReplyError(400, "E_BODY_INVALID", "Escolha um clipe, um ajuste e um número inteiro de quadros diferente de zero.");
    }
    const source = await readLocked(entryPath, "utf8");
    if (revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
    let adjusted: ReturnType<typeof adjustTimeline>;
    try { adjusted = adjustTimeline(source, { clipId, mode, frames }); }
    catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    await protectTrackEdit(source, adjusted.source);
    const composition = await validatedTree(adjusted.source, "O ajuste deixaria a composição inválida.");
    const measured = new Map<string, { path: string; stamp: string; duration: number }>();
    for (const media of adjusted.media) {
      const path = subCompositionPath(media.src);
      if (!path) throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "O ajuste exige uma fonte local dentro do projeto.");
      const key = media.tag + ":" + path;
      let stat = measured.get(key);
      if (!stat) {
        await safeProjectFile(path);
        const stamp = await studioVideoStamp(path);
        if (!stamp) throw new ReplyError(404, "E_MEDIA_MISSING", `Arquivo de mídia não encontrado: ${media.src}`);
        let duration: number;
        try {
          duration = options.measureLibraryMedia ? await options.measureLibraryMedia(path, media.tag) :
            (await measureMedia(await ffprobePath(), path, media.tag)).duration;
          if (!Number.isFinite(duration) || duration <= 0) throw new Error("duração inválida");
        } catch (error) {
          throw new ReplyError(400, "E_MEDIA_PROBE", `Não foi possível medir ${media.src}: ${(error as Error).message}`);
        }
        stat = { path, stamp, duration };
        measured.set(key, stat);
      }
      const needed = media.end + (media.frozen ? composition.fps.den / composition.fps.num : 0);
      if (needed - stat.duration > 0.5e-6 + Number.EPSILON * Math.max(needed, stat.duration)) {
        throw new ReplyError(400, "E_MEDIA_TOO_SHORT", `O ajuste precisa de ${needed.toFixed(3)} s de "${media.src}", que tem ${stat.duration.toFixed(3)} s.`);
      }
    }
    for (const { path, stamp } of measured.values()) {
      await safeProjectFile(path);
      if (await studioVideoStamp(path) !== stamp) throw new ReplyError(409, "E_EDIT_CONFLICT", "A mídia mudou durante o ajuste.");
    }
    if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou durante o ajuste.");
    const labels = { roll: "ajustar corte", slip: "deslizar mídia", slide: "deslocar entre vizinhos" };
    if (adjusted.source !== source) await commit(labels[mode], source, adjusted.source, entryPath, true);
    sendJson(res, 200, { ok: true, revision: sourceRevision(adjusted.source), duration: durationOf(composition), history: history.state() });
  };

  /** `POST /api/clips/<id>/transition` com `{preset, dur, params?}`; ver `applyTransition`. */
  const transition = async (clipId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const preset = body.preset;
    if (preset !== null && typeof preset !== "string") {
      throw new ReplyError(400, "E_BODY_INVALID", '"preset" precisa ser o nome de um preset de transição ou null');
    }
    const params: Record<string, string> = {};
    if (body.params !== undefined) {
      for (const [key, item] of Object.entries(objectBody(body.params))) {
        if (typeof item !== "string") throw new ReplyError(400, "E_BODY_INVALID", `parâmetro "${key}" precisa ser texto`);
        params[key] = item;
      }
    }
    const request = preset === null ? { clipId, preset } : { clipId, preset, dur: numeric(body, "dur"), params };
    const source = await readLocked(entryPath, "utf8");
    if (body.revision !== undefined && body.revision !== sourceRevision(source)) {
      throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue antes de aplicar a transição.");
    }
    let next: string;
    try {
      refuseLinkedTiming(source, [clipId]);
      next = applyTransition(source, request);
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    preserveLinkedTiming(source, next);
    const composition = validated(next, "a transição deixaria o contrato inválido");
    if (next !== source) await commit(`transição ${clipId}`, source, next);
    sendJson(res, 200, { ok: true, duration: durationOf(composition), diagnostics: composition.diagnostics, history: history.state() });
  };

  /**
   * `POST /api/clips/<id>/keyframes` com `{op, time, ...}`; ver `editKeyframes`. O resultado passa pelo contrato
   * (faixa dos valores, curva, sobreposição com presets) antes de ir ao arquivo.
   */
  const keyframes = async (clipId: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = objectBody(await bodyJson(req));
    const op = body.op;
    if (op === "curve-batch") {
      const { times, curve, revision: expected } = body;
      if (!Array.isArray(times) || times.length === 0 || times.some(time => typeof time !== "number" || !Number.isFinite(time)) ||
          new Set(times.map(time => Math.round(time * 1000))).size !== times.length ||
          (curve !== null && typeof curve !== "string") || typeof expected !== "string") {
        throw new ReplyError(400, "E_BODY_INVALID", "Informe os tempos distintos dos pontos, a curva e a revisão.");
      }
      const source = await readLocked(entryPath, "utf8");
      if (expected !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
      let next = source;
      try {
        for (const time of times) next = editKeyframes(next, { clipId, op: "edit", time, curve });
      } catch (error) {
        if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
        throw error;
      }
      const composition = validated(next, "A curva é incompatível com pelo menos um dos pontos.");
      if (next !== source) await commit(`curvas de ${clipId}`, source, next);
      sendJson(res, 200, { ok: true, diagnostics: composition.diagnostics, history: history.state() });
      return;
    }
    const time = numeric(body, "time");
    const value = body.value;
    if (value !== undefined && typeof value !== "number" && typeof value !== "string") {
      throw new ReplyError(400, "E_BODY_INVALID", '"value" precisa ser número ou texto');
    }
    const curve = body.curve;
    if (curve !== undefined && curve !== null && typeof curve !== "string") {
      throw new ReplyError(400, "E_BODY_INVALID", '"curve" precisa ser texto ou null');
    }
    const prop = body.prop;
    if (prop !== undefined && typeof prop !== "string") throw new ReplyError(400, "E_BODY_INVALID", '"prop" precisa ser texto');
    let request: KeyframeRequest;
    if (op === "add") {
      if (prop === undefined) throw new ReplyError(400, "E_BODY_INVALID", '"prop" é obrigatório em "add"');
      if (curve === null) throw new ReplyError(400, "E_BODY_INVALID", '"curve" null só vale em "edit"');
      request = { clipId, op, time, prop: prop as never, value, curve };
    } else if (op === "move") {
      if (body.track !== undefined && body.track !== "visual" && body.track !== "volume") throw new ReplyError(400, "E_BODY_INVALID", '"track" precisa ser visual ou volume');
      request = { clipId, op, time, to: numeric(body, "to"), track: body.track as "visual" | "volume" | undefined };
    } else if (op === "remove") {
      if (body.track !== undefined && body.track !== "visual" && body.track !== "volume") throw new ReplyError(400, "E_BODY_INVALID", '"track" precisa ser visual ou volume');
      request = { clipId, op, time, prop: prop as never, track: body.track as "visual" | "volume" | undefined };
    } else if (op === "edit") {
      request = { clipId, op, time, prop: prop as never, value, curve };
    } else {
      throw new ReplyError(400, "E_BODY_INVALID", '"op" precisa ser add, move, remove ou edit');
    }
    const source = await readLocked(entryPath, "utf8");
    let next: string;
    try {
      next = editKeyframes(source, request);
    } catch (error) {
      if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
      throw error;
    }
    const composition = validated(next, "o keyframe deixaria o contrato inválido");
    if (next !== source) await commit(`keyframe ${clipId}`, source, next);
    sendJson(res, 200, { ok: true, duration: durationOf(composition), diagnostics: composition.diagnostics, history: history.state() });
  };

  const travel = async (direction: "undo" | "redo", res: ServerResponse): Promise<void> => {
    const before = await compositionPayload() as { revision: string; instanceRevision: string };
    if (!await fileSerial(entryPath, async () => history.travel(direction))) {
      sendJson(res, 200, { ok: true, changed: false, history: history.state() });
      return;
    }
    subCompositionChanged();
    const entry = await readLocked(entryPath, "utf8");
    const after = await compositionPayload() as { revision: string; instanceRevision: string };
    sendJson(res, 200, { ok: true, changed: true, duration: durationOf(loadComposition(entry)), history: history.state(), instanceRevisions: { before: { revision: before.revision, instanceRevision: before.instanceRevision }, after: { revision: after.revision, instanceRevision: after.instanceRevision } } });
  };

  /** Picos do arquivo-fonte de um clip com som. É leitura: não entra em `serial()`. */
  const waveform = async (clipId: string, res: ServerResponse): Promise<void> => {
    const composition = loadComposition(await readLocked(entryPath, "utf8"));
    const clip = flattenClips(composition.clips).find((item) => item.clip.id === clipId)?.clip;
    if (clip === undefined) throw new ReplyError(404, "E_CLIP_NOT_FOUND", `clip "${clipId}" não existe`);

    const unsupported = (message: string): ReplyError =>
      new ReplyError(400, "E_WAVEFORM_UNSUPPORTED", message, [{ severity: "error", message, hint: "só áudio/vídeo com som" }]);
    if (clip.mediaSrc === undefined || clip.hasAudio !== true) throw unsupported(`o clip "${clipId}" não é áudio nem vídeo com som`);
    // Mesma regra do `/__ff_site/`: segmento oculto (`.`, `..`, `.env`) ou caminho fora da pasta da entrada não passa.
    const relative = clip.mediaSrc;
    const file =
      /^[a-z][a-z0-9+.-]+:/i.test(relative) || relative.split(/[\\/]/).some((part) => part.startsWith("."))
        ? undefined
        : inside(entryDir, relative);
    if (file === undefined) throw unsupported(`o arquivo de "${clipId}" fica fora da pasta da composição: ${relative}`);
    if (!(await stat(file).then((info) => info.isFile(), () => false))) {
      const message = `arquivo de mídia não encontrado: ${relative}`;
      throw new ReplyError(500, "E_WAVEFORM_FAILED", message, [{ severity: "error", message, hint: "confira o caminho do arquivo no clip" }]);
    }

    try {
      const { ffmpeg } = await ffmpegPair();
      sendJson(res, 200, await waveformFor(ffmpeg, file, { cacheDir: waveformCacheDir }));
    } catch (error) {
      if (!(error instanceof WaveformError)) throw error;
      const status = error.code === "E_WAVEFORM_NO_AUDIO" ? 422 : 500;
      throw new ReplyError(status, error.code, error.message, [{ severity: "error", message: error.message, hint: error.hint }]);
    }
  };

  /** Sugestões por diferença entre quadros; não altera a composição. */
  const scenes = async (clipId: string, res: ServerResponse, signal: AbortSignal): Promise<void> => {
    const source = await readLocked(entryPath, "utf8");
    const revision = sourceRevision(source);
    const composition = loadComposition(source);
    const matches = flattenClips(composition.clips).filter((item) => item.clip.id === clipId);
    if (!matches.length) throw new ReplyError(404, "E_CLIP_NOT_FOUND", "clip não encontrado");
    if (matches.length !== 1 || matches[0]!.parentId !== null)
      throw new ReplyError(400, "E_SCENES_UNSUPPORTED", "Não é possível identificar com segurança a fonte e o tempo de um clip em subcomposição ou com ID duplicado. Use um vídeo de topo com ID único.");
    const clip = matches[0]!.clip;
    if (clip.freezeFrame) {
      sendJson(res, 200, { times: [], flashTimes: [], revision, route: "quadro estático" });
      return;
    }
    if (clip.tag.toLowerCase() !== "video" || !clip.mediaSrc || clip.start === undefined || clip.end === undefined || !(clip.end > clip.start) || !(clip.playbackRate > 0))
      throw new ReplyError(400, "E_SCENES_UNSUPPORTED", "Selecione um vídeo com intervalo resolvido.");
    const relative = clip.mediaSrc;
    const file = /^[a-z][a-z0-9+.-]+:/i.test(relative) || relative.split(/[\\/]/).some((part) => part.startsWith(".")) ? undefined : inside(entryDir, relative);
    if (!file) throw new ReplyError(400, "E_SCENES_UNSUPPORTED", "A fonte precisa estar dentro da pasta da composição.");
    await safeProjectFile(file);
    if (!(await stat(file).then((info) => info.isFile(), () => false)))
      throw new ReplyError(400, "E_SCENES_UNSUPPORTED", "Arquivo de vídeo inacessível; confira o caminho da fonte dentro da pasta da composição.");
    const ffmpeg = options.sceneTestHooks ? "test" : (await ffmpegPair()).ffmpeg;
    const sourceSpan = clipSourceTimeAt(clip.end - clip.start, clip.playbackRate, clip.speedCurve);
    const end = clip.offset + sourceSpan;
    const timelineAt = (fromOffset: number) => clip.speedCurve
      ? clip.start! + clipTimelineTimeAt(clip.reversePlayback ? sourceSpan - fromOffset : fromOffset, clip.playbackRate, clip.speedCurve)
      : clip.reversePlayback ? clip.end! - fromOffset / clip.playbackRate : clip.start! + fromOffset / clip.playbackRate;
    let policy: "nvidia" | "cpu";
    try { policy = options.sceneTestHooks ? await options.sceneTestHooks.policy() : await sceneGpuPolicy(undefined, undefined, signal); }
    catch (error) {
      const message = (error as Error).message;
      throw new ReplyError(500, message.startsWith("E_SCENES_GPU_UNSUPPORTED") ? "E_SCENES_GPU_UNSUPPORTED" : "E_SCENES_GPU_PROBE", message);
    }
    signal.throwIfAborted();
    if (policy === "nvidia") {
      try {
        const cuts = options.sceneTestHooks ? await options.sceneTestHooks.detect(signal) : await detectVulkanScenes(ffmpeg, { path: file, offset: clip.offset, duration: end - clip.offset, signal });
        signal.throwIfAborted();
        const times: number[] = [];
        const flashTimes: number[] = [];
        for (const cut of cuts) {
          const time = timelineAt(cut.time);
          if (time > clip.start && time < clip.end) (cut.likelyFlash ? flashTimes : times).push(time);
        }
        sendJson(res, 200, { times: times.sort((a, b) => a - b), flashTimes: flashTimes.sort((a, b) => a - b), revision, route: "NVIDIA Vulkan" });
        return;
      } catch (error) {
        throw new ReplyError(422, "E_SCENES_VULKAN", `Falha na análise Vulkan. Confira se o codec é compatível com o driver e FFmpeg, ou converta a mídia para H.264: ${(error as Error).message}`);
      }
    }
    let stderr: string;
    try {
      ({ stderr } = await promisify(execFile)(ffmpeg, ["-hide_banner", "-nostdin", "-i", file, "-an", "-vf", `trim=start=${clip.offset}:end=${end},setpts=PTS-STARTPTS,scale=160:90,select='gt(scene,0.3)',showinfo`, "-fps_mode", "passthrough", "-f", "null", "-"], { maxBuffer: 16 * 1024 * 1024, signal }));
    } catch (error) {
      throw new ReplyError(500, "E_SCENES_FAILED", `Falha na análise de cenas: ${(error as Error).message}`);
    }
    signal.throwIfAborted();
    const times = [...stderr.matchAll(/pts_time:([\d.]+)/g)].map(match => timelineAt(Number(match[1])))
      .filter(time => time > clip.start! && time < clip.end!).sort((a, b) => a - b);
    sendJson(res, 200, { times, flashTimes: [], revision, route: "CPU (FFmpeg)" });
  };

  const events = (req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    res.write(": conectado\n\n");
    clients.add(res);
    ensureWatcher();
    req.on("close", () => clients.delete(res));
  };

  const streams = new Set<Promise<void>>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    let pathname: string;
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
      pathname = decodeURIComponent(url.pathname);
    } catch {
      send(res, 400, "caminho inválido\n", "text/plain; charset=utf-8");
      return;
    }
    if (pathname.includes("\0")) {
      send(res, 400, "caminho inválido\n", "text/plain; charset=utf-8");
      return;
    }
    if (pathname === "/api/projects" || pathname === "/api/projects/create" || pathname === "/api/projects/open") {
      const port = req.socket.localPort;
      const host = req.headers.host;
      const origin = req.headers.origin;
      if ((host !== "127.0.0.1:" + port && host !== "localhost:" + port) ||
          (origin !== undefined && origin !== "http://" + host) || req.headers["sec-fetch-site"] === "cross-site") {
        throw new StudioProjectError(403, "E_PROJECT_ORIGIN", "Abra os projetos pelo Studio local.");
      }
      if (method === "GET" && pathname === "/api/projects") {
        if (!projectRemembered) {
          await projects.remember(canonicalEntry);
          projectRemembered = true;
        }
        sendJson(res, 200, { current: canonicalEntry, recent: await projects.recent() });
        return;
      }
      if (method !== "POST" || !["/api/projects/create", "/api/projects/open"].includes(pathname) ||
          req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
        throw new StudioProjectError(405, "E_PROJECT_INVALID", "Ação de projeto inválida.");
      }
      await serial(async () => {
        const body = objectBody(await bodyJson(req));
        const create = pathname === "/api/projects/create";
        const entry = create ? await createStudioProject(body.path, body.format) : await resolveStudioProject(body.path);
        const studio = await projects.open(entry, () => startStudio({ ...options, port: 0, entry, rememberProject: false }, projects));
        sendJson(res, create ? 201 : 200, { entry, url: studio.url });
      });
      return;
    }
    if (pathname === "/api/brand/kits" || pathname.startsWith("/api/brand/kits/")) {
      if (method === "POST") await serial(() => brandCatalog(method, pathname, req, res));
      else await brandCatalog(method, pathname, req, res);
      return;
    }
    if (pathname === "/api/video-overlay-presets" && (method === "GET" || method === "POST")) {
      if (method === "POST") await serial(() => updateOverlayPreset(req, res));
      else {
        await safeProjectFile(overlayPresetsPath);
        sendJson(res, 200, { presets: overlayPresets() });
      }
      return;
    }

    if (method === "GET" && pathname === "/api/sounds") {
      send(res, 200, await readLocked(join(STUDIO_DIR, "sounds", "catalog.json")), "application/json; charset=utf-8");
      return;
    }
    if (method === "GET" && /^\/sounds\/[a-z-]+\.wav$/.test(pathname)) {
      await serveAsset(res, join(STUDIO_DIR, "sounds"), pathname.slice("/sounds/".length));
      return;
    }

    if (method === "GET") {
      const generatedMedia = /^\/__ff_generation_media\/([0-9a-f-]+)\/([^/]+)\/(\d+\.jpg)$/.exec(pathname);
      if (generatedMedia) {
        const media = generationMedia.get(generatedMedia[1]!);
        if (!media?.dirs.has(generatedMedia[2]!)) throw new ReplyError(404, "E_GENERATION_MISSING", "Quadro não encontrado.");
        await serveAsset(res, media.root, `${generatedMedia[2]}/${generatedMedia[3]}`);
        return;
      }
      if (pathname === "/api/generation") {
        sendJson(res, 200, { jobs: generation.list() });
        return;
      }
      if (pathname === "/api/generation-inspections") {
        sendJson(res, 200, { jobs: generationInspections.list() });
        return;
      }
      const generationInfo = /^\/api\/generation\/([0-9a-f-]+)$/.exec(pathname);
      if (generationInfo) {
        if (!generation.list().some(job => job.id === generationInfo[1] && job.status === "done")) {
          throw new ReplyError(404, "E_GENERATION_MISSING", "Geração concluída não encontrada.");
        }
        const html = await generation.html(generationInfo[1]!);
        sendJson(res, 200, { variables: collectVariables(html), defaults: generation.defaults(generationInfo[1]!) });
        return;
      }
      if (pathname === "/api/library") {
        sendJson(res, 200, await library());
        return;
      }
      if (pathname === "/api/library/thumbnail") {
        await sendThumbnail(url, req, res);
        return;
      }
      if (pathname === "/api/library/preview") {
        const src = url.searchParams.get("src") ?? "";
        const item = (await library()).find((entry) => entry.src === src);
        if (!item?.available) throw new ReplyError(404, "E_MEDIA_MISSING", `arquivo de mídia não encontrado: ${src}`);
        const source = subCompositionPath(src)!;
        const key = url.searchParams.get("proxy");
        const proxy = key && item.proxy?.key === key ? await proxies.get(source) : undefined;
        if (key !== null && (!proxy || proxy.key !== key)) {
          throw new ReplyError(409, "E_PROXY_STALE", "O proxy desta prévia deixou de estar ativo. Atualize a Biblioteca.");
        }
        const file = proxy?.file ?? source;
        await streamStudioMedia(req, res, file, MIME[extname(file).toLowerCase()] ?? "application/octet-stream", streams, item.kind === "video");
        return;
      }
      if (pathname === "/api/layers") {
        const { layers } = await loadPreview();
        const ordered = [...layers.values()].map((layer) => layer.data)
          .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
        sendJson(res, 200, { layers: ordered });
        return;
      }
      if (pathname === "/api/composition") {
        sendJson(res, 200, await compositionPayload());
        return;
      }
      if (pathname === "/api/blocks") {
        try {
          sendJson(
            res,
            200,
            listBlocks().map(({ slug, name, summary, durationSeconds, tags }) => ({ slug, name, summary, durationSeconds, tags })),
          );
        } catch (error) {
          throw new ReplyError(500, "E_CATALOG", (error as Error).message);
        }
        return;
      }
      const scenesMatch = /^\/api\/scenes\/([^/]+)$/.exec(pathname);
      if (scenesMatch !== null) {
        await options.sceneTestHooks?.beforeListener?.(res);
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableFinished) controller.abort(); };
        res.on("close", disconnected);
        if (res.destroyed) disconnected();
        try { await runStudioPrimary(() => scenes(scenesMatch[1]!, res, controller.signal), controller.signal); }
        finally { res.off("close", disconnected); }
        return;
      }
      const waveformMatch = /^\/api\/waveform\/([^/]+)$/.exec(pathname);
      if (waveformMatch !== null) {
        await waveform(waveformMatch[1]!, res);
        return;
      }
      const captionsMatch = /^\/api\/captions\/([^/]+)$/.exec(pathname);
      if (captionsMatch !== null) {
        await listCaptions(captionsMatch[1]!, res);
        return;
      }
      if (pathname === "/api/history") {
        sendJson(res, 200, history.state(true));
        return;
      }
      if (pathname === "/api/motion/presets") {
        sendJson(res, 200, Object.fromEntries(MOTION_KINDS.map((kind) => [kind, describePresets(kind)])));
        return;
      }
      if (pathname === "/api/motion/curve") {
        const name = url.searchParams.get("curve") ?? "linear";
        const duration = Number(url.searchParams.get("duration"));
        if (!Number.isFinite(duration) || duration <= 0 || name.length > 256) throw new ReplyError(400, "E_BODY_INVALID", "Informe uma curva e duração válida.");
        const { curve, reason } = resolveCurve(name.replace(/\s+/g, ""));
        if (!curve) throw new ReplyError(400, "E_CURVE_INVALID", reason ?? "Curva inválida.");
        const easing = emitEasing(curve, duration);
        if (easing === null) throw new ReplyError(400, "E_CURVE_INVALID", `A mola precisa de pelo menos ${springSettleSeconds(curve.spring!)} s nesse trecho.`);
        const target = { tracks: [{ prop: "opacity", start: 0, duration: 1, keys: [{ offset: 0, value: 0, easing }, { offset: 1, value: 1, easing: null }] }] };
        const samples = Array.from({ length: 127 }, (_, index) => sampleTracks(target, index / 126).opacity);
        sendJson(res, 200, { points: curve.spring ? null : curve.points ?? [1 / 3, 1 / 3, 2 / 3, 2 / 3], samples });
        return;
      }
      if (pathname.startsWith(MOTION_PREFIX)) {
        // Só `<preset>.gif` de um preset que existe: o nome vira caminho, então nada de `..` nem de barra.
        const file = pathname.slice(MOTION_PREFIX.length);
        const name = file.endsWith(".gif") ? file.slice(0, -4) : "";
        if (!listPresets().some((preset) => preset.name === name)) {
          send(res, 404, "não encontrado\n", "text/plain; charset=utf-8");
          return;
        }
        send(res, 200, await readLocked(motionThumbPath(name)), "image/gif");
        return;
      }
      if (pathname === "/api/events") {
        events(req, res);
        return;
      }
      if (pathname === "/api/export") {
        sendJson(res, 200, { job: exporter.job(), jobs: exporter.jobs(), defaults: exporter.defaults() });
        return;
      }
      if (pathname === "/api/export/sequences") {
        const sequences = await exportSequences();
        sendJson(res, 200, { sequences: sequences.map(({ file: _file, ...item }) => item) });
        return;
      }
      if (pathname === "/preview") {
        try {
          const loaded = await loadPreview();
          send(res, 200, loaded.html, "text/html; charset=utf-8");
        } catch (error) {
          throw new ReplyError(500, errorCode(error), (error as Error).message);
        }
        return;
      }
      if (pathname.startsWith(MEDIA_PREFIX)) {
        const checkedPreview = preview;
        if (checkedPreview && !await lutsUnchanged(checkedPreview.luts)) {
          if (preview === checkedPreview) preview = undefined;
          throw new ReplyError(409, "E_PROXY_STALE", "A LUT da prévia mudou; atualize a prévia.");
        }
        const interpolatedKey = /^([a-f0-9]{64})\/proxy\.mp4$/.exec(pathname.slice(MEDIA_PREFIX.length))?.[1];
        const videoProxy = interpolatedKey ? preview?.interpolated.get(interpolatedKey) : undefined;
        if (videoProxy) {
          if (await studioVideoStamp(videoProxy.source) !== videoProxy.stamp) {
            preview = undefined;
            throw new ReplyError(409, "E_PROXY_STALE", "A fonte do proxy mudou; atualize a prévia.");
          }
          await streamStudioMedia(req, res, videoProxy.file, "video/mp4", streams, true);
        } else await serveAsset(res, preview === undefined ? undefined : preview.prepared.mediaDir, pathname.slice(MEDIA_PREFIX.length));
        return;
      }
      if (pathname.startsWith(SITE_PREFIX)) {
        const relative = pathname.slice(SITE_PREFIX.length);
        // Arquivo oculto do projeto (.env, .git) nunca sai pelo preview.
        if (relative.split(/[\\/]/).some((part) => part.startsWith("."))) {
          send(res, 403, "arquivo oculto\n", "text/plain; charset=utf-8");
          return;
        }
        await serveAsset(res, entryDir, relative);
        return;
      }
      if (pathname.startsWith(FONTS_PREFIX)) {
        await serveAsset(res, resolve(assetPath("fonts")), pathname.slice(FONTS_PREFIX.length));
        return;
      }
      if (pathname.startsWith(AUDIO_PREFIX)) {
        // Só a chave do mix (sha256): nada de caminho vindo da URL.
        const name = pathname.slice(AUDIO_PREFIX.length);
        if (!AUDIO_NAME.test(name)) {
          send(res, 404, "não encontrado\n", "text/plain; charset=utf-8");
          return;
        }
        await serveAsset(res, audioCacheDir, name);
        return;
      }
      if (pathname === "/api/transcribe/models") {
        sendJson(res, 200, { models: await discoverCachedModels(options.modelCacheDir) });
        return;
      }
      if (pathname === "/favicon.ico") {
        res.writeHead(204).end();
        return;
      }
      if (pathname === "/speed-math.js") {
        const functions = [sourceTimeAt, timelineTimeAt, clipSourceTimeAt, clipTimelineTimeAt, speedAt];
        send(res, 200, functions.map(fn => `export const ${fn.name} = ${fn.toString()};`).join("\n"), "text/javascript; charset=utf-8");
        return;
      }
      if (Object.hasOwn(STUDIO_FILES, pathname)) {
        await serveStatic(res, pathname);
        return;
      }
      send(res, 404, "não encontrado\n", "text/plain; charset=utf-8");
      return;
    }

    if (method === "POST") {
      const inspectionCancel = /^\/api\/generation-inspections\/([0-9a-f-]+)\/cancel$/.exec(pathname);
      if (inspectionCancel) {
        if (!generationInspections.list().some(job => job.id === inspectionCancel[1])) throw new ReplyError(404, "E_GENERATION_MISSING", "Inspeção não encontrada.");
        await generationInspections.cancel(inspectionCancel[1]!);
        sendJson(res, 200, { ok: true });
        return;
      }
      const inspectionStart = /^\/api\/generation\/([0-9a-f-]+)\/inspect$/.exec(pathname);
      if (inspectionStart) {
        if (!generation.list().some(job => job.id === inspectionStart[1] && job.status === "done")) throw new ReplyError(404, "E_GENERATION_MISSING", "Geração concluída não encontrada.");
        const body = objectBody(await bodyJson(req));
        const values = objectBody(body.variables ?? {});
        if (Object.values(values).some(value => typeof value !== "string")) throw new ReplyError(400, "E_BODY_INVALID", "Os valores das variáveis devem ser textos.");
        let source: string;
        try { source = applyVariables(await generation.html(inspectionStart[1]!), values as Record<string, string>).html; }
        catch (error) { if (error instanceof VariableError) throw new ReplyError(400, error.code, error.message); throw error; }
        const composition = await validatedTree(source, "A composição gerada é inválida.");
        for (const { clip } of flattenClips(composition.clips)) {
          if (!clip.mediaSrc) continue;
          const file = subCompositionPath(clip.mediaSrc);
          if (!file) throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "A composição gerada usa mídia fora do projeto.");
          await safeProjectFile(file);
          if (!(await statIfExists(file))?.isFile()) throw new ReplyError(400, "E_MEDIA_MISSING", `Mídia não encontrada: ${clip.mediaSrc}`);
        }
        sendJson(res, 202, { id: generationInspections.start(inspectionStart[1]!, source) });
        return;
      }
      const generationVariants = /^\/api\/generation\/([0-9a-f-]+)\/variants$/.exec(pathname);
      if (generationVariants) {
        if (!generation.list().some(job => job.id === generationVariants[1] && job.status === "done")) throw new ReplyError(404, "E_GENERATION_MISSING", "Geração concluída não encontrada.");
        const body = objectBody(await bodyJson(req));
        if (!Array.isArray(body.sets) || body.sets.length < 1 || body.sets.length > 8) throw new ReplyError(400, "E_BODY_INVALID", "Informe entre uma e oito variantes.");
        const source = await generation.html(generationVariants[1]!);
        const sets = body.sets.map((set: unknown) => {
          const values = objectBody(set);
          if (Object.values(values).some(value => typeof value !== "string")) throw new ReplyError(400, "E_BODY_INVALID", "Os valores das variáveis devem ser textos.");
          try { applyVariables(source, values as Record<string, string>); }
          catch (error) { if (error instanceof VariableError) throw new ReplyError(400, error.code, error.message); throw error; }
          return values as Record<string, string>;
        });
        sendJson(res, 201, { ids: generation.createVariants(source, sets) });
        return;
      }
      const generationAction = /^\/api\/generation\/([0-9a-f-]+)\/(preview|apply)$/.exec(pathname);
      if (generationAction) {
        const body = objectBody(await bodyJson(req));
        const action = generationAction[2];
        if (!generation.list().some(job => job.id === generationAction[1] && job.status === "done")) {
          throw new ReplyError(404, "E_GENERATION_MISSING", "Geração concluída não encontrada.");
        }
        const values = objectBody(body.variables ?? {});
        if (Object.values(values).some(value => typeof value !== "string")) throw new ReplyError(400, "E_BODY_INVALID", "Os valores das variáveis devem ser textos.");
        let html: string;
        try { html = applyVariables(await generation.html(generationAction[1]!), values as Record<string, string>).html; }
        catch (error) {
          if (error instanceof VariableError) throw new ReplyError(400, error.code, error.message);
          throw error;
        }
        if (action === "preview") {
          const compiled = await compileComposition({ entryHtml: html, entryDir, entryPath });
          if (!compiled.composition.ok) throw new ReplyError(400, "E_CONTRACT_INVALID", "A composição gerada é inválida.", compiled.composition.diagnostics);
          for (const { clip } of flattenClips(compiled.composition.clips)) {
            if (!clip.mediaSrc) continue;
            const file = subCompositionPath(clip.mediaSrc);
            if (!file) throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "A composição gerada usa mídia fora do projeto.");
            await safeProjectFile(file);
            if (!(await statIfExists(file))?.isFile()) throw new ReplyError(400, "E_MEDIA_MISSING", `Mídia não encontrada: ${clip.mediaSrc}`);
          }
          const activePreviewProxies = await proxies.snapshot();
          const prepared = await prepare({
            entry: entryPath, signal: previewLifetime.signal,
            readSource: file => file === entryPath ? Promise.resolve(html) : readLocked(file, "utf8"),
            previewProxyFor: file => activePreviewProxies.get(file),
            schedulePreviewProxyExtraction: runStudioPreviewExtraction,
          });
          if (prepared.mediaDir && prepared.manifest) generationMedia.set(generationAction[1]!, {
            root: prepared.mediaDir, dirs: new Set(prepared.manifest.clips.map(clip => clip.dir)),
          });
          const audio = await previewAudioConfig(prepared);
          const mediaPrefix = `/__ff_generation_media/${generationAction[1]}/`;
          const result = injectEngine(prepared.compiledHtml, {
            manifest: prepared.manifest, fontsBase: FONTS_PREFIX.slice(0, -1), ...(audio ? { audio } : {}),
            preview: { fps: prepared.fps, frames: prepared.totalFrames, id: prepared.composition.id, reload: false, autoplay: false },
          }).replaceAll("/__ff_media/", mediaPrefix).replace(/<head[^>]*>/i, head => `${head}<base href="${SITE_PREFIX}">`);
          sendJson(res, 200, { html: result });
          return;
        }
        await serial(async () => {
          const before = await readLocked(entryPath, "utf8");
          if (body.revision !== sourceRevision(before)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
          const composition = await validatedTree(html, "A composição gerada é inválida.");
          for (const { clip } of flattenClips(composition.clips)) {
            if (!clip.mediaSrc) continue;
            const file = subCompositionPath(clip.mediaSrc);
            if (!file) throw new ReplyError(400, "E_MEDIA_UNSUPPORTED", "A composição gerada usa mídia fora do projeto.");
            await safeProjectFile(file);
            if (!(await statIfExists(file))?.isFile()) throw new ReplyError(400, "E_MEDIA_MISSING", `Mídia não encontrada: ${clip.mediaSrc}`);
          }
          if (await readLocked(entryPath, "utf8") !== before) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou durante a aplicação.");
          await commit("aplicar geração", before, html, entryPath, true);
          sendJson(res, 200, { ok: true, history: history.state(), revision: sourceRevision(html) });
        });
        return;
      }
      if (pathname === "/api/generation") {
        const body = objectBody(await bodyJson(req));
        if (typeof body.request !== "string" || !body.request.trim() || body.request.length > 4000 ||
            (body.format !== "16:9" && body.format !== "9:16" && body.format !== "1:1") ||
            (body.duration !== undefined && (typeof body.duration !== "number" || !Number.isFinite(body.duration) || body.duration <= 0)) ||
            (body.count !== undefined && (typeof body.count !== "number" || !Number.isInteger(body.count) || body.count < 1 || body.count > 8))) {
          throw new ReplyError(400, "E_BODY_INVALID", "Informe o pedido, o formato e uma duração válida.");
        }
        const ids = Array.from({ length: (body.count as number | undefined) ?? 1 }, () =>
          generation.start({ request: body.request as string, format: outputFormat(body.format as "16:9" | "9:16" | "1:1"), durationSeconds: body.duration as number | undefined }));
        sendJson(res, 202, { id: ids[0], ids });
        return;
      }
      const generationCancel = /^\/api\/generation\/([0-9a-f-]+)\/cancel$/.exec(pathname);
      if (generationCancel) {
        if (!generation.list().some(job => job.id === generationCancel[1])) throw new ReplyError(404, "E_GENERATION_MISSING", "Geração não encontrada.");
        await generation.cancel(generationCancel[1]!);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (pathname === "/api/library/proxy") {
        await updateLibraryProxy(req, res);
        return;
      }
      if (pathname === "/api/color-luts") {
        await serial(async () => {
          const name = url.searchParams.get("name") ?? "";
          if (extname(name).toLowerCase() !== ".cube") throw new ReplyError(400, "E_VIDEO_GRADE_INVALID", "Selecione um arquivo .cube.");
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            const bytes = Buffer.from(chunk);
            size += bytes.length;
            if (size > MAX_CUBE_BYTES) throw new ReplyError(413, "E_BODY_TOO_LARGE", "A LUT excede 24 MiB.");
            chunks.push(bytes);
          }
          const contents = Buffer.concat(chunks);
          try { parseCubeLut(new TextDecoder("utf-8", { fatal: true }).decode(contents)); }
          catch (error) { throw new ReplyError(400, "E_VIDEO_GRADE_INVALID", (error as Error).message); }
          await safeProjectFile(join(entryDir, "assets"));
          await safeProjectFile(join(entryDir, "assets", "luts"));
          const stored = await storeMedia((async function* () { yield contents; })(), entryDir, name, "assets/luts");
          sendJson(res, 200, { src: stored.src });
        });
        return;
      }
      if (pathname === "/api/transcribe") {
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableFinished) controller.abort(); };
        res.on("close", disconnected);
        if (res.destroyed) disconnected();
        try {
        const body = objectBody(await bodyJson(req));
        const { clipId, provider, language, modelId } = body;
        if (modelId !== undefined && (provider !== "faster-whisper" || !isModelId(modelId))) throw new ReplyError(400, "E_TRANSCRIBE_MODEL", "Modelo local inválido.");
        const modelPath = modelId === undefined ? undefined : await resolveCachedModel(modelId as import("./studio-models.ts").ModelId, options.modelCacheDir);
        if (modelId !== undefined && !modelPath) throw new ReplyError(400, "E_TRANSCRIBE_MODEL", "Modelo local indisponível.");
        if (typeof clipId !== "string" || !clipId || (!["local", "faster-whisper", "groq", "openai-compatible"].includes(provider as string)) || (language !== undefined && (typeof language !== "string" || !/^[a-zA-Z-]{2,20}$/.test(language)))) {
          throw new ReplyError(400, "E_TRANSCRIBE_INPUT", "Selecione um clip, provedor e idioma válidos.");
        }
        const transcriptionSource = await readLocked(entryPath, "utf8");
        const composition = loadComposition(transcriptionSource);
        const clip = flattenClips(composition.clips).find((item) => item.clip.id === clipId)?.clip;
        if (!clip) throw new ReplyError(404, "E_CLIP_NOT_FOUND", "Clip não encontrado.");
        if (clip.reversePlayback) throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "Coloque a fala na ordem normal antes de transcrever.");
        const src = clip.mediaSrc;
        if (!src || !clip.hasAudio || isAbsolute(src) || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.split(/[\\/]/).some((part) => part.startsWith("."))) {
          throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "Selecione áudio ou vídeo local dentro do projeto.");
        }
        const file = inside(entryDir, src);
        let realFile: string;
        let realRoot: string;
        try {
          if (!file) throw new Error("fora do projeto");
          [realRoot, realFile] = await Promise.all([realpath(entryDir), realpath(file)]);
          if (!inside(realRoot, relative(realRoot, realFile)) || !(await stat(realFile)).isFile()) throw new Error("fora do projeto");
        } catch {
          throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "Arquivo de mídia inacessível ou fora do projeto.");
        }
        const mediaHash = await hashMedia(realFile, controller.signal);
        try {
          controller.signal.throwIfAborted();
          const config = await studioTranscribeConfig(provider as "local" | "faster-whisper" | "groq" | "openai-compatible");
          if (modelPath && config.fasterWhisper) config.fasterWhisper.modelPath = modelPath;
          const transcriber = await (options.transcribeProvider ?? resolveProvider)({ provider: provider as "local" | "faster-whisper" | "groq" | "openai-compatible", ...(language ? { language: language as string } : {}), ...config, ...(provider === "local" ? { ffmpeg: (await ffmpegPair()).ffmpeg } : {}) });
          if (clip.start === undefined || clip.end === undefined || !Number.isFinite(clip.start) || !Number.isFinite(clip.end) || !Number.isFinite(clip.offset) || clip.offset < 0 || !Number.isFinite(clip.playbackRate) || clip.playbackRate <= 0 || !Number.isFinite(clip.end - clip.start) || clip.end <= clip.start || !Number.isFinite((clip.end - clip.start) * clip.playbackRate)) throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "O intervalo do clip não está resolvido ou é inválido.");
          const offset = clip.offset;
          const duration = clipSourceTimeAt(clip.end - clip.start, clip.playbackRate, clip.speedCurve);
          controller.signal.throwIfAborted();
          const mediaDuration = options.transcribeMeasure
            ? await options.transcribeMeasure(realFile, controller.signal)
            : (await measureMedia(await ffprobePath(), realFile, "audio", controller.signal)).duration;
          if (!Number.isFinite(mediaDuration) || mediaDuration <= 0 || offset + duration > mediaDuration + 0.001)
            throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "O intervalo selecionado ultrapassa a duração da mídia ou não contém áudio.");
          controller.signal.throwIfAborted();
          let result: Awaited<ReturnType<typeof transcriber.transcribe>> | undefined;
          const extract = options.transcribeExtract ?? (async (source, start, length, signal, run) => {
            const dir = await mkdtemp(join(tmpdir(), "frankframes-transcribe-"));
            let failure: unknown;
            try {
              signal.throwIfAborted();
              const output = join(dir, "clip.wav");
              await promisify(execFile)((await ffmpegPair()).ffmpeg, ["-nostdin", "-v", "error", "-ss", String(start), "-i", source, "-t", String(length), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-y", output], { signal });
              signal.throwIfAborted();
              if ((await stat(output)).size < Math.max(79, length * 32000 - 320)) throw new ReplyError(400, "E_TRANSCRIBE_SOURCE", "O intervalo selecionado não contém áudio.");
              await run(output);
            } catch (error) { failure = error; throw error; }
            finally {
              try { await rm(dir, { recursive: true, force: true }); }
              catch (error) { if (failure !== undefined) throw new AggregateError([failure, error], "Falha na transcrição e na remoção do temporário.", { cause: failure }); throw error; }
            }
          });
          const partLimit = provider === "groq" || provider === "openai-compatible" ? 600 : duration;
          const parts: Array<{ start: number; end: number; result: NonNullable<typeof result> }> = [];
          const uncertainWords: Word[] = [];
          const overlap = partLimit === 600 ? 2 : 0;
          for (let elapsed = 0; elapsed < duration;) {
            const length = Math.min(partLimit, duration - elapsed);
            const partOffset = offset + elapsed;
            if (!Number.isFinite(partOffset) || partOffset + length <= partOffset) throw new Error("Intervalo de transcrição inválido.");
            await extract(realFile, partOffset, length, controller.signal, async file => {
              const transcribe = () => transcriber.transcribe(file, { language: language as string | undefined, signal: controller.signal });
              let part = await (provider === "faster-whisper" || provider === "local" ? runStudioPrimary(transcribe, controller.signal) : transcribe());
              controller.signal.throwIfAborted();
              const last = part.words?.at(-1);
              if (elapsed+length>=duration && last && Number.isFinite(last.start) && Number.isFinite(last.end) && last.start>=0 && last.start<length && last.end>length && last.end<=length+1) {
                const bounded = {...last,end:length};
                part = {...part,words:[...part.words!.slice(0,-1),bounded]};
                uncertainWords.push({...bounded,start:bounded.start+partOffset,end:bounded.end+partOffset});
              }
              for (const item of [...part.segments, ...(part.words ?? [])]) {
                if (!Number.isFinite(item.start) || !Number.isFinite(item.end) || item.start < 0 || item.end < item.start || item.end > length || !Number.isFinite(item.end + partOffset)) throw hintedError(502, "E_TRANSCRIBE_TIMING", "O provedor retornou tempos fora do trecho enviado.", "Amplie o trecho de áudio ou tente outro provedor; revise os tempos antes de aplicar cortes ou legendas.");
              }
              if (part.words?.some(word => word.end <= word.start)) throw hintedError(502, "E_TRANSCRIBE_TIMING", "O provedor retornou uma palavra sem duração válida.", "Amplie o trecho de áudio ou tente outro provedor; revise os tempos antes de aplicar cortes ou legendas.");
              if (part.words?.length && part.segments.length) {
                const tokens = (text: string) => text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
                if (tokens(part.words.map(w => w.word).join(" ")) !== tokens(part.segments.map(s => s.text).join(" ")))
                  throw new ReplyError(502, "E_TRANSCRIBE_OVERLAP", "Palavras incompletas em relação aos segmentos; transcreva novamente.");
              }
              const segments = part.segments.map(segment => ({ ...segment, start: segment.start + partOffset, end: segment.end + partOffset }));
              const words = part.words?.map(word => ({ ...word, start: word.start + partOffset, end: word.end + partOffset }));
              parts.push({ start: partOffset, end: partOffset + length, result: { ...part, segments, words } });
            });
            if (elapsed + length >= duration) break;
            elapsed += length - overlap;
          }
          if (parts.length === 1) result = parts[0]!.result;
          else if (parts.length > 1) {
            const mixed = parts.some(p => !p.result.words?.length && (p.result.segments.length > 0 || p.result.text.trim()));
            const segments: NonNullable<typeof result>["segments"] = [];
            const words: NonNullable<NonNullable<typeof result>["words"]> = [];
            const normalize = (text: string) => text.trim().toLocaleLowerCase().replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
            const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
            for (let i = 0; i < parts.length; i++) {
              const part = parts[i]!;
              if (part.result.text.trim() && !part.result.words?.length && !part.result.segments.length)
                throw new ReplyError(502, "E_TRANSCRIBE_OVERLAP", "Parte da transcrição não contém tempos; não é possível unir os resultados com segurança.");
              const current = part.result.words?.length
                ? part.result.words.map(w => ({ start: w.start, end: w.end, text: w.word, word: true }))
                : part.result.segments.map(s => ({ ...s, word: false }));
              const previous = i ? parts[i - 1]!.result : undefined;
              const candidates = previous?.words?.length
                ? previous.words.map(w => ({ start: w.start, end: w.end, text: w.word, word: true }))
                : (previous?.segments ?? []).map(s => ({ ...s, word: false }));
              const consumed = new Set<number>();
              for (const item of current) {
                const intersecting = candidates.map((other, index) => ({ other, index })).filter(({ other }) => overlaps(item, other) || (item.word && other.word && Math.abs(item.start - other.start) < 0.5));
                if (intersecting.some(({ other }) => item.word !== other.word || normalize(item.text) !== normalize(other.text)))
                  throw new ReplyError(502, "E_TRANSCRIBE_OVERLAP", "Partes com segmentos sobrepostos não podem ser unidas com segurança; transcreva trechos menores.");
                if (intersecting.some(({ other }) => !overlaps(item, other)))
                  throw new ReplyError(502, "E_TRANSCRIBE_OVERLAP", "Palavras próximas à fronteira são ambíguas; transcreva trechos menores.");
                const duplicate = intersecting.find(({ other, index }) => !consumed.has(index) && normalize(item.text) && normalize(item.text) === normalize(other.text));
                if (duplicate) { consumed.add(duplicate.index); continue; }
                segments.push({ start: item.start, end: item.end, text: item.text });
                if (item.word) words.push({ start: item.start, end: item.end, word: item.text });
              }
            }
            segments.sort((a, b) => a.start - b.start);
            words.sort((a, b) => a.start - b.start);
            result = { provider: parts[0]!.result.provider, text: segments.map(s => s.text.trim()).filter(Boolean).join(" "), segments, words: mixed ? [] : words };
          }
          if (!result) throw new Error("Extrator não produziu transcrição.");
          controller.signal.throwIfAborted();
          if (await realpath(file!) !== realFile || await hashMedia(realFile, controller.signal) !== mediaHash) throw new ReplyError(409, "E_SOURCE_STALE", "A origem mudou durante a transcrição.");
          controller.signal.throwIfAborted();
          const token = crypto.randomUUID();
          const revision = sourceRevision(transcriptionSource);
          const canTranslate = typeof transcriber.translate === "function";
          savePending(token, { clipId, revision, file: realFile, sourcePath: file!, mediaHash, provider: provider as Pending["provider"], canTranslate,
            segments: result.segments, words: result.words ?? [], ...(uncertainWords.length ? {uncertainWords} : {}) });
          sendJson(res, 200, { clipId, ...result, words: result.words ?? [], token, revision, canTranslate,
            ...(uncertainWords.length ? {warnings:["O fim da última palavra ultrapassou o áudio enviado. A legenda termina no limite do trecho; amplie e transcreva novamente antes de cortar essa palavra."]} : {}) });
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof ReplyError) throw error;
          if (provider === "faster-whisper") throw hintedError(502, "E_TRANSCRIBE_PROVIDER", "Não foi possível transcrever com Faster Whisper.", "Selecione um modelo instalado e confira Python com faster-whisper, GPU NVIDIA e bibliotecas cuBLAS/cuDNN compatíveis. Se necessário configure FRANKFRAMES_FASTER_WHISPER_PYTHON, FRANKFRAMES_FASTER_WHISPER_MODEL e FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS no servidor.");
          if (error instanceof TranscribeError && error.code === "E_WHISPER_MISSING") throw hintedError(502, "E_WHISPER_MISSING", "Executável do Whisper local não encontrado.", "Configure FRANKFRAMES_WHISPER_BIN com o executável. O comando de modelos baixa apenas o modelo, não o executável.");
          throw hintedError(502, "E_TRANSCRIBE_PROVIDER", "Não foi possível transcrever com o provedor selecionado.", "Confira a configuração, as credenciais e o arquivo de mídia; para uso local, instale o modelo previamente.");
        }
        return;
        } finally { res.off("close", disconnected); }
      }
      if (pathname === "/api/transcribe/review" || pathname === "/api/transcribe/cuts") {
        if (pathname === "/api/transcribe/cuts") await serial(() => reviewTranscription(req, res, true));
        else await reviewTranscription(req, res, false);
        return;
      }
      if (pathname === "/api/transcribe/apply") {
        await applyStudioTranscription(req, res);
        return;
      }
      if (pathname === "/api/reframe/swap") {
        await serial(() => swapFaces(req, res));
        return;
      }
      if (pathname === "/api/motion/copy") {
        await serial(async () => {
          const { from, to, revision: expected } = objectBody(await bodyJson(req));
          if (typeof from !== "string" || typeof to !== "string" || typeof expected !== "string") {
            throw new ReplyError(400, "E_BODY_INVALID", "Informe os clips de origem e destino e a revisão.");
          }
          const source = await readLocked(entryPath, "utf8");
          if (expected !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
          let next: string;
          try { next = copyClipMotion(source, from, to); }
          catch (error) {
            if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
            throw error;
          }
          await validatedTree(next, "O movimento é incompatível com o clip de destino.");
          if (next !== source) await commit(`copiar movimento para ${to}`, source, next);
          sendJson(res, 200, { ok: true, history: history.state() });
        });
        return;
      }
      if (pathname === "/api/reframe/analyze") {
        await analyzeReframe(req, res);
        return;
      }
      if (pathname === "/api/reframe/apply") {
        await serial(() => applyReframe(req, res));
        return;
      }
      if (pathname === "/api/instances/color" || pathname === "/api/instances/property") {
        await serial(async () => {
          const body = objectBody(await bodyJson(req));
          const property = pathname.endsWith("/color") ? "color" : body.property;
          const value = pathname.endsWith("/color") ? body.color : body.value;
          const valid = (value === null && ["color", "background-color", "font-size", "opacity"].includes(property as string)) || typeof value === "string" && (property === "color" || property === "background-color" ? /^#[0-9a-fA-F]{6}$/.test(value) : property === "font-size" ? /^(?:\d+(?:\.\d+)?|\.\d+)px$/.test(value) && Number.parseFloat(value) > 0 && Number.parseFloat(value) <= 1000 : property === "opacity" ? /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value) : false);
          if (typeof body.instanceId !== "string" || !valid || typeof body.revision !== "string" || typeof body.instanceRevision !== "string") throw new ReplyError(400, "E_BODY_INVALID", "Informe instância, propriedade, valor válido e revisões.");
          const source = await readLocked(entryPath, "utf8");
          if (body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
          const payload = await compositionPayload() as { instanceRevision: string; instances: Array<{ instanceId: string; origin: string }> };
          if (payload.instanceRevision !== body.instanceRevision) throw new ReplyError(409, "E_SOURCE_STALE", "A árvore ou suas fontes mudaram; recarregue.");
          if (!payload.instances.some(item => item.instanceId === body.instanceId && item.origin !== relative(entryDir, entryPath).replaceAll("\\", "/"))) throw new ReplyError(400, "E_INSTANCE_INVALID", "Instância de subcomposição não encontrada.");
          const host = loadComposition(source).clips.find(clip => encodeURIComponent(clip.id) === (body.instanceId as string).split("/")[0]);
          if (host && protectedTracks(source).has(clipTrackKey(host))) throw lockedTrackError();
          const key = Buffer.from(body.instanceId).toString("base64url");
          const marker = `ff-instance-${property}-${key}`;
          const pattern = new RegExp(`<style data-${marker}>[^<]*</style>`, "g");
          if (value === null && !source.match(pattern)) {
            sendJson(res, 200, { ok: true, revision: sourceRevision(source), instanceRevision: payload.instanceRevision, history: history.state() });
            return;
          }
          const cssId = body.instanceId.replace(/[\\"<>\x00-\x1f\x7f]/g, char => `\\${char.codePointAt(0)!.toString(16)} `);
          const rule = value === null ? "" : `<style data-${marker}>[data-ff-public-instance-id="${cssId}"]{${property}:${(value as string).toLowerCase()}}</style>`;
          const next = source.replace(pattern, "") + "\n" + rule + "\n";
          await validatedTree(next, "A edição deixaria a composição inválida.");
          if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
          const currentTree = await compositionPayload(sourceRevision(next)) as { instanceRevision: string; nextInstanceRevision: string };
          if (currentTree.instanceRevision !== body.instanceRevision) throw new ReplyError(409, "E_SOURCE_STALE", "A árvore ou suas fontes mudaram; recarregue.");
          await commit("propriedade da instância", source, next);
          sendJson(res, 200, { ok: true, revision: sourceRevision(next), instanceRevision: currentTree.nextInstanceRevision, history: history.state() });
        });
        return;
      }
      if (pathname === "/api/layers") {
        await serial(() => patchLayer(req, res));
        return;
      }
      if (pathname === "/api/layers/duplicate") {
        await serial(() => separateBackground(req, res, true));
        return;
      }
      if (pathname === "/api/layers/separate-background") {
        await serial(() => separateBackground(req, res));
        return;
      }
      if (pathname === "/api/tracks/lock") {
        await serial(() => updateTrackLock(req, res));
        return;
      }
      if (pathname === "/api/clips/link" || pathname === "/api/clips/unlink") {
        await serial(() => editLinks(pathname.endsWith("/unlink") ? "unlink" : "link", req, res));
        return;
      }
      if (pathname === "/api/clips/fade-track") {
        await serial(() => fadeTrack(req, res));
        return;
      }
      if (pathname === "/api/clips/close-gap") {
        await serial(() => moveBatch(req, res, true));
        return;
      }
      if (pathname === "/api/clips/adjust-timeline") {
        await serial(() => adjustTimelineRequest(req, res));
        return;
      }
      if (pathname === "/api/clips/move-batch") {
        await serial(() => moveBatch(req, res));
        return;
      }
      if (pathname === "/api/clips/delete-batch" || pathname === "/api/clips/delete-ripple") {
        await serial(() => removeBatch(req, res, pathname.endsWith("/delete-ripple")));
        return;
      }
      if (pathname === "/api/clipboard/paste") { await serial(() => snapshotPaste(req, res)); return; }
      const snapshotMatch = /^\/api\/clipboard\/([^/]+)\/copy$/.exec(pathname);
      if (snapshotMatch) { await serial(() => snapshotCopy(snapshotMatch[1]!, req, res)); return; }
      if (pathname.startsWith("/api/clips/")) {
        const rest = pathname.slice("/api/clips/".length);
        const overlayRoute = /^([^/]+)\/video-overlay$/.exec(rest);
        if (overlayRoute) {
          await serial(async () => {
            const clipId = overlayRoute[1]!;
            const { overlay, revision } = objectBody(await bodyJson(req));
            const parsed = overlay === null ? null : parseVideoOverlay(overlay);
            if (parsed === undefined || typeof revision !== "string") throw new ReplyError(400, "E_VIDEO_OVERLAY_INVALID", "Confira posição, tamanho, opacidade e limites da máscara.");
            const source = await readLocked(entryPath, "utf8");
            if (sourceRevision(source) !== revision) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
            const clip = loadComposition(source).clips.find(item => item.id === clipId);
            if (clip?.tag !== "video" || !clip.mediaSrc || !explicitClipIds(source).has(clipId)) throw new ReplyError(400, "E_VIDEO_OVERLAY_INVALID", "Selecione um vídeo da composição com ID explícito.");
            const next = applyPatches(source, [{ clipId, attributes: { "data-video-overlay": parsed === null ? null : JSON.stringify(parsed) }, singleQuoted: ["data-video-overlay"] }]);
            await validatedTree(next, "A sobreposição deixaria a composição inválida.");
            if (next !== source) await commit(`sobreposição de ${clipId}`, source, next);
            sendJson(res, 200, { ok: true, history: history.state() });
          });
          return;
        }
        const correction = /^([^/]+)\/color-grade$/.exec(rest);
        if (correction) {
          await serial(async () => {
            const clipId = correction[1]!;
            const { revision, grade } = objectBody(await bodyJson(req));
            const parsed = grade === null ? null : parseVideoGrade(grade);
            if (parsed === undefined || typeof revision !== "string") throw new ReplyError(400, "E_VIDEO_GRADE_INVALID", "Confira os controles de cor e a revisão da composição.");
            const source = await readLocked(entryPath, "utf8");
            if (sourceRevision(source) !== revision) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
            const clip = loadComposition(source).clips.find(item => item.id === clipId);
            if (clip?.tag !== "video" || !clip.mediaSrc || !explicitClipIds(source).has(clipId)) throw new ReplyError(400, "E_VIDEO_GRADE_INVALID", "Selecione um vídeo da composição com ID explícito.");
            if (parsed?.lut && videoGradeActive(parsed) && (parsed.lut.strength ?? 1) > 0) {
              try { await readProjectCube(entryDir, parsed.lut.src); }
              catch (error) { throw new ReplyError(400, "E_VIDEO_GRADE_SOURCE", (error as Error).message); }
            }
            const next = applyPatches(source, [{ clipId, attributes: { "data-video-grade": parsed === null ? null : JSON.stringify(parsed) }, singleQuoted: ["data-video-grade"] }]);
            await validatedTree(next, "O ajuste de cor deixaria a composição inválida.");
            if (next !== source) await commit(`cor de ${clipId}`, source, next);
            sendJson(res, 200, { ok: true, history: history.state() });
          });
          return;
        }
        const extractMatch = /^([^/]+)\/extract-audio$/.exec(rest);
        if (extractMatch !== null) {
          await serial(() => extractAudio(extractMatch[1]!, req, res));
          return;
        }
        const direction = /^([^/]+)\/direction$/.exec(rest);
        if (direction !== null) {
          await serial(async () => {
            const clipId = direction[1]!;
            const body = objectBody(await bodyJson(req));
            if (typeof body.reverse !== "boolean" || typeof body.revision !== "string") {
              throw new ReplyError(400, "E_BODY_INVALID", "Informe o sentido da reprodução e a revisão.");
            }
            const source = await readLocked(entryPath, "utf8");
            if (body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
            try {
              const next = setPlaybackDirection(source, clipId, body.reverse);
              await validatedTree(next, "O sentido da reprodução deixaria a composição inválida.");
              if (next !== source) await commit(body.reverse ? `inverter ${clipId}` : `restaurar direção de ${clipId}`, source, next);
              sendJson(res, 200, { ok: true, history: history.state() });
            } catch (error) {
              if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
              throw error;
            }
          });
          return;
        }
        const speed = /^([^/]+)\/speed-curve$/.exec(rest);
        if (speed !== null) {
          await serial(async () => {
            const clipId = speed[1]!;
            const body = objectBody(await bodyJson(req));
            if (!(body.points === null || Array.isArray(body.points)) || typeof body.revision !== "string") {
              throw new ReplyError(400, "E_BODY_INVALID", "Informe os pontos da curva e a revisão.");
            }
            const source = await readLocked(entryPath, "utf8");
            if (body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
            try {
              const next = setSpeedCurve(source, clipId, body.points);
              if (next !== source) {
                const comp = loadComposition(next);
                const groups = clipLinkGroups(next);
                const linked = groups.get(clipId);
                for (const clip of comp.clips.filter(clip => clip.id === clipId || (linked && groups.get(clip.id) === linked))) {
                  const file = clip.mediaSrc && subCompositionPath(clip.mediaSrc);
                  if (!file) throw new ReplyError(400, "E_MEDIA_PROBE", "A fonte deve estar dentro da pasta do projeto.");
                  await safeProjectFile(file);
                  const kind = clip.tag === "video" ? "video" : "audio";
                  let duration: number;
                  try {
                    duration = options.measureLibraryMedia ? await options.measureLibraryMedia(file, kind) : (await measureMedia(await ffprobePath(), file, kind)).duration;
                  } catch (error) { throw new ReplyError(400, "E_MEDIA_PROBE", `Não foi possível medir a fonte de "${clip.id}": ${(error as Error).message}`); }
                  const needed = clip.offset + clipSourceTimeAt(clip.authoredDuration!, clip.playbackRate, clip.speedCurve);
                  if (!Number.isFinite(duration) || needed > duration + 0.001) throw new ReplyError(400, "E_MEDIA_TOO_SHORT", `A curva alcança ${needed.toFixed(3)} s na fonte de "${clip.id}", que tem ${duration.toFixed(3)} s.`);
                }
                await validatedTree(next, "A curva deixaria a composição inválida.");
                if (await readLocked(entryPath, "utf8") !== source) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
                await commit(body.points === null ? `remover curva de ${clipId}` : `curva de velocidade de ${clipId}`, source, next);
              }
              sendJson(res, 200, { ok: true, history: history.state() });
            } catch (error) {
              if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
              throw error;
            }
          });
          return;
        }
        const freezeMatch = /^([^/]+)\/freeze$/.exec(rest);
        if (freezeMatch !== null) {
          await serial(async () => {
            const clipId = freezeMatch[1]!;
            const body = objectBody(await bodyJson(req));
            const frame = numeric(body, "frame");
            const count = numeric(body, "count");
            const source = await readLocked(entryPath, "utf8");
            if (body.revision !== sourceRevision(source)) throw new ReplyError(409, "E_SOURCE_STALE", "A composição mudou; recarregue.");
            try {
              const root = loadComposition(source);
              const frameSeconds = root.fps.den / root.fps.num;
              const at = frame * frameSeconds;
              const hostIds = await captionHostIds(root.clips);
              const retimed = new Set<string>();
              const captionFiles = new Map<string, string>();
              const changes: Array<{ path: string; before: string; after: string }> = [];
              for (const host of root.clips) {
                if (!hostIds.has(host.id) || host.start === undefined || host.end === undefined ||
                    at <= host.start + 2e-6 || at >= host.end - 2e-6) continue;
                if (host.offset !== 0 || host.playbackRate !== 1 || root.motion[host.id]) {
                  throw new ReplyError(400, "E_SPLIT_UNSUPPORTED", "A pausa atravessa uma faixa de legendas com janela ou animação personalizada.");
                }
                const { file, html } = await captionsFile(host.id, root);
                await exclusiveCaption(source, file);
                const after = insertCaptionPause(html, at - host.start, count * frameSeconds);
                if (after !== html) {
                  captionFiles.set(file, after);
                  changes.push({ path: relative(entryDir, file).replaceAll("\\", "/"), before: html, after });
                }
                retimed.add(host.id);
              }
              const result = insertFreezeFrame(source, clipId, frame, count, () => `pausa-${crypto.randomUUID()}`, retimed);
              const label = `congelar quadro de ${clipId}`;
              await validatedTree(result.source, "A pausa deixaria a composição inválida.", captionFiles);
              if (changes.length > 0) {
                await protectTrackEdit(source, result.source, [...captionFiles.keys()]);
                await fileSerial(entryPath, async () => {
                  history.commit(label, { version: 1, changes: [{ path: entryName, before: source, after: result.source }, ...changes] });
                });
                subCompositionChanged();
              } else {
                await commit(label, source, result.source, entryPath, true);
              }
              sendJson(res, 200, { ok: true, freezeId: result.freezeId, resumeId: result.resumeId, history: history.state() });
            } catch (error) {
              if (error instanceof EditError) throw new ReplyError(400, error.code, error.message);
              throw error;
            }
          });
          return;
        }
        const splitMatch = /^([^/]+)\/split$/.exec(rest);
        if (splitMatch !== null) {
          await serial(() => split(splitMatch[1]!, req, res));
          return;
        }
        const copyMatch = /^([^/]+)\/(duplicate|paste)$/.exec(rest);
        if (copyMatch !== null) {
          await serial(() => copy(copyMatch[1]!, copyMatch[2] as "duplicate" | "paste", req, res));
          return;
        }
        const trimMatch = /^([^/]+)\/trim$/.exec(rest);
        if (trimMatch !== null) {
          await serial(() => trim(trimMatch[1]!, req, res));
          return;
        }
        const deleteMatch =/^([^/]+)\/delete$/.exec(rest);
        if (deleteMatch !== null) {
          await serial(() => remove(deleteMatch[1]!, req, res));
          return;
        }
        const transitionMatch = /^([^/]+)\/transition$/.exec(rest);
        if (transitionMatch !== null) {
          await serial(() => transition(transitionMatch[1]!, req, res));
          return;
        }
        const keyframesMatch = /^([^/]+)\/keyframes$/.exec(rest);
        if (keyframesMatch !== null) {
          await serial(() => keyframes(keyframesMatch[1]!, req, res));
          return;
        }
        if (rest === "" || rest.includes("/")) {
          send(res, 400, "clip inválido\n", "text/plain; charset=utf-8");
          return;
        }
        await serial(() => patchClip(rest, req, res));
        return;
      }
      const shadowMatch = /^\/api\/captions\/([^/]+)\/shadow$/.exec(pathname);
      if (req.method === "POST" && shadowMatch) { await serial(() => changePreset(shadowMatch[1]!, req, res, "shadow")); return; }
      const strokeMatch = /^\/api\/captions\/([^/]+)\/stroke$/.exec(pathname);
      if (req.method === "POST" && strokeMatch) { await serial(() => changePreset(strokeMatch[1]!, req, res, "stroke")); return; }
      const textAlignMatch = /^\/api\/captions\/([^/]+)\/text-align$/.exec(pathname);
      if (req.method === "POST" && textAlignMatch) { await serial(() => changePreset(textAlignMatch[1]!, req, res, "textAlign")); return; }
      const alignMatch = /^\/api\/captions\/([^/]+)\/align$/.exec(pathname);
      if (req.method === "POST" && alignMatch) { await serial(() => changePreset(alignMatch[1]!, req, res, "align")); return; }
      const backgroundMatch = /^\/api\/captions\/([^/]+)\/background$/.exec(pathname);
      if (req.method === "POST" && backgroundMatch) { await serial(() => changePreset(backgroundMatch[1]!, req, res, "background")); return; }
      const highlightMatch = /^\/api\/captions\/([^/]+)\/highlight$/.exec(pathname);
      if (req.method === "POST" && highlightMatch) { await serial(() => changePreset(highlightMatch[1]!, req, res, "highlight")); return; }
      const colorMatch = /^\/api\/captions\/([^/]+)\/color$/.exec(pathname);
      if (req.method === "POST" && colorMatch) { await serial(() => changePreset(colorMatch[1]!, req, res, "color")); return; }
      const fontMatch = /^\/api\/captions\/([^/]+)\/font$/.exec(pathname);
      if (req.method === "POST" && fontMatch) { await serial(() => changePreset(fontMatch[1]!, req, res, "font")); return; }
      const fontSizeMatch = /^\/api\/captions\/([^/]+)\/font-size$/.exec(pathname);
      if (req.method === "POST" && fontSizeMatch) { await serial(() => changePreset(fontSizeMatch[1]!, req, res, "fontSize")); return; }
      const positionMatch = /^\/api\/captions\/([^/]+)\/position$/.exec(pathname);
      if (positionMatch !== null) {
        await serial(() => changePreset(positionMatch[1]!, req, res, true));
        return;
      }
      const presetMatch = /^\/api\/captions\/([^/]+)\/preset$/.exec(pathname);
      if (presetMatch !== null) {
        await serial(() => changePreset(presetMatch[1]!, req, res));
        return;
      }
      const shiftMatch = /^\/api\/captions\/([^/]+)\/shift$/.exec(pathname);
      if (req.method === "POST" && shiftMatch) { await serial(() => shiftCaptionBatch(shiftMatch[1]!, req, res)); return; }
      const structureMatch = /^\/api\/captions\/([^/]+)\/structure$/.exec(pathname);
      if (structureMatch !== null) {
        await serial(() => restructureCaptions(structureMatch[1]!, req, res));
        return;
      }
      const batchMatch = /^\/api\/captions\/([^/]+)\/batch-text$/.exec(pathname);
      if (req.method === "POST" && batchMatch) { await serial(() => editCaptionBatch(batchMatch[1]!, req, res)); return; }
      const captionMatch = /^\/api\/captions\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (captionMatch !== null) {
        await serial(() => editCaption(captionMatch[1]!, captionMatch[2]!, req, res));
        return;
      }
      if (pathname === "/api/clips") {
        await serial(() => insertClip(req, res));
        return;
      }
      if (pathname === "/api/composition") {
        await serial(() => patchComposition(req, res));
        return;
      }
      if (pathname === "/api/blocks") {
        await serial(() => insertBlock(req, res));
        return;
      }
      if (pathname === "/api/library/relink") {
        await serial(() => relinkLibrary(req, res));
        return;
      }
      if (pathname === "/api/library/insert") {
        await serial(() => insertLibrary(req, res));
        return;
      }
      if (pathname === "/api/multicam/sync" || pathname === "/api/multicam/apply") {
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableFinished) controller.abort(); };
        res.once("close", disconnected);
        if (res.destroyed) disconnected();
        try {
          if (pathname.endsWith("/apply")) await serial(() => multicam(req, res, true, controller.signal));
          else await multicam(req, res, false, controller.signal);
        } finally { res.off("close", disconnected); }
        return;
      }
      if (pathname === "/api/media") {
        await serial(() => importMedia(url, req, res));
        return;
      }
      if (pathname === "/api/export/coverage") {
        const body = objectBody(await bodyJson(req));
        if (typeof body.revision !== "string") throw new ExportError(400, "E_BODY_INVALID", "Informe a revisão da composição.");
        if (body.sequence !== undefined && typeof body.sequence !== "string") throw new ExportError(400, "E_BODY_INVALID", "Informe a sequência válida.");
        const sequence = body.sequence === undefined ? undefined : (await exportSequences()).find(item => item.id === body.sequence);
        if (body.sequence !== undefined && sequence === undefined) throw new ExportError(404, "E_SEQUENCE_MISSING", "Sequência não encontrada no projeto.");
        const sourceEntry = sequence?.file ?? entryPath;
        await safeProjectFile(sourceEntry);
        const source = await readLocked(sourceEntry, "utf8");
        if (sourceRevision(source) !== body.revision) throw new ExportError(409, "E_EXPORT_STALE", "A composição mudou; atualize antes de verificar as fontes.");
        if (body.useSelection !== undefined && typeof body.useSelection !== "boolean") throw new ExportError(400, "E_BODY_INVALID", "Seleção inválida.");
        if (body.cover !== undefined && typeof body.cover !== "boolean") throw new ExportError(400, "E_BODY_INVALID", "Tipo de saída inválido.");
        if (body.useSelection === true && body.frameRange !== undefined) throw new ExportError(400, "E_BODY_INVALID", "Informe apenas um intervalo.");
        const coverageFrameRange = body.useSelection === true ? savedExportFrameRange(source) : exportFrameRange(body.frameRange);
        if (body.useSelection === true && coverageFrameRange === undefined) throw new ExportError(400, "E_BODY_INVALID", "A sequência não possui seleção salva.");
        const abort = new AbortController();
        const disconnected = () => { if (!res.writableFinished) abort.abort(); };
        res.on("close", disconnected);
        if (res.destroyed) disconnected();
        try {
          const warnings: string[] = [];
          await prepare({ entry: sourceEntry, layered: true, signal: abort.signal,
            ...(coverageFrameRange ? { coverageFrameRange } : {}),
            ...(body.cover === true ? { coverageOmitAudio: true } : {}),
            readSource: file => file === sourceEntry ? Promise.resolve(source) : readLocked(file, "utf8"),
            onWarning: warning => warnings.push(warning) });
          if (abort.signal.aborted) return;
          await safeProjectFile(sourceEntry);
          if (sourceRevision(await readLocked(sourceEntry, "utf8")) !== body.revision)
            throw new ExportError(409, "E_EXPORT_STALE", "A composição mudou durante a verificação das fontes.");
          sendJson(res, 200, { revision: body.revision, warnings });
        } catch (error) {
          if (errorCode(error) === "E_FRAME_RANGE") throw new ExportError(400, "E_FRAME_RANGE", (error as Error).message);
          throw error;
        } finally { res.off("close", disconnected); }
        return;
      }
      if (pathname === "/api/export/preflight") {
        const body = objectBody(await bodyJson(req));
        if (!["av1", "vp9", "h264"].includes(String(body.codec)) || !["draft", "standard", "high"].includes(String(body.preset))) {
          throw new ExportError(400, "E_BODY_INVALID", "codec ou preset inválido para sondagem");
        }
        const frameRange = exportFrameRange(body.frameRange);
        const targetVideoBitrate = exportTargetVideoBitrate(body.targetVideoBitrate, body.codec === "av1");
        const outputSize = exportOutputSize(body.outputSize, body.codec === "av1");
        const outputFps = exportOutputFps(body.outputFps, body.codec === "av1");
        const outputColorProfile = exportOutputColorProfile(body.outputColorProfile, body.codec === "av1");
        if (body.omitCaptions !== undefined && typeof body.omitCaptions !== "boolean") throw new ExportError(400, "E_BODY_INVALID", '"omitCaptions" precisa ser booleano');
        if (body.cover !== undefined && typeof body.cover !== "boolean") throw new ExportError(400, "E_BODY_INVALID", '"cover" precisa ser booleano');
        const abort = new AbortController();
        res.once("close", () => { if (!res.writableEnded) abort.abort(); });
        let result;
        try {
          let gpuRoute: "nvidia" | "cpu";
          try { gpuRoute = await (options.exportOptions?.detectGpu ?? (() => physicalVideoGpuPolicy("FRAMES", undefined, process.platform, abort.signal)))(); }
          catch (error) { if (abort.signal.aborted) return; throw new ExportError(503, "E_GPU_POLICY", `Não foi possível selecionar a rota de vídeo: ${toErrorPayload(error).message}`); }
          const probed = await probeVram({
            entry: entryPath,
            ...(gpuRoute === "cpu" ? { gpu: "software" as const } : {}),
            codec: body.codec as "av1" | "vp9" | "h264",
            preset: body.preset as "draft" | "standard" | "high",
            signal: abort.signal,
            ...(frameRange === undefined ? {} : { frameRange }),
            ...(body.omitCaptions === true ? { omitCaptions: true } : {}),
            ...(targetVideoBitrate === undefined ? {} : { targetVideoBitrate }),
            ...(outputSize === undefined ? {} : { outputSize }),
            ...(outputFps === undefined ? {} : { outputFps }),
            ...(outputColorProfile === undefined ? {} : { outputColorProfile }),
          });
          result = gpuRoute === "cpu" ? (body.cover === true || targetVideoBitrate !== undefined || outputSize !== undefined || outputFps !== undefined || outputColorProfile !== undefined
            ? { available: false, cef: false, proof: "unavailable", route: "cpu", reason: "as opções selecionadas exigem GPU CEF/Vulkan" }
            : { available: true, cef: false, proof: "pending", route: "cpu" }) : { ...probed, route: "cef-vulkan" };
        } catch (error) {
          if (errorCode(error) === "E_FRAME_RANGE") throw new ExportError(400, "E_FRAME_RANGE", (error as Error).message);
          throw error;
        }
        if (!abort.signal.aborted) sendJson(res, 200, result);
        return;
      }
      if (pathname === "/api/export/srt") {
        const body = objectBody(await bodyJson(req));
        await serial(() => exportCaptions(body, res));
        return;
      }
      // Export fora de `serial()`: o pipeline lê o arquivo uma vez no `prepare`; edições depois não o afetam.
      if (pathname === "/api/export/batch") {
        const body = objectBody(await bodyJson(req));
        if (!Array.isArray(body.items) || body.items.length === 0) throw new ExportError(400, "E_BODY_INVALID", "escolha pelo menos uma sequência para o lote");
        const options = objectBody(body.options ?? {});
        const requested = body.items.map(raw => {
          const item = objectBody(raw);
          if (typeof item.sequence !== "string" || !item.sequence.trim() || typeof item.output !== "string" ||
              (item.useSelection !== undefined && typeof item.useSelection !== "boolean") ||
              (item.revision !== undefined && typeof item.revision !== "string")) {
            throw new ExportError(400, "E_BODY_INVALID", "informe sequência, destino e, opcionalmente, o uso das marcas I/O");
          }
          return { sequence: item.sequence, output: item.output, useSelection: item.useSelection === true,
            frameRange: item.frameRange, revision: item.revision };
        });
        const sequences = new Map((await exportSequences()).map(item => [item.id, item.file]));
        const results = await exporter.startBatch(requested.map(item => {
          const file = sequences.get(item.sequence);
          return {
            sequence: item.sequence,
            ...(file === undefined ? {} : { entry: file }),
            ...(item.revision === undefined ? {} : { revision: item.revision }),
            useSelection: item.useSelection,
            request: { preset: "standard", vram: true, strictVram: true, ...options, output: item.output, frameRange: item.frameRange },
          };
        }));
        sendJson(res, 202, { results });
        return;
      }
      if (pathname === "/api/export") {
        const { id, output } = await exporter.start(objectBody(await bodyJson(req)));
        sendJson(res, 202, { id, output });
        return;
      }
      if (pathname === "/api/export/iphone-review") {
        const { id, output } = await exporter.startReview(objectBody(await bodyJson(req)));
        sendJson(res, 202, { id, output });
        return;
      }
      const exportAction = /^\/api\/export\/(cancel|open|reveal)$/.exec(pathname);
      if (exportAction !== null) {
        const { id } = objectBody(await bodyJson(req));
        if (id !== undefined && (typeof id !== "string" || id.trim() === "")) {
          throw new ReplyError(400, "E_BODY_INVALID", "informe um ID de export válido");
        }
        if (exportAction[1] === "cancel") await exporter.cancel(id);
        else if (exportAction[1] === "open") await exporter.open(id);
        else await exporter.reveal(id);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (pathname === "/api/undo" || pathname === "/api/redo") {
        const direction = pathname === "/api/undo" ? "undo" : "redo";
        await serial(() => travel(direction, res));
        return;
      }
      send(res, 404, "não encontrado\n", "text/plain; charset=utf-8");
      return;
    }

    send(res, 405, "método não permitido\n", "text/plain; charset=utf-8");
  }

  const requests = new Set<Promise<void>>();
  const server = createServer((req, res) => {
    const request = handle(req, res).catch((error: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof BrandKitError || error instanceof StudioProjectError) {
        sendJson(res, error.status, { code: error.code, message: error.message });
        return;
      }
      if (error instanceof TextFormatError) {
        sendJson(res, 400, { code: error.code, message: error.message });
        return;
      }
      if (error instanceof HistoryStaleError || (error instanceof JournalError && ["E_JOURNAL_LOCKED", "E_JOURNAL_PENDING", "E_JOURNAL_CONFLICT"].includes(error.code))) {
        sendJson(res, 409, { code: error.code, message: error.message });
        return;
      }
      if (error instanceof TransactionConflictError) {
        sendJson(res, 409, { code: "E_SOURCE_STALE", message: "A composição ou seu histórico mudou; recarregue." });
        return;
      }
      if (error instanceof ReplyError || error instanceof ExportError) {
        sendJson(res, error.status, {
          code: error.code,
          message: error.message,
          ...(error.diagnostics !== undefined ? { diagnostics: error.diagnostics } : {}),
        });
        return;
      }
      sendJson(res, 500, { code: errorCode(error), message: (error as Error).message });
    });
    requests.add(request);
    void request.then(() => requests.delete(request));
  });

  const listening = Promise.withResolvers<void>();
  const onError = (error: Error): void => listening.reject(error);
  server.once("error", onError);
  server.listen(port, "127.0.0.1", () => {
    server.off("error", onError);
    listening.resolve();
  });
  await listening.promise;
  const address = server.address() as AddressInfo;

  let closing: Promise<void> | undefined;
  const studio: StudioServer = {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => closing ??= (async () => {
      previewLifetime.abort();
      if (debounce !== undefined) clearTimeout(debounce);
      debounce = undefined;
      watcher?.close();
      watcher = undefined;
      const closed = Promise.withResolvers<void>();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      server.closeAllConnections();
      // Fechar o Studio com export rodando aborta o render e espera a limpeza.
      await exporter.close();
      await generationInspections.close();
      await generation.close();
      for (const client of clients) client.end();
      clients.clear();
      await closed.promise;
      await Promise.all(requests);
      for (const token of pendingTranscriptions.keys()) removePending(token);
      await Promise.all(streams);
      if (!sharedProjects) await projects.close(canonicalEntry);
    })(),
  };
  if (!sharedProjects) projects.attach(canonicalEntry, studio);
  if (options.rememberProject) {
    try {
      await projects.remember(canonicalEntry);
      projectRemembered = true;
    } catch (error) {
      process.emitWarning("O Studio abriu, mas os projetos recentes ficaram indisponíveis. " + (error as Error).message);
    }
  }
  return studio;
}
