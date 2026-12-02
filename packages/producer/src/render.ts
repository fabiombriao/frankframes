// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, realpath, rename, stat, writeFile, rm } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { clipSourceTimeAt, loadComposition, sourceTimeAt, videoGradeActive } from "@frankframes/contract";
import type { Composition, Diagnostic, Fps, RawClip, ResolvedClip } from "@frankframes/contract";
import { buildFramePipeArgs, buildMuxArgs, containerFor } from "@frankframes/encode";
import type { Preset, VideoCodec } from "@frankframes/encode";
import { BrowserError, MediaRotationError, assetPath, captureFramesInParallel, cleanupWarning, cudaOrientationFilters, extractFramesCached, planWorkers, probeAudioDuration, probeVideoWithAudio, removeTree, reorderWindow, retryOnceIfTransient, startServer, warnCleanup } from "@frankframes/engine";
import type { ClassifiedFailure, LayeredMediaManifest, MediaManifest, VideoProbe, Viewport } from "@frankframes/engine";
import { annotateCompiled, layeredPage, materializeClipIds, mergeSubCompositions, validateAuthoredIds } from "./compile.ts";
import { resolveFfmpeg } from "./ffmpeg.ts";
import { AudioTruePeakError, mixAudio } from "./audio.ts";
import { PipeEncodeError, encodeWhileCapturing } from "./pipe-encode.ts";
import type { EncodeRun } from "./pipe-encode.ts";
import { audioClipsFor } from "./preview-audio.ts";
import { curveFrameWindow, visibleFrameSpan, visualSpeedCurve } from "./video-timing.ts";
import { VariableError, applyVariables } from "./variables.ts";
import { captureLayers, LayeredError } from "./layered-capture.ts";
import { MAX_VULKAN_OUTPUT_EDGE, MAX_VULKAN_VIDEO_BITRATE, rgbVulkan, validVulkanOutputFps, validVulkanOutputSize, validVulkanVideoBitrate, vulkanRotation } from "./layered-vram.ts";
import { proxyDimensions, vulkanAv1MinSize } from "./proxy.ts";
import type { ProxyOptions, ProxyResult } from "./proxy.ts";
import { makeGradeShader, readProjectCube } from "./video-grade.ts";
import type { CubeLut } from "./video-grade.ts";
import { makeSoftwareGrade } from "./video-grade-software.ts";
import { physicalVideoGpuPolicy } from "./video-gpu-policy.ts";
import type { OutputColorProfile } from "./layered-vram.ts";
import type { LayeredCapture } from "./layered-capture.ts";
import { encodeLayers, probeLayeredVram } from "./layered-encode.ts";
import type { LayeredSource } from "./layered-encode.ts";
import { CEF_FRAME_LIMIT, cefFrameLimit, cefSupportsHtmlOnly, CefInstallationError, CefTerminationError, renderCefLayers, resolveCefExecutable } from "./cef-render.ts";

const run = promisify(execFile);

/** Clips de todos os escopos com o início absoluto na timeline. */
export function timedClips(composition: Composition): Array<{ clip: ResolvedClip; start: number }> {
  const out: Array<{ clip: ResolvedClip; start: number }> = [];
  const walk = (clips: ResolvedClip[], compStart: number): void => {
    for (const clip of clips) {
      const start = compStart + (clip.start ?? 0);
      out.push({ clip, start });
      walk(clip.children, start);
    }
  };
  walk(composition.clips, 0);
  return out;
}

/**
 * Dá o nome final à saída. No Windows o `rename` falha quando o destino está aberto num player
 * (EBUSY/EPERM/EACCES): vira erro claro, nunca um export "concluído" sem arquivo.
 */
async function publishOutput(partialPath: string, outPath: string, overwrite: boolean): Promise<void> {
  try {
    if (overwrite) await rename(partialPath, outPath);
    else await link(partialPath, outPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!overwrite && code === "EEXIST") throw new RenderError("E_EXPORT_EXISTS", "assemble", `${basename(outPath)} já existe; escolha outro nome ou confirme a substituição`);
    if (!overwrite && (code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP")) {
      throw new RenderError("E_INTERNAL", "assemble", "o destino não permite publicação sem sobrescrita; escolha uma pasta com suporte a hard links");
    }
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
      throw new RenderError(
        "E_INTERNAL",
        "assemble",
        `não foi possível gravar ${basename(outPath)}: o arquivo está em uso (feche o player ou o editor que o abriu) e tente de novo`,
      );
    }
    throw error;
  }
}

/** Quantos frames cobrem a duração: o frame parcial do fim conta. */
export function frameCountFor(seconds: number, fps: { num: number; den: number }): number {
  return Math.max(1, Math.ceil((seconds * fps.num) / fps.den - 1e-9));
}

export type RenderStage = "compile" | "probe" | "extract" | "capture" | "audio" | "encode" | "assemble";

export class RenderError extends Error {
  readonly code: string;
  readonly stage: RenderStage;
  readonly diagnostics: Diagnostic[];

  constructor(code: string, stage: RenderStage, message: string, diagnostics: Diagnostic[] = []) {
    super(message);
    this.name = "RenderError";
    this.code = code;
    this.stage = stage;
    this.diagnostics = diagnostics;
  }
}

async function protectOutputSources(output: string, sources: string[], stage: RenderStage): Promise<void> {
  const key = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;
  const actual = async (path: string) => {
    try { const resolved = await realpath(path); return { resolved, info: await stat(resolved) }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  };
  const destination = resolve(output), target = await actual(destination);
  for (const source of sources) {
    if (key(source) === key(destination)) throw new RenderError("E_EXPORT_OUTPUT_INVALID", stage, "o destino não pode substituir mídia usada pela composição");
    if (!target) continue;
    const input = await actual(source);
    if (input && (key(input.resolved) === key(target.resolved) || (input.info.ino !== 0 && input.info.dev === target.info.dev && input.info.ino === target.info.ino)))
      throw new RenderError("E_EXPORT_OUTPUT_INVALID", stage, "o destino não pode substituir mídia usada pela composição");
  }
}

/** Lança `E_CANCELED` no estágio atual quando o chamador abortou o render. */
function throwIfCanceled(signal: AbortSignal | undefined, stage: RenderStage): void {
  if (signal?.aborted === true) throw new RenderError("E_CANCELED", stage, "render cancelado");
}

/**
 * Falha do FFmpeg alimentado por pipe: `E_ENCODE` no estágio `encode`, com a stderr dele na mensagem e um hint
 * acionável (o pipe caiu por causa do FFmpeg, do disco ou da entrada, nunca por um defeito da composição).
 */
export function encodeFailure(error: unknown): RenderError | undefined {
  if (!(error instanceof PipeEncodeError)) return undefined;
  return new RenderError("E_ENCODE", "encode", `${error.message} (confira o FFmpeg com \`frankframes doctor\` e o espaço livre em disco, e rode de novo)`);
}

/**
 * Falha do runtime do motion durante a prontidão da página (conflito de posse, alvo
 * proibido, JSON inválido): sai com código próprio em vez de "erro interno".
 */
function motionFailure(error: unknown): RenderError | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const match = /E_MOTION_[A-Z_]+: [^\r\n]*/.exec(message);
  return match === null ? undefined : new RenderError("E_MOTION_RUNTIME", "capture", match[0]);
}

/**
 * O Chrome caiu ou parou de responder durante a captura: o código já vem do engine
 * (`BrowserError`), com o hint dentro da mensagem.
 */
function browserFailure(error: unknown): RenderError | undefined {
  if (!(error instanceof BrowserError)) return undefined;
  return new RenderError(error.code, "capture", error.message);
}

/**
 * Face de fonte declarada que não carregou na prontidão da página: o texto sairia na fonte
 * de reserva. A mensagem já traz a família e o que conferir (o "hint" fica na frase).
 */
function fontFailure(error: unknown): RenderError | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const match = /E_FONT_LOAD: [^\r\n]*/.exec(message);
  return match === null ? undefined : new RenderError("E_FONT_LOAD", "capture", match[0]);
}

export interface PrepareOptions {
  entry: string;
  /** Destino de render, ausente em preview. */
  protectedOutput?: string;
  ffmpeg?: string;
  ffprobe?: string;
  onProgress?: (stage: RenderStage, percent: number, message?: string) => void;
  /** Informa avisos de cobertura assim que a sondagem termina. */
  onWarning?: (warning: string) => void;
  /** Limita a verificação visual aos quadros de saída selecionados. */
  coverageFrameRange?: { startFrame: number; endFrame: number };
  /** A saída é uma imagem sem áudio; não emite avisos de cobertura sonora. */
  coverageOmitAudio?: boolean;
  /** Aborta entre as etapas e mata o FFmpeg de probe/extração em andamento (`E_CANCELED`). */
  signal?: AbortSignal;
  /** Variáveis de dados (§11): trocam `data-var` / `data-var-attr` antes do contrato. Sem isso, vale o valor autoral. */
  vars?: Record<string, string>;
  /** Prepara fontes e tempos de vídeo para o compositor, sem extrair JPEGs. */
  layered?: boolean;
  annotateSource?: NonNullable<Parameters<typeof mergeSubCompositions>[4]>;
  readSource?: (file: string) => Promise<string>;
  omitCaptions?: boolean;
  /** Exportações incompatíveis recusam efeitos Vulkan antes de qualquer extração de vídeo. */
  rejectGpuVideoEffects?: boolean;
  probeVideoWithAudio?: typeof probeVideoWithAudio;
  probeAudioDuration?: typeof probeAudioDuration;
  /** O Studio pode escolher um derivado só para extrair os quadros do preview. */
  previewProxyFor?: (file: string) => ProxyResult | undefined;
  schedulePreviewProxyExtraction?: Parameters<typeof extractFramesCached>[0]["scheduleExtraction"];
  /** O Studio fornece um proxy interpolado, servido em intervalos sem expor o caminho local. */
  previewInterpolatedProxy?: (source: string, interpolation: NonNullable<ProxyOptions["interpolation"]>) => Promise<ProxyResult>;
  /** Permite ao Studio acompanhar dependências de LUT usadas durante a preparação. */
  readGradeLut?: typeof readProjectCube;
}

export interface PreparedComposition {
  entry: string;
  entryDir: string;
  composition: Composition;
  /** HTML com sub-composições inlinadas e tempo anotado. */
  compiledHtml: string;
  mediaDir?: string;
  manifest?: MediaManifest;
  layeredSources?: LayeredSource[];
  seconds: number;
  fps: { num: number; den: number };
  viewport: { width: number; height: number };
  totalFrames: number;
  warnings: string[];
}

function probeRaw(clips: RawClip[], into: RawClip[]): void {
  for (const clip of clips) {
    into.push(clip);
    probeRaw(clip.children, into);
  }
}

/**
 * Metade do pipeline que não captura: junta sub-composições, mede mídia, resolve
 * o contrato, anota o tempo e extrai os frames de vídeo. Usada pelo `render` e
 * pelo `preview`, para que os dois mostrem a mesma composição.
 */
export async function prepare(options: PrepareOptions): Promise<PreparedComposition> {
  const entry = resolve(options.entry);
  const entryDir = dirname(entry);
  const pair = options.ffmpeg !== undefined && options.ffprobe !== undefined ? undefined : await resolveFfmpeg();
  const ffmpeg = options.ffmpeg ?? pair!.ffmpeg;
  const ffprobe = options.ffprobe ?? pair!.ffprobe;
  const progress = options.onProgress ?? (() => {});
  const signal = options.signal;
  const warnings: string[] = [];

  throwIfCanceled(signal, "compile");
  progress("compile", 5, entry);
  const source = await (options.readSource ?? ((file: string) => readFile(file, "utf8")))(entry);
  let merged;
  try {
    merged = await mergeSubCompositions(source, entryDir, entry, undefined, options.annotateSource, options.readSource, true, options.omitCaptions);
  } catch (error) {
    if (error instanceof VariableError) throw new RenderError(error.code, "compile", error.message);
    throw error;
  }
  warnings.push(...merged.warnings);

  // Variáveis entram depois de inlinar as sub-composições (um data-var dentro de uma vale igual) e antes do
  // contrato: duração e tempo trocados por variável são validados normalmente.
  let compiledSource = merged.html;
  if (options.vars !== undefined) {
    try {
      compiledSource = applyVariables(compiledSource, options.vars).html;
    } catch (error) {
      if (error instanceof VariableError) throw new RenderError(error.code, "compile", error.message);
      throw error;
    }
  }

  const materialized = materializeClipIds(compiledSource, true);
  const parsed = loadComposition(materialized, { trustedCompiled: true });
  validateAuthoredIds(materialized, parsed);
  if (!parsed.ok) {
    throw new RenderError(
      "E_CONTRACT",
      "compile",
      `contrato inválido: ${parsed.diagnostics.filter((d) => d.severity === "error").length} erro(s)`,
      parsed.diagnostics,
    );
  }

  throwIfCanceled(signal, "probe");
  progress("probe", 10);
  const flat: RawClip[] = [];
  probeRaw(parsed.clips, flat);
  if (options.protectedOutput !== undefined) await protectOutputSources(options.protectedOutput, flat.filter(clip => (clip.tag === "video" || clip.tag === "audio") && clip.mediaSrc !== undefined).map(clip => resolve(entryDir, clip.mediaSrc!)), "compile");
  const mediaDurations: Record<string, number> = {};
  // Todo `<video>` é sondado, com ou sem `data-duration`: a orientação de exibição (EDT-86) vale para a extração.
  const videoProbes = new Map<string, VideoProbe>();
  const videoAudio = new Map<string, boolean>();
  const videoSources = new Map<string, Awaited<ReturnType<typeof probeVideoWithAudio>>>();
  const audioSources = new Map<string, number | null>();
  for (const clip of flat) {
    if (clip.mediaSrc === undefined) continue;
    if (clip.tag !== "video" && clip.tag !== "audio") continue;
    const file = resolve(entryDir, clip.mediaSrc);
    throwIfCanceled(signal, "probe");
    try {
      if (clip.tag === "video") {
        let result = videoSources.get(file);
        if (result === undefined) {
          result = await (options.probeVideoWithAudio ?? probeVideoWithAudio)(ffprobe, file, signal);
          videoSources.set(file, result);
        }
        const info = result.video;
        videoProbes.set(clip.id, info);
        if (clip.hasAudio === true) videoAudio.set(clip.id, result.hasAudio);
        if (clip.authoredDuration === undefined) mediaDurations[clip.id] = info.duration;
      } else {
        let measured = audioSources.get(file);
        if (measured === undefined) {
          try { measured = await (options.probeAudioDuration ?? probeAudioDuration)(ffprobe, file, signal); }
          catch (error) {
            throwIfCanceled(signal, "probe");
            if (clip.authoredDuration === undefined) throw error;
            measured = null;
          }
          audioSources.set(file, measured);
        }
        if (clip.authoredDuration === undefined && measured !== null) mediaDurations[clip.id] = measured;
      }
    } catch (error) {
      // Abortar o ffprobe não é mídia ilegível: sobe como cancelamento.
      throwIfCanceled(signal, "probe");
      // Rotação que preview e render não aplicariam igual: código próprio, com o hint na mensagem.
      if (error instanceof MediaRotationError) throw new RenderError(error.code, "probe", error.message);
      throw new RenderError("E_MEDIA_PROBE", "probe", `não foi possível ler ${file}: ${(error as Error).message}`);
    }
  }

  const composition = loadComposition(materialized, { mediaDurations, trustedCompiled: true });
  for (const { clip } of timedClips(composition)) {
    if (videoAudio.get(clip.id) === false) clip.hasAudio = false;
  }
  if (!composition.ok) {
    throw new RenderError("E_CONTRACT", "probe", "contrato inválido após ajustar a duração da mídia", composition.diagnostics);
  }
  if (composition.duration.kind === "unresolved") {
    throw new RenderError("E_DURATION", "probe", `duração não resolvida (${composition.duration.reason})`, composition.diagnostics);
  }

  const compiled = annotateCompiled(materialized, composition);
  if (compiled.annotations === 0) warnings.push("nenhum clip anotado: a composição não tem clips temporizados");

  const seconds = composition.duration.seconds;
  const fps = composition.fps;
  effectiveFrameCount(options.coverageFrameRange, frameCountFor(seconds, fps));
  const viewport = { width: composition.width ?? 1920, height: composition.height ?? 1080 };
  const coverageWarning = (message: string) => { warnings.push(message); options.onWarning?.(message); };
  const formatSeconds = (n: number) => String(Number(n.toFixed(3)));
  const audioEnd = (clip: ResolvedClip, duration: number) => {
    let end = clip.offset + clipSourceTimeAt(duration, clip.playbackRate, clip.speedCurve);
    if (clip.fadeDuration !== undefined && !clip.speedCurve) {
      const elapsed = clip.fadeElapsed ?? 0;
      const before = clip.reversePlayback ? Math.max(0, clip.fadeDuration - duration - elapsed) : elapsed;
      const start = clip.offset - before * clip.playbackRate;
      const padding = clip.reversePlayback || clip.fadeSourcePadding ? Math.max(0, -start) : 0;
      end = Math.max(end, Math.max(0, start) + clip.fadeDuration * clip.playbackRate - padding);
    }
    if (clip.speedCurve) {
      const curve = clip.speedCurve, curveEnd = curve.points.at(-1)!.time;
      const fadeStart = curve.elapsed - (clip.fadeElapsed ?? 0);
      const from = Math.min(0, fadeStart), to = Math.max(curveEnd, fadeStart + (clip.fadeDuration ?? duration), curve.elapsed + duration);
      const sourceAt = (time: number) => sourceTimeAt(time, 1, curve.points);
      const origin = clip.offset - (clip.reversePlayback ? sourceAt(curveEnd) - sourceAt(curve.elapsed + duration) : sourceAt(curve.elapsed));
      end = Math.max(end, clip.reversePlayback ? origin + sourceAt(curveEnd) - sourceAt(from) : origin + sourceAt(to));
    }
    return end;
  };
  for (const {clip,start} of timedClips(composition)) {
    if (options.coverageOmitAudio || clip.tag !== "audio" || !clip.mediaSrc) continue;
    const measured=audioSources.get(resolve(entryDir,clip.mediaSrc));
    if (measured === null || measured === undefined) {
      coverageWarning(`Não foi possível medir a faixa de áudio do clipe "${clip.id}"; confira a fonte antes de exportar.`);
      continue;
    }
    const required=audioEnd(clip,clip.authoredDuration ?? Math.max(0,seconds-start));
    if (required-measured > 0.5e-6+Number.EPSILON*Math.max(required,measured))
      coverageWarning(`O clipe "${clip.id}" solicita áudio até ${formatSeconds(required)} s, mas a faixa tem ${formatSeconds(measured)} s. Confira o offset, a duração e a velocidade.`);
  }
  // `prepare` não escreve em disco fora do cache de frames: o diretório de trabalho do render (vídeo, áudio, PNG do
  // --keep) é criado por quem renderiza, em `renderPipeline` (EDT-78).
  let mediaDir: string | undefined;
  let manifest: MediaManifest | undefined;
  const videos = timedClips(composition).filter((item) => item.clip.tag === "video" && item.clip.mediaSrc !== undefined);
  const needsGpuTiming = videos.some(({ clip }) => clip.freezeFrame || clip.reversePlayback || clip.speedCurve);
  const needsGpuGrade = videos.some(({ clip }) => clip.videoGrade && videoGradeActive(clip.videoGrade));
  const needsOverlay = videos.some(({ clip }) => clip.videoOverlay !== undefined);
  const needsStabilizedProxy = options.previewInterpolatedProxy !== undefined && videos.some(({clip}) => clip.videoStabilize);
  const physical = ((options.layered !== true && videos.length > 0) ||
    (options.rejectGpuVideoEffects && (needsGpuTiming || needsGpuGrade || needsOverlay || needsStabilizedProxy))) ?
    await physicalVideoGpuPolicy("FRAMES", undefined, process.platform, signal) : undefined;
  if (options.rejectGpuVideoEffects && needsGpuTiming && physical !== "cpu") {
    throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "congelamento e reversão de vídeo em GPU exigem exportação AV1 com CEF/Vulkan");
  }
  if (options.rejectGpuVideoEffects && videos.some(({ clip }) => clip.frameInterpolation !== undefined)) {
    throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "a câmera lenta interpolada exige exportação AV1 com CEF/Vulkan");
  }
  if (options.rejectGpuVideoEffects && videos.some(({ clip }) => clip.videoDenoise !== undefined)) {
    throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "a redução de ruído exige exportação AV1 com CEF/Vulkan");
  }
  if (options.rejectGpuVideoEffects && videos.some(({ clip }) => clip.videoStabilize !== undefined)) {
    throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "a estabilização exige exportação AV1 com CEF/Vulkan");
  }
  if (options.rejectGpuVideoEffects && videos.some(({ clip }) => clip.videoMatte !== undefined)) {
    throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "a remoção de fundo exige exportação AV1 com CEF/Vulkan");
  }
  if (options.rejectGpuVideoEffects && needsGpuGrade && physical !== "cpu") {
    throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "correção de cor exige exportação AV1 com CEF/Vulkan");
  }
  if (options.rejectGpuVideoEffects && needsOverlay && physical !== "cpu") {
    throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "sobreposição de vídeo exige exportação AV1 com CEF/Vulkan");
  }
  const layeredSources: LayeredSource[] = [];
  const layered = options.layered === true && !((needsGpuGrade || needsOverlay) && physical === "cpu" && options.rejectGpuVideoEffects);
  if (videos.length > 0 && !layered) {
    progress("extract", 20);
    mediaDir = assetPath("cache", "frames");
    manifest = { fps, clips: [] };
  }
  const previewGpu = manifest !== undefined && physical === "nvidia";
  const cpuGrade = manifest !== undefined && physical === "cpu";
  const luts = new Map<string, Promise<CubeLut>>();
  for (const { clip, start } of videos) {
    throwIfCanceled(signal, "extract");
    const clipDuration = clip.authoredDuration ?? Math.max(0, seconds - start);
    const sourceDuration = clipDuration * clip.playbackRate;
    const info = videoProbes.get(clip.id);
    if (info === undefined) throw new Error(`vídeo ${clip.id} chegou à preparação sem probe`);
    const measured = videoSources.get(resolve(entryDir, clip.mediaSrc!));
    let required = clip.offset + (clip.freezeFrame ? 0 : clipSourceTimeAt(clipDuration, clip.playbackRate, clip.speedCurve));
    let visualUsed = true;
    if (options.coverageFrameRange && !clip.frameInterpolation && !clip.videoStabilize && !clip.speedCurve && !clip.videoPhase) {
      const span = visibleFrameSpan(start, clipDuration, fps);
      const first = Math.max(span.first, options.coverageFrameRange.startFrame);
      const end = Math.min(span.first + span.count, options.coverageFrameRange.endFrame);
      visualUsed = first < end;
      if (visualUsed && !clip.freezeFrame) {
        const localStart = Math.max(0, first * fps.den / fps.num - start);
        const localEnd = Math.min(clipDuration, end * fps.den / fps.num - start);
        required = clip.offset + (clip.reversePlayback
          ? clipSourceTimeAt(clipDuration, clip.playbackRate, clip.speedCurve) - clipSourceTimeAt(localStart, clip.playbackRate, clip.speedCurve)
          : clipSourceTimeAt(localEnd, clip.playbackRate, clip.speedCurve));
      }
    }
    if (clip.fadeDuration !== undefined && (clip.frameInterpolation !== undefined ||
        (clip.videoStabilize !== undefined && !clip.reversePlayback && !clip.speedCurve))) {
      const elapsed = clip.fadeElapsed ?? 0;
      const extent = clip.reversePlayback ? clipDuration + elapsed : clip.fadeDuration - elapsed;
      required = Math.max(required, clip.offset + extent * clip.playbackRate);
    }
    const tolerance = 0.5e-6 + Number.EPSILON * Math.max(required, info.duration);
    if (visualUsed && (clip.freezeFrame ? clip.offset >= info.duration : required - info.duration > tolerance))
      coverageWarning(`O clipe "${clip.id}" solicita vídeo até ${formatSeconds(required)} s, mas a fonte tem ${formatSeconds(info.duration)} s. Confira o offset, a duração e a velocidade.`);
    const audioRequired = audioEnd(clip,clipDuration);
    if (!options.coverageOmitAudio && !clip.freezeFrame && clip.hasAudio && measured?.audioDuration !== undefined &&
        audioRequired - measured.audioDuration > 0.5e-6 + Number.EPSILON * Math.max(audioRequired, measured.audioDuration))
      coverageWarning(`O clipe "${clip.id}" solicita áudio até ${formatSeconds(audioRequired)} s, mas a faixa tem ${formatSeconds(measured.audioDuration)} s. Confira o offset, a duração e a velocidade.`);
    const visualCurve = visualSpeedCurve(clip);
    const timing = {
      clipId: clip.id,
      start,
      duration: clipDuration,
      offset: clip.offset,
      playbackRate: clip.playbackRate,
      ...(clip.freezeFrame ? { freezeFrame: true as const } : {}),
      ...(clip.reversePlayback ? { reversePlayback: true as const } : {}),
      ...(visualCurve ? { speedCurve: visualCurve } : {}),
      orientation: { rotation: info.rotation, mirrored: info.mirrored, displayWidth: info.displayWidth, displayHeight: info.displayHeight },
    };
    const input = resolve(entryDir, clip.mediaSrc!);
    let grade: ReturnType<typeof makeGradeShader>;
    if (clip.videoGrade && videoGradeActive(clip.videoGrade)) {
      try {
        const lut = clip.videoGrade.lut;
        let cube: Promise<CubeLut> | undefined;
        if (lut && (lut.strength ?? 1) > 0) {
          cube = luts.get(lut.src) ?? (options.readGradeLut ?? readProjectCube)(entryDir, lut.src);
          luts.set(lut.src, cube);
        }
        grade = cpuGrade ? makeSoftwareGrade(clip.videoGrade, await cube) : makeGradeShader(clip.videoGrade, await cube);
      } catch (error) {
        throw new RenderError("E_VIDEO_GRADE_SOURCE", "probe", `correção de cor em "${clip.id}": ${(error as Error).message}`);
      }
    }
    if (manifest === undefined || mediaDir === undefined) {
      layeredSources.push({ timing, input, sourceDuration: info.duration, ...(clip.frameInterpolation === undefined ? {} : { frameInterpolation: clip.frameInterpolation }),
        ...(clip.frameInterpolation === undefined || clip.fadeDuration === undefined ? {} : { interpolationWindow: { elapsed: clip.fadeElapsed ?? 0, duration: clip.fadeDuration } }),
        ...(clip.videoDenoise === undefined ? {} : { videoDenoise: clip.videoDenoise }),
        ...(clip.videoStabilize === undefined ? {} : { videoStabilize: clip.videoStabilize }),
        ...(clip.videoStabilize === undefined || clip.fadeDuration === undefined || clip.reversePlayback || clip.speedCurve ? {} : { stabilizationWindow: { elapsed: clip.fadeElapsed ?? 0, duration: clip.fadeDuration } }),
        ...(clip.videoMatte === undefined ? {} : { videoMatte: clip.videoMatte }), ...(grade === undefined ? {} : { videoGrade: grade }),
        ...(clip.videoOverlay?.blur === undefined ? {} : { videoBlur: clip.videoOverlay.blur }) });
      continue;
    }
    const freezeWindow = Math.min(fps.den/fps.num, info.duration-clip.offset);
    const freezeCovered = freezeWindow>0;
    const previewProxySize = proxyDimensions(info.mirrored ? info.displayWidth : info.width, info.mirrored ? info.displayHeight : info.height);
    const simplePreview = previewGpu && options.previewInterpolatedProxy && !options.previewProxyFor?.(input) &&
      previewProxySize.width >= vulkanAv1MinSize.width && previewProxySize.height >= vulkanAv1MinSize.height &&
      Number.isSafeInteger(fps.num) && Number.isSafeInteger(fps.den) && fps.num/fps.den>=1 && fps.num/fps.den<=240 &&
      [0,90,-90,180,-180,270,-270].includes(info.rotation) && start>=0 && !clip.reversePlayback && !clip.speedCurve &&
      !clip.frameInterpolation && !clip.videoDenoise && !clip.videoStabilize && !clip.videoMatte &&
      (clip.freezeFrame ? freezeCovered : clip.offset+clipDuration*clip.playbackRate<=info.duration+1e-6) && visibleFrameSpan(start,clipDuration,fps).count>0;
    if(simplePreview && options.previewInterpolatedProxy){
      const count=visibleFrameSpan(start,clipDuration,fps);
      const proxy=await options.previewInterpolatedProxy(input,{start:clip.offset,duration:clip.freezeFrame ? freezeWindow : clipDuration*clip.playbackRate,
        fps:fps.num/fps.den,frameRate:fps,timelineRate:clip.freezeFrame ? 1 : clip.playbackRate,timelineStart:clip.freezeFrame ? 0 : start,quality:"none",plain:true,
        ...(clip.freezeFrame ? {holdLastSourceFrame:true as const} : {}),
        ...(clip.videoPhase && !clip.freezeFrame ? {timelinePhase:clip.videoPhase} : {}),
        ...(grade ? {grade:{...grade,mode:cpuGrade ? "cpu" as const : "vulkan" as const}} : {}),
        ...(info.mirrored ? {mirrorOrientation:{rotation:info.rotation,displayWidth:info.displayWidth,displayHeight:info.displayHeight}} : {})});
      manifest.clips.push({...timing,dir:proxy.key,frameCount:clip.freezeFrame ? 1 : count.count,videoProxy:{fps:fps.num/fps.den,elapsed:0,timelineClock:true,firstTimelineFrame:count.first}});
      continue;
    }
    const stablePreview = !!clip.videoStabilize && previewGpu && (!clip.reversePlayback || !clip.videoDenoise) && (!clip.videoPhase || !clip.reversePlayback) &&
      (clip.frameInterpolation !== undefined || ((!clip.reversePlayback || clip.fadeDuration === undefined) && !clip.freezeFrame && !clip.speedCurve && (!clip.videoDenoise || clip.playbackRate === 1)));
    const denoisePreview = !!clip.videoDenoise && previewGpu && !clip.videoStabilize && !clip.reversePlayback && !clip.freezeFrame && !clip.speedCurve && !clip.videoOverlay && visibleFrameSpan(start, clipDuration, fps).count > 0;
    if ((clip.frameInterpolation || stablePreview || denoisePreview) && options.previewInterpolatedProxy && (!clip.videoStabilize || stablePreview) && !clip.videoMatte && !info.mirrored) {
      const timelineDenoise = denoisePreview && !clip.frameInterpolation;
      const elapsed = timelineDenoise ? 0 : clip.fadeElapsed ?? 0;
      const duration = timelineDenoise ? clipDuration : clip.fadeDuration ?? clipDuration;
      const offset = clip.offset - (clip.reversePlayback ? duration - clipDuration - elapsed : elapsed) * clip.playbackRate;
      const sampleFps = clip.frameInterpolation ? Math.ceil(fps.num / fps.den / clip.playbackRate - 1e-8) : fps.num / fps.den;
      const sourceDuration = duration * clip.playbackRate;
      const proxy = await options.previewInterpolatedProxy(input, { start: Math.max(0, offset), duration: sourceDuration, fps: sampleFps, quality: clip.frameInterpolation ?? "none", ...(denoisePreview && !clip.frameInterpolation ? { frameRate: fps } : {}), ...(timelineDenoise ? { timelineRate: clip.playbackRate, timelineStart: start, ...(clip.videoPhase ? { timelinePhase: clip.videoPhase } : {}) } : {}),
        ...(clip.videoDenoise ? { denoise: clip.videoDenoise } : {}), ...(stablePreview ? { stabilize: { intensity: clip.videoStabilize!, fps } } : {}), ...(grade ? { grade: { ...grade, mode: cpuGrade ? "cpu" as const : "vulkan" as const } } : {}) });
      manifest.clips.push({ ...timing, dir: proxy.key, frameCount: timelineDenoise ? visibleFrameSpan(start, duration, fps).count : Math.ceil(sourceDuration * sampleFps - 1e-9), videoProxy: { fps: sampleFps, elapsed, ...(timelineDenoise ? { timelineClock: true, firstTimelineFrame: visibleFrameSpan(start, duration, fps).first } : {}) } });
      continue;
    }
    const dir = `${clip.id.replace(/[^A-Za-z0-9_-]/g, "_")}_${createHash("sha256").update(clip.id).digest("hex").slice(0, 6)}`;
    const window = visualCurve && curveFrameWindow(clipDuration, clip.offset, visualCurve, clip.reversePlayback === true, fps);
    const frameSeconds = fps.den / fps.num;
    const curveFrames = window ? window.last - window.first + 1 : undefined;
    let extracted: Awaited<ReturnType<typeof extractFramesCached>>;
    try {
      const proxy = grade || clip.speedCurve || clip.reversePlayback || clip.freezeFrame || clip.videoOverlay ||
        clip.frameInterpolation || clip.videoDenoise || clip.videoStabilize || clip.videoMatte || info.mirrored
        ? undefined : options.previewProxyFor?.(input);
      const media = proxy ? (await probeVideoWithAudio(ffprobe, proxy.file, signal, true)).video : info;
      const vk = previewGpu && (proxy === undefined || media.mirrored);
      extracted = await extractFramesCached({
        ffmpeg,
        input: proxy?.file ?? input,
        outDir: join(mediaDir, dir),
        fps,
        offset: window ? window.first * frameSeconds : clip.offset,
        duration: clip.freezeFrame ? frameSeconds : curveFrames === undefined ? sourceDuration : curveFrames * frameSeconds,
        ...(clip.freezeFrame ? { frames: 1 } : curveFrames !== undefined ? { frames: curveFrames } : clip.reversePlayback ?
          { frames: Math.max(1, Math.ceil(sourceDuration * fps.num / fps.den - 1e-9)) } : {}),
        ...(vk ? { vulkanFilters: [
          ...vulkanRotation(media.rotation, media.displayWidth, media.displayHeight),
          ...(media.mirrored ? ["vflip_vulkan"] : []),
          ...(grade ? ["setparams=colorspace=smpte170m:color_trc=iec61966-2-1", `libplacebo=${rgbVulkan}`,
            `libplacebo=${rgbVulkan}:custom_shader_path=preview-grade.hook`] : []),
        ] } : {}),
        ...(proxy && previewGpu && !vk ? { cudaFilters: cudaOrientationFilters(media.rotation) } : {}),
        ...(proxy ? { scheduleExtraction: options.schedulePreviewProxyExtraction } : {}),
        ...(grade === undefined ? {} : { colorGrade: { ...grade, mode: cpuGrade ? "cpu" : "vulkan" } }),
        expectDisplay: { width: media.displayWidth, height: media.displayHeight },
        ...(signal !== undefined ? { signal } : {}),
      });
    } catch (error) {
      if (error instanceof MediaRotationError) throw new RenderError(error.code, "extract", error.message);
      throw error;
    }
    const { frameCount, dir: cacheDir } = extracted;
    const cacheName = cacheDir.slice(mediaDir.length + 1);
    manifest.clips.push({ ...timing, dir: cacheName, frameCount, ...(window ? { advanceBefore: window.advanceBefore } : {}) });
  }

  return {
    entry,
    entryDir,
    composition,
    compiledHtml: compiled.html,
    ...(mediaDir !== undefined ? { mediaDir } : {}),
    ...(manifest !== undefined ? { manifest } : {}),
    ...(layeredSources.length > 0 ? { layeredSources } : {}),
    seconds,
    fps,
    viewport,
    totalFrames: frameCountFor(seconds, fps),
    warnings,
  };
}

export interface RenderOptions {
  entry: string;
  outPath: string;
  /** Monta um AVIF com exatamente um quadro da seleção estrita. */
  cover?: boolean;
  /** Com false, publica a saída atômica apenas se o destino continuar livre. */
  overwrite?: boolean;
  /** Leitura dos arquivos de composição, compartilhada entre a sondagem e o render. */
  readSource?: PrepareOptions["readSource"];
  /** Oculta subcomposições geradas por captions apenas no render. */
  omitCaptions?: boolean;
  /** Intervalo de quadros absoluto, início inclusivo e fim exclusivo. */
  frameRange?: { startFrame: number; endFrame: number };
  /** `auto` (padrão) usa GPU quando existe; `software` garante pixel entre máquinas. */
  gpu?: "auto" | "software" | "hardware";
  /** Captura o HTML sobre fundo transparente e compõe o vídeo original no FFmpeg. */
  layered?: boolean;
  /** Ativa camadas e tenta usar Vulkan da decodificação ao encode. */
  vram?: boolean;
  /** Exige CEF/Vulkan, sem troca de rota. */
  strictVram?: boolean;
  /** Taxa média alvo de vídeo em bits/s. Exige AV1 e CEF/Vulkan estrito. */
  targetVideoBitrate?: number;
  /** Dimensões finais após a composição, com ajuste proporcional em Vulkan. */
  outputSize?: Viewport;
  /** Grade de entrega AV1 CEF/Vulkan. Mantém a seleção na grade autoral. */
  outputFps?: Fps;
  outputColorProfile?: OutputColorProfile;
  /** `false` entrega o mix sem normalizar para −14 LUFS. */
  loudness?: false;
  ffmpeg?: string;
  ffprobe?: string;
  codec?: VideoCodec;
  preset?: Preset;
  /**
   * Sessões de captura. Sem isso, `planWorkers` decide pela CPU e pela memória livre no começo do render; a escolha sai
   * na mensagem de progresso da captura e, com a memória baixa demais, um aviso vai para `warnings`.
   */
  workers?: number;
  /**
   * Mantém a pasta de trabalho depois do render. Sem isso os frames vão direto ao FFmpeg e nunca tocam o disco;
   * com isso eles também são gravados em `<pasta>/frames/frame_000001.png…` (EDT-62), para inspeção.
   */
  keepWorkDir?: boolean;
  onProgress?: (stage: RenderStage, percent: number, message?: string) => void;
  onWarning?: (warning: string) => void;
  /**
   * Cancela o render: mata o FFmpeg, para os workers de captura e apaga os temporários e a saída
   * parcial. Rejeita com `RenderError("E_CANCELED", <estágio atual>, …)`.
   */
  signal?: AbortSignal;
  /** Variáveis de dados (§11), aplicadas antes do contrato. */
  vars?: Record<string, string>;
}

export interface RenderResult {
  outPath: string;
  frames: number;
  durationSeconds: number;
  codec: VideoCodec;
  preset: Preset;
  hasAudio: boolean;
  warnings: string[];
  hashes: Map<number, string>;
  workDir: string;
  videoRoute?: "cef-vulkan" | "vulkan-camadas" | "camadas" | "integral";
  outputSize?: Viewport;
  outputFps?: Fps;
  outputColorProfile?: OutputColorProfile;
}

/** Resultado preliminar: a captura compartilhada só é comprovada durante o render. */
export interface VramPreflight {
  available: boolean;
  reason?: string;
  cef: boolean;
  proof: "pending" | "unavailable";
}

export async function probeVram(options: Pick<RenderOptions, "entry" | "ffmpeg" | "ffprobe" | "gpu" | "codec" | "preset" | "vars" | "signal" | "frameRange" | "readSource" | "omitCaptions" | "targetVideoBitrate" | "outputSize" | "outputFps" | "outputColorProfile">): Promise<VramPreflight> {
  const signal = options.signal;
  throwIfCanceled(signal, "probe");
  validateFrameRange(options.frameRange);
  validateVideoBitrate(options.targetVideoBitrate);
  validateOutputSize(options.outputSize);
  validateOutputFps(options.outputFps);
  validateOutputColorProfile(options.outputColorProfile);
  if (options.frameRange === undefined && ((options.codec ?? "av1") !== "av1" || options.gpu === "software")) {
    return { available: false, cef: false, proof: "unavailable", reason: "a rota exige AV1 e GPU auto ou hardware" };
  }
  try {
    const prepared = await prepare({ entry: options.entry, layered: true,
      ...(options.ffmpeg === undefined ? {} : { ffmpeg: options.ffmpeg }),
      ...(options.ffprobe === undefined ? {} : { ffprobe: options.ffprobe }),
      ...(options.vars === undefined ? {} : { vars: options.vars }),
      ...(options.readSource === undefined ? {} : { readSource: options.readSource }),
      ...(options.omitCaptions === undefined ? {} : { omitCaptions: options.omitCaptions }),
      ...(signal === undefined ? {} : { signal }) });
    const { totalFrames, fps } = renderTiming(prepared, options);
    if ((options.codec ?? "av1") !== "av1" || options.gpu === "software")
      return { available: false, cef: false, proof: "unavailable", reason: "a rota exige AV1 e GPU auto ou hardware" };
    const cef = await resolveCefExecutable();
    throwIfCanceled(signal, "probe");
    if (cef === undefined) return { available: false, cef: false, proof: "unavailable", reason: "executável CEF indisponível para esta plataforma" };
    if (prepared.layeredSources === undefined) {
      if (layeredPage(prepared.compiledHtml).hasEmbeddedMedia)
        return { available: false, cef: true, proof: "unavailable", reason: "vídeo ou mídia incorporada fora da timeline; adicione as fontes de vídeo como clips" };
      if (!await cefSupportsHtmlOnly(cef, signal))
        return { available: false, cef: true, proof: "unavailable", reason: "atualize o helper CEF para exportar composições sem vídeo pela GPU" };
    }
    if (totalFrames > CEF_FRAME_LIMIT) {
      const limit = await cefFrameLimit(cef, signal);
      if (totalFrames > limit) return { available: false, cef: true, proof: "unavailable", reason: `CEF suporta até ${limit} frames` };
    }
    const ffmpeg = options.ffmpeg ?? (await resolveFfmpeg()).ffmpeg;
    const directory = await mkdtemp(join(tmpdir(), "ff-vram-probe-"));
    try {
      const reason = await probeLayeredVram(ffmpeg, prepared.layeredSources ?? [], options.outputSize ?? prepared.viewport, fps, options.preset ?? "standard", directory, signal, undefined, options);
      throwIfCanceled(signal, "probe");
      return reason === undefined ? { available: true, cef: true, proof: "pending" } : { available: false, cef: true, proof: "unavailable", reason };
    } finally { await rm(directory, { recursive: true, force: true }); }
  } catch (error) {
    throwIfCanceled(signal, "probe");
    if (error instanceof CefInstallationError) return { available: false, cef: false, proof: "unavailable", reason: error.message };
    throw error;
  }
}

function validateVideoBitrate(value: number | undefined): void {
  if (value !== undefined && !validVulkanVideoBitrate(value)) {
    throw new RenderError("E_VIDEO_BITRATE", "probe", `a taxa alvo deve ser um número inteiro de 1 a ${MAX_VULKAN_VIDEO_BITRATE} bits/s`);
  }
}

function validateOutputSize(value: Viewport | undefined): void {
  if (value !== undefined && !validVulkanOutputSize(value)) {
    throw new RenderError("E_OUTPUT_SIZE", "probe", `a resolução exige largura e altura pares de 2 a ${MAX_VULKAN_OUTPUT_EDGE} pixels`);
  }
}

function validateOutputFps(value: Fps | undefined): void {
  if (value !== undefined && !validVulkanOutputFps(value)) {
    throw new RenderError("E_OUTPUT_FPS", "probe", "o FPS de saída precisa de uma razão inteira entre 1 e 240");
  }
}

function validateOutputColorProfile(value: OutputColorProfile | undefined): void {
  if (value !== undefined && value !== "rec709") throw new RenderError("E_OUTPUT_COLOR_PROFILE", "probe", "o perfil de cor de saída suportado é Rec.709 SDR");
}

function validateFrameRange(range: RenderOptions["frameRange"]): void {
  if (range !== undefined && (!Number.isSafeInteger(range.startFrame) || !Number.isSafeInteger(range.endFrame) || range.startFrame < 0 || range.endFrame <= range.startFrame))
    throw new RenderError("E_FRAME_RANGE", "probe", "intervalo inválido: use índices inteiros, início inclusivo e fim exclusivo");
}

function effectiveFrameCount(range: RenderOptions["frameRange"], total: number): number {
  validateFrameRange(range);
  if (range !== undefined && range.endFrame > total)
    throw new RenderError("E_FRAME_RANGE", "probe", `fim do intervalo excede ${total} quadros`);
  return range === undefined ? total : range.endFrame - range.startFrame;
}

function renderTiming(prepared: PreparedComposition, options: Pick<RenderOptions, "frameRange" | "outputFps">) {
  const range = options.frameRange;
  const sourceFps = prepared.fps;
  const fps = options.outputFps ?? sourceFps;
  const changed = fps.num / fps.den !== sourceFps.num / sourceFps.den;
  const sourceFrames = effectiveFrameCount(range, prepared.totalFrames);
  const sourceStartFrame = range?.startFrame ?? 0;
  const startSeconds = sourceStartFrame * sourceFps.den / sourceFps.num;
  const durationSeconds = range === undefined ? prepared.seconds : sourceFrames * sourceFps.den / sourceFps.num;
  return {
    fps: changed ? fps : sourceFps,
    totalFrames: changed ? frameCountFor(durationSeconds, fps) : sourceFrames,
    startFrame: changed ? 0 : sourceStartFrame,
    videoClock: changed ? { fps: sourceFps, sourceStartSeconds: startSeconds } : undefined,
    startSeconds,
    durationSeconds,
  };
}

/**
 * Pipeline completo: HTML -> MP4. Estágios fixos e progresso previsível
 * (compile 5, probe 10, extract 20, capture 25→75, audio, encode 75→90, assemble 100).
 */
export async function renderComposition(options: RenderOptions): Promise<RenderResult> {
  let stage: RenderStage = "compile";
  const onProgress = options.onProgress;
  const tracked = (next: RenderStage, percent: number, message?: string): void => {
    stage = next;
    onProgress?.(next, percent, message);
  };
  try {
    return await renderPipeline(options, tracked);
  } catch (error) {
    // Cancelar mata o FFmpeg (AbortError) e derruba a captura com erros colaterais: o chamador pediu
    // cancelar, então qualquer falha depois do abort é cancelamento, no estágio em que estávamos.
    if (!(error instanceof CefTerminationError) && options.signal?.aborted === true && !(error instanceof RenderError && error.code === "E_CANCELED")) {
      throw new RenderError("E_CANCELED", stage, "render cancelado", error instanceof RenderError ? error.diagnostics : []);
    }
    throw error;
  }
}

async function renderPipeline(
  options: RenderOptions,
  progress: (stage: RenderStage, percent: number, message?: string) => void,
): Promise<RenderResult> {
  const range = options.frameRange;
  validateFrameRange(range);
  validateVideoBitrate(options.targetVideoBitrate);
  validateOutputSize(options.outputSize);
  validateOutputFps(options.outputFps);
  validateOutputColorProfile(options.outputColorProfile);
  const strictAv1 = options.strictVram === true && options.vram === true && (options.codec ?? "av1") === "av1" && options.gpu !== "software";
  if (options.cover === true && (!strictAv1 || range === undefined || range.endFrame !== range.startFrame + 1 || options.outputFps !== undefined || extname(options.outPath).toLowerCase() !== ".avif")) {
    throw new RenderError("E_COVER_FRAME", "probe", "a capa AVIF exige um quadro da timeline, CEF/Vulkan estrito e destino .avif");
  }
  if (options.targetVideoBitrate !== undefined && !strictAv1) {
    throw new RenderError("E_VIDEO_BITRATE", "probe", "taxa alvo exige AV1 com CEF/Vulkan estrito");
  }
  if (options.outputSize !== undefined && !strictAv1) throw new RenderError("E_OUTPUT_SIZE", "probe", "resolução personalizada exige AV1 com CEF/Vulkan estrito");
  if (options.outputFps !== undefined && !strictAv1) throw new RenderError("E_OUTPUT_FPS", "probe", "FPS de saída exige AV1 com CEF/Vulkan estrito");
  if (options.outputColorProfile !== undefined && !strictAv1) throw new RenderError("E_OUTPUT_COLOR_PROFILE", "probe", "perfil de cor personalizado exige AV1 com CEF/Vulkan estrito");
  if (range !== undefined && options.layered === true && options.vram !== true)
    throw new RenderError("E_FRAME_RANGE_UNSUPPORTED", "probe", "intervalo ainda não suporta camadas sem CEF");
  if (options.strictVram === true) {
    if (options.vram !== true) throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", "strictVram exige vram: true");
    const preflight = await probeVram(options);
    if (!preflight.available) throw new RenderError("E_LAYERED_UNSUPPORTED", "probe", `rota CEF/Vulkan indisponível: ${preflight.reason}`);
  }
  const codec: VideoCodec = options.codec ?? "av1";
  const preset: Preset = options.preset ?? "standard";
  const signal = options.signal;
  const signalOption = signal !== undefined ? { signal } : {};

  // A memória livre é medida uma vez, aqui no começo. Com `workers` pedido, nada é medido.
  const workerPlan: { workers: number; warning?: string; summary?: string } =
    options.workers === undefined ? planWorkers() : { workers: options.workers };
  const { workers } = workerPlan;

  const prepared = await prepare({
    entry: options.entry,
    protectedOutput: options.outPath,
    ...(options.ffmpeg !== undefined ? { ffmpeg: options.ffmpeg } : {}),
    ...(options.ffprobe !== undefined ? { ffprobe: options.ffprobe } : {}),
    onProgress: progress,
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    ...(range ? { coverageFrameRange: range } : {}),
    ...(options.cover === true ? { coverageOmitAudio: true } : {}),
    ...signalOption,
    ...(options.vars !== undefined ? { vars: options.vars } : {}),
    ...(options.readSource === undefined ? {} : { readSource: options.readSource }),
    ...(options.omitCaptions === undefined ? {} : { omitCaptions: options.omitCaptions }),
    ...(options.layered === true || options.vram === true ? { layered: true } : {}),
    rejectGpuVideoEffects: options.vram !== true || codec !== "av1" || options.gpu === "software",
  });
  const pair = await resolveFfmpeg();
  const ffmpeg = options.ffmpeg ?? pair.ffmpeg;
  const { viewport, seconds, entryDir, composition, warnings } = prepared;
  const { fps, totalFrames, startFrame, videoClock, startSeconds, durationSeconds } = renderTiming(prepared, options);
  const audioInputs = options.cover === true ? [] : audioClipsFor({ composition, entryDir, seconds });
  if (workerPlan.warning !== undefined) warnings.push(workerPlan.warning);
  // Só o render precisa de disco de trabalho; é criado aqui, depois do prepare, e removido no `finally` (ou no exit).
  let preserveCefWorkDir = false;
  const workDir = await mkdtemp(join(tmpdir(), "ff-render-"));

  // Composição com vídeo fora de banda usa uma camada <img>; o compositor de GPU
  // atrasa a textura de forma não determinística. Nesses casos, software.
  const requested = options.gpu ?? "auto";
  const gpu =
    requested === "hardware" || options.vram === true || prepared.manifest === undefined ? requested : "software";
  if (requested === "auto" && gpu === "software" && prepared.manifest !== undefined) {
    warnings.push("composição com vídeo: render forçado em software para manter o frame determinístico");
  }

  const outPath = resolve(options.outPath);
  // A extensão permite inferir o contêiner. Um intermediário por execução evita concorrência no mesmo destino.
  const partialPath = join(dirname(outPath), `.ff-${randomUUID()}.partial${extname(outPath)}`);

  // Ctrl+C não executa `finally`: o handler de exit remove o diretório de frames e a saída parcial.
  const cleanup = (): void => {
    // force:true: ENOENT é esperado aqui (o finally normal ou o rename final já podem ter removido). Outra falha
    // vai para o stderr com o caminho; num handler de exit não há mais para onde propagar.
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch (error) {
      warnCleanup(workDir, error);
    }
    try {
      rmSync(partialPath, { force: true });
    } catch (error) {
      warnCleanup(partialPath, error);
    }
  };
  process.once("exit", cleanup);

  // O FFmpeg do encode por pipe: precisa estar morto antes de o diretório de trabalho ser removido (no Windows,
  // arquivo aberto não se apaga).
  let encoding: EncodeRun<Map<number, string>> | undefined;
  let completed = false;
  try {
    // Encode enquanto captura: os PNGs vão direto para o stdin do FFmpeg, sem passar por disco.
    // Só com `keepWorkDir` (--keep) eles também são gravados em `frames/`, para inspeção.
    const container = containerFor(codec);
    const videoPath = join(workDir, container === "webm" ? "video.webm" : "video.mp4");
    const framesDir = join(workDir, "frames");
    const keepFrames = options.keepWorkDir === true;
    const layered = prepared.layeredSources;
    const page = layered === undefined ? undefined : layeredPage(prepared.compiledHtml);
    const layerManifest: LayeredMediaManifest | undefined = layered === undefined
      ? undefined
      : { layered: true, fps, clips: layered.map(({ timing }) => timing) };
    const candidate = options.vram === true && codec === "av1" && gpu !== "software"
      ? await resolveCefExecutable()
      : undefined;
    const htmlOnly = candidate !== undefined && layered === undefined && !layeredPage(prepared.compiledHtml).hasEmbeddedMedia &&
      await cefSupportsHtmlOnly(candidate, signal);
    const cefExecutable = layerManifest !== undefined || htmlOnly ? candidate : undefined;
    if (cefExecutable === undefined && layered?.some(source => source.frameInterpolation !== undefined)) {
      throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", "câmera lenta interpolada requer o helper CEF/Vulkan");
    }
    if (cefExecutable === undefined && layered?.some(source => source.videoDenoise !== undefined)) {
      throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", "redução de ruído requer o helper CEF/Vulkan");
    }
    if (cefExecutable === undefined && layered?.some(source => source.videoStabilize !== undefined)) {
      throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", "estabilização requer o helper CEF/Vulkan");
    }
    if (cefExecutable === undefined && layered?.some(source => source.videoMatte !== undefined)) {
      throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", "remoção de fundo requer o helper CEF/Vulkan");
    }
    if (cefExecutable === undefined && layered?.some(source => source.videoGrade !== undefined)) {
      throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", "correção de cor requer o helper CEF/Vulkan");
    }
    if (cefExecutable === undefined && layered?.some(({ timing }) => timing.freezeFrame || timing.reversePlayback || timing.speedCurve)) {
      throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", "congelamento, reversão e curva de velocidade de vídeo em GPU requerem o helper CEF/Vulkan");
    }
    if (range !== undefined && options.vram === true && cefExecutable === undefined) throw new RenderError("E_FRAME_RANGE_UNSUPPORTED", "capture", "intervalo VRAM exige CEF disponível");
    if (options.strictVram === true && cefExecutable === undefined) throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", "rota CEF/Vulkan deixou de estar disponível");
    if (options.vram === true && layerManifest !== undefined && cefExecutable === undefined) {
      warnings.push("Captura CEF indisponível para esta combinação: as camadas HTML serão capturadas pelo Chrome e transferidas pela memória do host.");
    }
    if (candidate !== undefined && layered === undefined && !htmlOnly) {
      warnings.push("A rota CEF/Vulkan sem vídeo está indisponível para esta composição; usando a rota integral de captura.");
    }
    const manifest = layerManifest ?? prepared.manifest;
    const layersDir = join(workDir, "layers");
    if (layered !== undefined || htmlOnly) await mkdir(layersDir);
    else if (keepFrames) await mkdir(framesDir, { recursive: true });
    throwIfCanceled(signal, "capture");
    progress("capture", 25, workerPlan.summary);
    let cefRendered = false;
    let videoRoute: NonNullable<RenderResult["videoRoute"]> = layered === undefined ? "integral" : "camadas";
    if (cefExecutable !== undefined) {
      if (!htmlOnly) progress("capture", 25, "CEF: inspeção de geometria e tempos");
      let cefPercent = 25;
      try {
        await renderCefLayers({
          ffmpeg,
          ffprobe: options.ffprobe ?? pair.ffprobe,
          executable: cefExecutable, entry: prepared.entry, entryDir, html: page?.html ?? prepared.compiledHtml, sparse: page?.scripted === false,
          ...(layerManifest === undefined ? {} : { manifest: layerManifest }),
          sources: layered ?? [], viewport, fps, total: totalFrames, startFrame, directory: layersDir,
          outPath: videoPath, preset, warnings, ...signalOption,
          ...(options.targetVideoBitrate === undefined ? {} : { targetVideoBitrate: options.targetVideoBitrate }),
          ...(options.outputSize === undefined ? {} : { outputSize: options.outputSize }),
          ...(options.outputColorProfile === undefined ? {} : { outputColorProfile: options.outputColorProfile }),
          ...(videoClock === undefined ? {} : { videoClock }),
          onMatte: (clipId) => progress("capture", cefPercent, "Gerando máscara de fundo na GPU para " + clipId),
          onEncode: () => { cefPercent = 50; progress("capture", 50, "CEF: captura, composição e AV1 em Vulkan"); },
          onFrames: (phase, count) => {
            const percent = (phase === "scan" ? 25 : 50) + Math.floor(count / totalFrames * 24);
            if (percent <= cefPercent) return;
            cefPercent = percent;
            progress("capture", percent, `${count}/${totalFrames} quadros ${phase === "scan" ? "inspecionados" : "enviados ao encoder"}`);
          },
          onSummary: (message) => progress("capture", 74, message),
        });
        cefRendered = true;
        videoRoute = "cef-vulkan";
      } catch (error) {
        if (error instanceof CefTerminationError) { preserveCefWorkDir = true; throw new CefTerminationError(`${error.message}; diretório de trabalho preservado`, workDir); }
        if (error instanceof LayeredError) throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", error.message);
        throw new RenderError("E_ENCODE", "capture", (error as Error).message);
      }
    }
    let layerCapture: LayeredCapture | undefined;
    if (!cefRendered) {
      const server = await startServer(entryDir, {
        ...(prepared.mediaDir !== undefined ? { mediaRoot: prepared.mediaDir } : {}),
        ...(manifest !== undefined ? { manifest } : {}),
        page: { path: basename(prepared.entry), html: page?.html ?? prepared.compiledHtml },
      });

      const url = `${server.url}${basename(prepared.entry)}`;
      const onRetry = (cause: ClassifiedFailure): void =>
        progress("capture", 25, `repetindo a captura uma vez (${cause.code}): ${cause.message.split(/\r?\n/)[0]}`);
      try {
        if (page !== undefined) {
          progress("capture", 25, "captura da camada HTML");
          layerCapture = await retryOnceIfTransient(() => {
            throwIfCanceled(signal, "capture");
            return captureLayers({
              server, url, viewport, fps, total: totalFrames, workers, gpu,
              sparse: !page.scripted, directory: layersDir, ...signalOption,
              onScan: (scanned) => progress("capture", 25 + Math.floor(scanned / totalFrames * 50), `${scanned}/${totalFrames} frames analisados`),
            });
          }, onRetry);
        } else encoding = await retryOnceIfTransient(
          () => {
            // O retry de falha transitória nunca recomeça uma captura já cancelada; cada tentativa sobe um FFmpeg novo.
            throwIfCanceled(signal, "capture");
            return encodeWhileCapturing({
              ffmpeg,
              args: buildFramePipeArgs({ fps, codec, preset, outPath: videoPath }),
              total: totalFrames,
              maxBuffered: reorderWindow(workers),
              ...signalOption,
              capture: (deliver) =>
                captureFramesInParallel({
                  url,
                  viewport,
                  gpu,
                  fps,
                  frames: [...Array(totalFrames).keys()].map((frame) => frame + startFrame),
                  workers,
                  ...signalOption,
                  serverFailures: server.failures,
                  onFrame: async (frame, png) => {
                    // Lançar aqui derruba o worker; o `finally` do captureFramesInParallel fecha as sessões do Chrome.
                    throwIfCanceled(signal, "capture");
                    if (keepFrames) await writeFile(join(framesDir, `frame_${String(frame - startFrame + 1).padStart(6, "0")}.png`), png);
                    await deliver(frame - startFrame, png);
                  },
                }),
            });
          },
          // A repetição é única e dita a causa; se a segunda tentativa falhar, é a falha dela que sobe.
          onRetry,
          // Erro do FFmpeg (stderr pode citar "timeout") nunca é tratado como falha do browser.
          (error) => error instanceof PipeEncodeError,
        );
      } catch (error) {
        if (error instanceof LayeredError) throw new RenderError("E_LAYERED_UNSUPPORTED", "capture", error.message);
        throw motionFailure(error) ?? fontFailure(error) ?? browserFailure(error) ?? encodeFailure(error) ?? error;
      } finally {
        await server.close();
      }
    }
    const hashes = cefRendered ? new Map<number, string>() : layerCapture?.hashes ?? encoding!.captured;
    throwIfCanceled(signal, "capture");
    progress("capture", 75, layerCapture === undefined ? `${totalFrames} frames` : `${hashes.size} camadas para ${totalFrames} frames`);

    let audioPath: string | undefined;
    if (audioInputs.length > 0) {
      throwIfCanceled(signal, "audio");
      progress("audio", 78, `${audioInputs.length} faixa(s)`);
      // WebM: o mix já sai em Opus (o true peak é medido no stream que vai ao arquivo; o mux só copia). MP4: AAC.
      audioPath = join(workDir, container === "webm" ? "audio.opus" : "audio.m4a");
      try {
        const mixed = await mixAudio({
          ffmpeg,
          clips: audioInputs,
          totalSeconds: durationSeconds,
          startSeconds,
          ...(range === undefined ? {} : { fullSeconds: seconds }),
          outPath: audioPath,
          format: container === "webm" ? "opus" : "aac",
          ...(options.loudness === false || composition.audioNormalization === false ? { loudness: false } : {}),
          ...signalOption,
        });
        warnings.push(...mixed.warnings);
      } catch (error) {
        // O código e o hint do mix (E_AUDIO_TRUE_PEAK) chegam ao render --json, sem virar E_INTERNAL.
        if (error instanceof AudioTruePeakError) throw new RenderError(error.code, "audio", `${error.message} (${error.hint})`);
        throw error;
      }
    }

    // O encode já vinha andando junto da captura: aqui só falta a cauda depois do último frame.
    throwIfCanceled(signal, "encode");
    progress("encode", 80);
    try {
      if (cefRendered) progress("encode", 80, "Vulkan em VRAM da decodificação ao encode");
      else if (layered === undefined || layerCapture === undefined) await encoding!.encoded;
      else {
        let vram = false;
        if (options.vram === true) {
          const reason = codec !== "av1" || gpu === "software"
            ? "a opção requer AV1 e GPU auto ou hardware"
            : await probeLayeredVram(ffmpeg, layered, viewport, fps, preset, layersDir, signal);
          if (reason === undefined) {
            vram = true;
            videoRoute = "vulkan-camadas";
            progress("encode", 80, "Vulkan em VRAM da decodificação ao encode");
          } else {
            const warning = `VRAM indisponível: ${reason}. Usando o render por camadas.`;
            warnings.push(warning);
            progress("encode", 80, warning);
          }
        }
        let av1Nvenc = false;
        if (!vram && codec === "av1" && gpu !== "software") {
          try {
            await run(ffmpeg, [
              "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=s=${viewport.width}x${viewport.height}`,
              "-frames:v", "1", "-c:v", "av1_nvenc", "-f", "null", "-",
            ], { timeout: 15_000, ...signalOption });
            av1Nvenc = true;
          } catch {
            throwIfCanceled(signal, "encode");
            warnings.push("AV1 NVENC indisponível no render por camadas: usando libsvtav1");
          }
        }
        await encodeLayers(ffmpeg, {
          capture: layerCapture, sources: layered, viewport, fps, directory: layersDir,
          outPath: videoPath, codec, preset, av1Nvenc, vram, warnings, ...signalOption,
          onNvdec: (count) => progress("encode", 80, `NVDEC em ${count} fonte(s)`),
        });
      }
    } catch (error) {
      if (error instanceof LayeredError) throw new RenderError("E_LAYERED_UNSUPPORTED", "encode", error.message);
      if (layerCapture !== undefined) {
        throw new RenderError("E_ENCODE", "encode", `a composição por camadas falhou no FFmpeg: ${(error as Error).message}`);
      }
      throw encodeFailure(error) ?? error;
    }
    progress("encode", 90);

    throwIfCanceled(signal, "assemble");
    progress("assemble", 92);
    await mkdir(dirname(outPath), { recursive: true });
    const mux = buildMuxArgs(codec);
    // O helper antigo sinaliza a cor legada no encoder. Atualiza o cabeçalho AV1 e colr no mux de pacotes,
    // pois os valores dos pixels já foram convertidos na GPU.
    const rec709 = options.outputColorProfile === "rec709";
    const cover = options.cover === true;
    // O mux AVIF conhece o layout cromático pela sonda do único pacote AV1. Se a sonda
    // precisar abrir o decoder, ele é explicitamente NVDEC e mantém a saída em CUDA.
    const probeInput = cover
      ? ["-c:v", "av1_cuvid", "-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]
      : rec709 ? ["-nofind_stream_info"] : [];
    const assembleArgs = [
      "-hide_banner", "-loglevel", "error", ...probeInput, "-i", videoPath,
      ...(audioPath === undefined ? ["-c", "copy"] : ["-i", audioPath, "-c:v", "copy", "-c:a", "copy"]),
      ...(rec709 ? [
        "-bsf:v", "av1_metadata=color_primaries=1:transfer_characteristics=1:matrix_coefficients=1:color_range=tv",
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
      ] : []),
      ...(cover ? ["-map", "0:v:0", "-frames:v", "1", "-f", "avif"] : mux), "-y", partialPath,
    ];
    try {
      await run(ffmpeg, assembleArgs, { maxBuffer: 64 << 20, ...signalOption }).catch(error => {
        if (cover) throw new RenderError("E_COVER_MUX", "assemble", "o FFmpeg não conseguiu empacotar a capa AVIF a partir do quadro AV1 Vulkan");
        throw error;
      });
      // Última chance de cancelar: depois da publicação, o arquivo final existe.
      throwIfCanceled(signal, "assemble");
      await protectOutputSources(outPath, timedClips(composition).map(({ clip }) => clip).filter(clip => (clip.tag === "video" || clip.tag === "audio") && clip.mediaSrc !== undefined).map(clip => resolve(entryDir, clip.mediaSrc!)), "assemble");
      throwIfCanceled(signal, "assemble");
      await publishOutput(partialPath, outPath, options.overwrite !== false);
    } catch (error) {
      // Falha ou cancelamento nunca deixa `.partial` nem toca num arquivo antigo; o erro segue para o chamador.
      // force:true: o .partial pode nem ter sido criado. Falha de remoção vai ao stderr e não troca o erro original.
      const removal = await removeTree(partialPath, { recursive: false, missingOk: true });
      if (removal !== undefined) warnCleanup(partialPath, removal);
      throw error;
    }
    if (options.overwrite === false) {
      const removal = await removeTree(partialPath, { recursive: false, missingOk: true });
      if (removal !== undefined) warnings.push(cleanupWarning(partialPath, removal));
    }
    progress("assemble", 100, outPath);

    completed = true;
    return {
      outPath,
      frames: totalFrames,
      durationSeconds,
      codec,
      preset,
      hasAudio: audioPath !== undefined,
      warnings,
      hashes,
      workDir,
      videoRoute,
      outputSize: options.outputSize ?? viewport,
      outputFps: fps,
      ...(options.outputColorProfile === undefined ? {} : { outputColorProfile: options.outputColorProfile }),
    };
  } finally {
    await encoding?.kill();
    // Chegou ao finally: o handler de exit (só para Ctrl+C) acabou. Com --keep ele também não pode ficar, senão apaga
    // a pasta guardada quando o processo sai.
    process.removeListener("exit", cleanup);
    if (options.keepWorkDir !== true && !preserveCefWorkDir) {
      // O render já terminou: falha ao remover o workDir não derruba o resultado. Com sucesso vira item em
      // `warnings` (o mesmo array devolvido); com o corpo falho vai ao stderr e o erro original sobe.
      const removal = await removeTree(workDir);
      if (removal !== undefined) {
        if (completed) warnings.push(cleanupWarning(workDir, removal));
        else warnCleanup(workDir, removal);
      }
    }
  }
}
