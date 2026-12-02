// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { open, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { buildMuxArgs, buildVideoArgs } from "@frankframes/encode";
import type { Preset, VideoCodec } from "@frankframes/encode";
import type { LayeredMediaManifest, Viewport } from "@frankframes/engine";
import type { Fps, RawClip } from "@frankframes/contract";
import { clipSourceTimeAt } from "@frankframes/contract";
import type { GradeShader } from "./video-grade.ts";
import { compositeVideoFilters, videoCompositeShader } from "./video-composite.ts";
import type { CompositeFrame } from "./video-composite.ts";
import { planVideoFrames, reverseWindowFrames } from "./video-timing.ts";
import { experimentalVideoTranslationSequenceShader } from "./video-translation-shader.ts";
import { videoBaseOpacityShader } from "./video-base-opacity.ts";
import { measureCameraMotion, stabilizationShader, stabilizeTrajectory } from "./video-stabilization.ts";
import { generatePersonMatte, matteCompositeShader } from "./video-person-matte.ts";
import { denoiseVulkan } from "./video-denoise.ts";
import { LayeredError, layerName } from "./layered-capture.ts";
import type { GlassRegion, LayeredCapture, ProgressFrame, VideoFrame } from "./layered-capture.ts";
import { colorShader, glassShader, progressShader, rgbVulkan, uploadRgba, vulkanBitrate, vulkanDecodeArgs, vulkanDeviceArgs, vulkanEncoderArgs, vulkanOutputFilter, vulkanOverlay, vulkanRotation } from "./layered-vram.ts";
import type { OutputColorProfile } from "./layered-vram.ts";
import type { CssVideoFilter } from "./layered-vram.ts";

const run = promisify(execFile);
const CUDA_DEVICE = "ffdecode";
const CUDA_DEVICE_ARGS = ["-init_hw_device", `cuda=${CUDA_DEVICE}:0`];
const NVDEC_ARGS = ["-hwaccel", "cuda", "-hwaccel_device", CUDA_DEVICE, "-hwaccel_output_format", "nv12"];

export function cropForVideo(video: VideoFrame, source: Viewport, viewport: Viewport): [number, number, number, number] {
  // O trace PaintImage do Chrome pinado mostrou layout em passos de 1/64 px.
  // O destino inteiro volta à fonte fracionária, sem arredondar o recorte do vídeo.
  const unit = (value: number): number => Math.trunc(value * 64 + Math.sign(value) * 1e-9) / 64;
  const margin = 1 - 1 / video.zoom;
  const left = unit(source.width * margin * video.fx);
  const top = unit(source.height * margin * video.fy);
  const viewWidth = source.width - left - unit(source.width * margin * (1 - video.fx));
  const viewHeight = source.height - top - unit(source.height * margin * (1 - video.fy));
  const scale = Math.max(viewport.width / viewWidth, viewport.height / viewHeight);
  const fittedWidth = video.fit === "fill" ? viewport.width : unit(viewWidth * scale);
  const fittedHeight = video.fit === "fill" ? viewport.height : unit(viewHeight * scale);
  const axis = (view: number, natural: number, fitted: number, size: number, inset: number, position: number): [number, number] => {
    const ratio = fitted / view;
    const origin = unit((size - fitted) * position) - unit(inset * ratio);
    const span = Math.round(origin + unit(natural * ratio)) - Math.round(origin);
    return [natural * size / span, -Math.round(origin) * natural / span];
  };
  const [width, x] = axis(viewWidth, source.width, fittedWidth, viewport.width, left, video.position[0]);
  const [height, y] = axis(viewHeight, source.height, fittedHeight, viewport.height, top, video.position[1]);
  return [width, height, x, y];
}

function frameExpression<T>(values: T[], variable: "n" | "N", indexOf: (value: T, index: number) => number, format: (value: T) => string): string {
  const expression = (first: number, end: number): string => {
    if (end - first === 1) return format(values[first]!);
    const mid = Math.floor((first + end) / 2);
    return `if(lt(${variable},${indexOf(values[mid]!, mid)}),${expression(first, mid)},${expression(mid, end)})`;
  };
  return expression(0, values.length);
}

function parseVideoFilters(css: string): CssVideoFilter[] {
  if (css === "none") return [];
  return css.split(" ").map((token) => {
    const match = /^(contrast|brightness|saturate)\(([\d.]+)\)$/.exec(token);
    if (match === null) throw new LayeredError(`filtro do vídeo incompatível: ${css}`);
    return { kind: match[1] as CssVideoFilter["kind"], amount: Number(match[2]) };
  });
}

export function videoColorFilters(css: string): string[] {
  const filters: string[] = [];
  for (const { kind, amount } of parseVideoFilters(css)) {
    if (kind === "saturate") {
      const weights = [0.213, 0.715, 0.072];
      const mixer = [..."rgb"].flatMap((out, row) => [..."rgb"].map((channel, column) => {
        const coefficient = weights[column]! * (1 - amount) + (row === column ? amount : 0);
        if (Math.abs(coefficient) > 2) throw new LayeredError(`saturação incompatível: ${amount}`);
        return `${out}${channel}=${coefficient.toFixed(8)}`;
      }));
      filters.push(`colorchannelmixer=${mixer.join(":")}`);
    } else {
      const value = kind === "contrast" ? `(val-127.5)*${amount}+127.5` : `val*${amount}`;
      const channels = [..."rgb"].map((channel) => `${channel}='clip(floor((${value})+0.5),0,255)'`);
      filters.push(`lutrgb=${channels.join(":")}`);
    }
  }
  return filters;
}

function frameList(entries: ReadonlyMap<number, string>, fps: Fps, total: number): string {
  const ordered = [...entries].sort(([a], [b]) => a - b);
  const list = ["ffconcat version 1.0"];
  const micros = (frame: number): number => Math.round(frame * fps.den * 1e6 / fps.num);
  for (const [index, [frame, path]] of ordered.entries()) {
    const next = ordered[index + 1]?.[0] ?? total;
    const duration = (micros(next) - micros(frame)) / 1e6;
    list.push(`file '${path}'`, `option framerate ${fps.num}/${fps.den}`, `duration ${duration.toFixed(6)}`);
  }
  const path = ordered.at(-1)![1];
  // O último demuxer precisa de um pacote no tempo final para o fps repetir até lá.
  list.push(`file '${path}'`, `option framerate ${fps.num}/${fps.den}`);
  return `${list.join("\n")}\n`;
}

export function glassMask(width: number, height: number, regions: GlassRegion[]): Buffer {
  const pixels = Buffer.alloc(width * height);
  for (const region of regions) {
    const x = region.x / 2;
    const y = region.y / 2;
    const halfWidth = region.width / 4;
    const halfHeight = region.height / 4;
    const radius = Math.min(region.radius / 2, halfWidth, halfHeight);
    const right = Math.min(width, Math.ceil(x + 2 * halfWidth + 1));
    const bottom = Math.min(height, Math.ceil(y + 2 * halfHeight + 1));
    for (let row = Math.max(0, Math.floor(y) - 1); row < bottom; row += 1) {
      const dy = Math.abs(row + 0.5 - y - halfHeight) - halfHeight + radius;
      for (let col = Math.max(0, Math.floor(x) - 1); col < right; col += 1) {
        const dx = Math.abs(col + 0.5 - x - halfWidth) - halfWidth + radius;
        const edge = Math.sqrt(Math.max(dx, 0) ** 2 + Math.max(dy, 0) ** 2) + Math.min(Math.max(dx, dy), 0) - radius;
        const alpha = Math.max(0, Math.min(1, 0.5 - edge)) * region.opacity;
        const index = row * width + col;
        pixels[index] = Math.round(pixels[index]! * (1 - alpha) + 255 * alpha);
      }
    }
  }
  return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), pixels]);
}

async function writeProgress(path: string, frames: Array<ProgressFrame | undefined>, first: ProgressFrame, signal?: AbortSignal): Promise<void> {
  const { x, y, width, height } = first;
  const buffer = Buffer.alloc(width * height * 4);
  const output = await open(path, "w");
  try {
    for (const frame of frames) {
      signal?.throwIfAborted();
      buffer.fill(0);
      if (frame !== undefined) {
        if (frame.x !== x || frame.y !== y || frame.width !== width || frame.height !== height) {
          throw new LayeredError("a faixa de progresso separada precisa manter a mesma caixa");
        }
        const radius = Math.min(frame.radius, width / 2, height / 2);
        for (let row = 0; row < height; row += 1) {
          const dy = Math.abs(row + 0.5 - height / 2) - height / 2 + radius;
          for (let col = 0; col < Math.ceil(frame.fill); col += 1) {
            const dx = Math.abs(col + 0.5 - width / 2) - width / 2 + radius;
            const edge = Math.sqrt(Math.max(dx, 0) ** 2 + Math.max(dy, 0) ** 2) + Math.min(Math.max(dx, dy), 0) - radius;
            const coverage = Math.max(0, Math.min(1, frame.fill - col, 0.5 - edge));
            const index = 4 * (row * width + col);
            buffer[index] = frame.rgba[0];
            buffer[index + 1] = frame.rgba[1];
            buffer[index + 2] = frame.rgba[2];
            buffer[index + 3] = Math.round(frame.rgba[3] * coverage);
          }
        }
      }
      let offset = 0;
      while (offset < buffer.length) offset += (await output.write(buffer, offset)).bytesWritten;
    }
  } finally {
    await output.close();
  }
}

export interface LayeredSource {
  timing: LayeredMediaManifest["clips"][number];
  input: string;
  /** Duração visual sondada, usada para não estender congelamentos fora da fonte. */
  sourceDuration?: number;
  frameInterpolation?: NonNullable<RawClip["frameInterpolation"]>;
  interpolationWindow?: { elapsed: number; duration: number };
  videoDenoise?: number;
  videoStabilize?: number;
  stabilizationWindow?: { elapsed: number; duration: number };
  videoMatte?: number;
  videoGrade?: GradeShader;
  videoBlur?: number;
}

/** Curva de taxa constante não muda a amostragem: a fase visual pode ser unida. */
function constantSpeedCurve(timing: LayeredSource["timing"]): boolean {
  return timing.speedCurve === undefined || timing.speedCurve.points.every(point => point.rate === timing.playbackRate);
}

/** A união só preserva estabilização quando as metades compartilham a mesma janela autoral. */
export function sameStabilizationWindow(a: LayeredSource, b: LayeredSource): boolean {
  if (a.videoStabilize !== b.videoStabilize) return false;
  if (a.videoStabilize === undefined) return true;
  const x=a.stabilizationWindow,y=b.stabilizationWindow;
  if (!x || !y) return false;
  const origin=(source:LayeredSource,elapsed:number)=>({start:source.timing.start-elapsed,offset:source.timing.offset-elapsed*source.timing.playbackRate});
  const left=origin(a,x.elapsed),right=origin(b,y.elapsed);
  return Math.abs(x.duration-y.duration)<1e-8 && Math.abs(left.start-right.start)<1e-8 && Math.abs(left.offset-right.offset)<1e-8;
}

interface LayeredEncodeOptions {
  ffmpeg?: string;
  ffprobe?: string;
  startFrame?: number;
  videoClock?: NonNullable<Parameters<typeof planVideoFrames>[5]>;
  capture: LayeredCapture;
  sources: LayeredSource[];
  viewport: Viewport;
  fps: Fps;
  directory: string;
  outPath: string;
  codec: VideoCodec;
  preset: Preset;
  targetVideoBitrate?: number;
  outputSize?: Viewport;
  outputColorProfile?: OutputColorProfile;
  av1Nvenc?: boolean;
  vram?: boolean;
  signal?: AbortSignal;
  warnings: string[];
  onNvdec?: (sources: number) => void;
  onMatte?: (clipId: string) => void;
}

type ProbeRunner = (file: string, args: string[], options: { timeout: number; maxBuffer: number; windowsHide: boolean; signal?: AbortSignal }) => Promise<unknown>;

export async function probeLayeredVram(
  ffmpeg: string, sources: LayeredSource[], viewport: Viewport, fps: Fps, preset: Preset, directory: string, signal?: AbortSignal,
  execute: ProbeRunner = run, delivery: Pick<LayeredEncodeOptions, "targetVideoBitrate" | "outputColorProfile"> = {},
): Promise<string | undefined> {
  const probe = { timeout: 20_000, maxBuffer: 2 << 20, windowsHide: true, ...(signal === undefined ? {} : { signal }) };
  const common = ["-hide_banner", "-loglevel", "error", "-xerror", ...vulkanDeviceArgs];
  const file = join(directory, "probe-vram.mp4");
  let stage: "codificação" | "decodificação" = "codificação";
  try {
    // O teste gera só uma textura mínima no host. Valida as dimensões de saída depois da escala na GPU.
    const filter = `format=nv12,hwupload,format=vulkan,${vulkanOutputFilter(viewport, delivery.outputColorProfile)}`;
    await execute(ffmpeg, [
      ...common, "-f", "lavfi", "-i", `testsrc2=s=32x32:r=${fps.num}/${fps.den}`,
      "-vf", filter, "-frames:v", "12",
      ...vulkanEncoderArgs(viewport, fps, preset, delivery.targetVideoBitrate), "-y", file,
    ], probe);
    stage = "decodificação";
    await execute(ffmpeg, [...common, ...vulkanDecodeArgs, "-i", file, "-map", "0:v:0", "-c:v", "av1_vulkan", "-bf", "0", "-an", "-f", "null", "-"], probe);
  } catch (error) {
    signal?.throwIfAborted();
    const stderr = typeof error === "object" && error !== null && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
    if (stage === "codificação" && /(?:invalid|unsupported|not supported|too (?:small|large)).{0,80}(?:dimension|resolution|width|height)|(?:dimension|resolution|width|height).{0,80}(?:invalid|unsupported|not supported|too (?:small|large))|input of \d+x\d+ too (?:small|large) for encoder limits/i.test(stderr)) {
      return `falha na codificação AV1 Vulkan em ${viewport.width}x${viewport.height}: resolução rejeitada pelo encoder; ajuste a resolução de saída`;
    }
    if (stage === "decodificação") return "falha na decodificação AV1 Vulkan ou na reencodificação do arquivo gerado pela sonda; confira o suporte da GPU e do driver";
    return `falha na codificação AV1 da sonda Vulkan; confira o suporte da GPU e do driver à resolução ${viewport.width}x${viewport.height}`;
  } finally {
    await rm(file, { force: true });
  }
  const unique = new Map(sources.map((source) => [source.input, source.timing.orientation]));
  for (const [input, orientation] of unique) {
    try {
      await execute(ffmpeg, [
        ...common, ...vulkanDecodeArgs, "-noautorotate", "-i", input, "-map", "0:v:0",
        "-vf", [...vulkanRotation(orientation.rotation, orientation.displayWidth, orientation.displayHeight), ...(orientation.mirrored ? ["vflip_vulkan"] : []), "scale_vulkan=w=256:h=256:format=nv12", "format=vulkan"].join(","),
        "-c:v", "av1_vulkan", "-an", "-frames:v", "1", "-f", "null", "-",
      ], probe);
    } catch {
      signal?.throwIfAborted();
      return "falha na decodificação Vulkan de uma fonte de vídeo; verifique seu codec e o suporte da GPU";
    }
  }
  const checks = [
    { enabled: sources.some(source => source.frameInterpolation !== undefined), filter: "fruc_vulkan=fps=48:perf=fast", frames: "4",
      failure: "fluxo óptico Vulkan indisponível; confira o suporte do driver ao VK_NV_optical_flow" },
    { enabled: sources.some(source => source.videoDenoise !== undefined), filter: denoiseVulkan(2), frames: "2",
      failure: "redução de ruído Vulkan indisponível no FFmpeg ou no driver selecionado" },
    { enabled: sources.some(source => (source.videoBlur ?? 0) > 0), filter: `libplacebo=${rgbVulkan},gblur_vulkan=sigma=2:size=13`, frames: "1",
      failure: "desfoque Vulkan indisponível no FFmpeg ou no driver selecionado" },
  ];
  for (const check of checks.filter(item => item.enabled)) {
    try {
      await execute(ffmpeg, [...common, "-f", "lavfi", "-i", "testsrc2=s=64x64:r=24:d=0.25",
        "-vf", "format=nv12,hwupload," + check.filter, "-frames:v", check.frames, "-f", "null", "-"], probe);
    } catch {
      signal?.throwIfAborted();
      return check.failure;
    }
  }
  return undefined;
}

function runLayeredFfmpeg(
  ffmpeg: string, args: string[], directory: string, signal: AbortSignal | undefined,
  step: string, total: number, strictStderr: boolean,
): Promise<void> {
  // Depois de abortar, espere o close antes de liberar os arquivos que o FFmpeg lê.
  return new Promise((resolve, reject) => {
    const child = execFile(ffmpeg, args, {
      cwd: directory, windowsHide: true, maxBuffer: 16 << 20,
      ...(signal === undefined ? {} : { signal }),
    }, (error, output, stderr) => {
      const settle = (): void => {
        const reported = [...output.matchAll(/^frame=(\d+)\r?$/gm)].at(-1)?.[1];
        const diagnostic = stderr.trim();
        if (error?.name === "AbortError") reject(error);
        else if (error !== null || (strictStderr && diagnostic !== "")) {
          const status = child.signalCode === null ? `código ${error?.code ?? child.exitCode ?? "desconhecido"}`
            : `sinal ${child.signalCode}`;
          const detail = diagnostic || (child.pid === undefined ? error?.message : undefined) || "sem mensagem no stderr";
          reject(new Error(`FFmpeg na etapa de ${step} (${status}, ${reported ?? "0"} de ${total} frames): ${detail}`, { cause: error }));
        } else if (Number(reported) !== total) {
          reject(new Error(`FFmpeg confirmou ${reported ?? "nenhum"} de ${total} frames na etapa de ${step}`));
        } else resolve();
      };
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) settle();
      else child.once("close", settle);
    });
    const kill = (): void => { child.kill(); };
    process.prependOnceListener("exit", kill);
    child.once("close", () => process.removeListener("exit", kill));
  });
}

async function layerFiles(ffmpeg: string, options: LayeredEncodeOptions): Promise<Map<number, string>> {
  const { hashes, rgbFrames } = options.capture;
  const names = new Map([...hashes.keys()].map((frame) => [frame, layerName(frame)]));
  if (rgbFrames.size === 0 || rgbFrames.size === names.size) return names;

  // O decoder do concat precisa entregar um formato fixo. A troca RGB ↔ RGBA
  // reinicia o grafo inteiro antes que o filtro format=rgba receba o frame.
  const frames = [...rgbFrames].sort((a, b) => a - b);
  const input = "png-opacos.ffconcat";
  await writeFile(join(options.directory, input), frameList(
    new Map(frames.map((frame, index) => [index, layerName(frame)])), options.fps, frames.length,
  ));
  await runLayeredFfmpeg(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-xerror", "-nostats", "-progress", "pipe:1",
    "-f", "concat", "-safe", "0", "-i", input, "-vf", "format=rgba", "-fps_mode", "passthrough",
    "-frames:v", String(frames.length), "-c:v", "png", "-start_number", "0", "-y", "rgba-%06d.png",
  ], options.directory, options.signal, "normalização dos PNGs", frames.length, true);
  for (const [index, frame] of frames.entries()) names.set(frame, `rgba-${String(index).padStart(6, "0")}.png`);
  return names;
}

export async function encodeLayers(ffmpeg: string, options: LayeredEncodeOptions): Promise<void> {
  const nvdec = new Set<string>();
  if (options.av1Nvenc === true && options.vram !== true) {
    for (const input of new Set(options.sources.map((source) => source.input))) {
      options.signal?.throwIfAborted();
      try {
        const { stderr } = await run(ffmpeg, [
          "-hide_banner", "-loglevel", "debug", ...CUDA_DEVICE_ARGS, ...NVDEC_ARGS,
          "-i", input, "-map", "0:v:0", "-an", "-frames:v", "1", "-f", "null", "-",
        ], {
          timeout: 15_000, maxBuffer: 2 << 20, windowsHide: true,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        });
        if (stderr.includes("Format cuda chosen by get_format()")) nvdec.add(input);
        else options.warnings.push(`NVDEC não confirmado para ${basename(input)}: usando decodificação por CPU`);
      } catch {
        options.signal?.throwIfAborted();
        options.warnings.push(`NVDEC indisponível para ${basename(input)}: usando decodificação por CPU`);
      }
    }
  }
  if (nvdec.size > 0) options.onNvdec?.(nvdec.size);
  const names = await layerFiles(ffmpeg, options);
  const args = await buildLayeredArgs(options, nvdec, names);
  const step = options.vram === true ? "composição e encode Vulkan" : "composição e encode por camadas";
  await runLayeredFfmpeg(ffmpeg, args, options.directory, options.signal, step,
    options.capture.frames.length, options.vram === true);
}

interface CefSource {
  label: string;
  path: string;
}

export async function writeCefRenderPlan(options: LayeredEncodeOptions): Promise<void> {
  const sources: CefSource[] = [];
  let graph: string;
  if (options.sources.length === 0) {
    graph = `[cefhtml]setparams=colorspace=gbr:color_trc=iec61966-2-1:color_primaries=bt709,${vulkanOutputFilter(options.outputSize, options.outputColorProfile)}[out]\n`;
  } else {
    await buildLayeredArgs({ ...options, vram: true }, new Set(), new Map(), sources);
    graph = await readFile(join(options.directory, "layers.filter"), "utf8");
  }
  const fields = [
    "frankframes-cef-v1", options.outPath,
    String(options.targetVideoBitrate ?? vulkanBitrate(options.outputSize ?? options.viewport, options.fps, options.preset)), options.capture.background ? "1" : "0",
    String(sources.length), ...sources.flatMap(({ label, path }) => [label, path]),
  ];
  if (fields.some((field) => /[\x00\r\n]/.test(field))) throw new LayeredError("caminho inválido no plano CEF");
  await writeFile(join(options.directory, "cef.plan"), `${fields.join("\n")}\n${graph}`);
}

/** O tempo de cada trecho é o dos frames visíveis, medido no mesmo seek usado para o HTML. */
async function buildLayeredArgs(
  options: LayeredEncodeOptions, nvdec: ReadonlySet<string>, names: ReadonlyMap<number, string>,
  cefSources?: CefSource[],
): Promise<string[]> {
  const { frames } = options.capture;
  const composite = frames.some(({ videoLayers }) => videoLayers?.some(layer => layer.video.overlay !== undefined));
  const baseOpacityActive = frames.some(frame => frame.baseOpacity !== undefined);
  const baseCompositionActive = baseOpacityActive || frames.some(frame => frame.video.translation !== undefined);
  const baseBackground = baseCompositionActive && frames.some(frame => frame.baseBackground !== undefined);
  const translated = frames.some(({ video, bottomVideo, videoLayers }) =>
    [video, bottomVideo, ...(videoLayers?.map((layer) => layer.video) ?? [])].some((item) => item?.translation !== undefined));
  if (translated && !composite && (cefSources === undefined || (!baseCompositionActive && !frames.some(({ videoLayers }) => videoLayers?.length === 2)) || frames.some(({ bottomVideo }) => bottomVideo !== undefined)))
    throw new LayeredError("translação exige CEF e duas fontes compatíveis");
  const { sources, viewport, fps, directory } = options;
  const vram = options.vram === true;
  const rate = `${fps.num}/${fps.den}`;
  const graph: string[] = [];
  const inputs: string[] = [];
  const stacked = frames.some(({ bottomVideo }) => bottomVideo !== undefined);
  const blended = frames.some(({ videoLayers }) => videoLayers !== undefined);
  if (blended && (!vram || stacked || (composite && cefSources === undefined) || frames.some(frame => frame.videoLayers !== undefined &&
      ((!composite && frame.videoLayers.length !== 2) || frame.videoLayers.length < 2 || frame.videoLayers[0]!.opacity !== (frame.baseOpacity ?? 1) ||
        frame.videoLayers.some(({ opacity }) => !Number.isFinite(opacity) || opacity < 0 || opacity > 1)))))
    throw new LayeredError("sobreposição exige vídeos válidos e Vulkan");
  if (stacked && (viewport.height % 2 !== 0 || frames.some(({ bottomVideo }) => bottomVideo === undefined))) {
    throw new LayeredError("o retrato empilhado exige dois painéis e altura par em toda a composição");
  }
  const panelViewport = { width: viewport.width, height: stacked ? viewport.height / 2 : viewport.height };
  const sequences: Array<Array<VideoFrame | undefined>> = [frames.map(({ video }) => video)];
  if (stacked) sequences.push(frames.map(({ bottomVideo }) => bottomVideo!));
  if (composite) {
    const count = frames.reduce((max, frame) => Math.max(max, frame.videoLayers?.length ?? 1), 1);
    for (let layer = 1; layer < count; layer++) sequences.push(frames.map(frame => frame.videoLayers?.[layer]?.video));
  } else if (blended) sequences.push(frames.map(({ video, videoLayers }) => videoLayers?.[1]?.video ?? video));
  const [topSource, bottomSource] = stacked ? sequences.map((sequence) => {
    const id = sequence[0]?.clipId;
    return sequence.every(item => item?.clipId === id) ? sources.find(({ timing }) => timing.clipId === id) : undefined;
  }) : [];
  // Um único decoder alimenta os dois recortes quando ambos mostram o mesmo trecho.
  const shared = topSource !== undefined && bottomSource !== undefined && topSource.input === bottomSource.input &&
    !topSource.timing.reversePlayback && !bottomSource.timing.reversePlayback && !topSource.timing.speedCurve && !bottomSource.timing.speedCurve &&
    topSource.timing.start === bottomSource.timing.start && topSource.timing.duration === bottomSource.timing.duration &&
    topSource.timing.offset === bottomSource.timing.offset && topSource.timing.playbackRate === bottomSource.timing.playbackRate &&
    topSource.timing.freezeFrame === bottomSource.timing.freezeFrame;
  let stream = 0;
  let segment = 0;
  const videoLabels: string[] = [];
  const cameraMotion = new Map<string, Awaited<ReturnType<typeof measureCameraMotion>>>();
  const gradeFiles = new Set<string>();
  const sourcesById = new Map(sources.map(source => [source.timing.clipId, source]));
  for (const [panel, sequence] of sequences.entries()) {
    const segments: string[] = [];
    const paddingFrames: number[] = [];
    const multiSegment = sequence.some((frame, index) => index > 0 && frame?.clipId !== sequence[index - 1]?.clipId) ||
      sequence.some(frame => frame && sourcesById.get(frame.clipId)?.timing.reversePlayback);
    const needsConcatPadding = blended || multiSegment;
    const firstVisible = sequence.findIndex(item => item !== undefined);
    for (let first = firstVisible; first >= 0 && first < sequence.length;) {
      options.signal?.throwIfAborted();
      const initial = sequence[first]!;
      const found = sourcesById.get(initial.clipId);
      if (found === undefined) throw new LayeredError(`vídeo sem fonte: ${initial.clipId}`);
      let source: LayeredSource = found;
      let end = first + 1;
      let tail = source;
      const orientation = source.timing.orientation;
      const limit = source.timing.reversePlayback ? first + reverseWindowFrames(orientation.displayWidth, orientation.displayHeight) : sequence.length;
      while (end < sequence.length && end < limit) {
        const current = sequence[end];
        if (!current) break;
        if (current.clipId === sequence[end - 1]!.clipId) { end += 1; continue; }
        const next = sourcesById.get(current.clipId);
        const sameInterpolationWindow = !next || source.frameInterpolation === undefined ||
          (!source.interpolationWindow && !next.interpolationWindow) ||
          (source.interpolationWindow !== undefined && next.interpolationWindow !== undefined &&
            Math.abs(source.interpolationWindow.duration - next.interpolationWindow.duration) < 1e-8 &&
            Math.abs((source.timing.start - source.interpolationWindow.elapsed) - (next.timing.start - next.interpolationWindow.elapsed)) < 1e-8 &&
            Math.abs((source.timing.offset - source.interpolationWindow.elapsed * source.timing.playbackRate) -
              (next.timing.offset - next.interpolationWindow.elapsed * next.timing.playbackRate)) < 1e-8);
        if (!next || source.timing.reversePlayback || next.timing.reversePlayback || source.timing.freezeFrame || next.timing.freezeFrame ||
            !constantSpeedCurve(source.timing) || !constantSpeedCurve(next.timing) || source.frameInterpolation !== next.frameInterpolation || next.input !== source.input || current.filter !== initial.filter ||
            !sameInterpolationWindow || !sameStabilizationWindow(source, next) ||
            next.videoDenoise !== source.videoDenoise || next.videoStabilize !== source.videoStabilize || next.videoMatte !== source.videoMatte || next.videoGrade?.key !== source.videoGrade?.key ||
            next.timing.playbackRate !== source.timing.playbackRate ||
            JSON.stringify(next.timing.orientation) !== JSON.stringify(source.timing.orientation) ||
            Math.abs(next.timing.start - (tail.timing.start + tail.timing.duration)) > 1e-6 ||
            Math.abs(next.timing.offset - (tail.timing.offset + tail.timing.duration * tail.timing.playbackRate)) > 1e-6) break;        let nextEnd = end + 1;
        while (nextEnd < sequence.length && sequence[nextEnd]?.clipId === current.clipId && sequence[nextEnd]!.filter === initial.filter) nextEnd++;
        const combined: LayeredSource = { ...source, timing: { ...source.timing, duration: next.timing.start + next.timing.duration - source.timing.start } };
        const absoluteFrame = (item: LayeredSource, frame: number) => {
          const plan = planVideoFrames(item.timing, fps, frame, frame + 1, options.startFrame ?? 0, options.videoClock);
          return plan.seekFrame + plan.requested[0]!.raw;
        };
        // Aumentar a duração da primeira fonte não pode remover um clamp que
        // afetava seu último quadro; a seleção é monotônica antes da borda.
        let sameFrames = absoluteFrame(source, end - 1) === absoluteFrame(combined, end - 1);
        for (let frame = end; frame < nextEnd; frame++) if (absoluteFrame(next, frame) !== absoluteFrame(combined, frame)) { sameFrames = false; break; }
        if (!sameFrames) break;
        source = combined; tail = next; end = nextEnd;
      }
      let nextFirst = end;
      while (nextFirst < sequence.length && sequence[nextFirst] === undefined) nextFirst++;
      const lead = first === firstVisible ? firstVisible : 0;
      const tailPad = nextFirst - end;
      // Os vazios ficam transparentes no compositor. Repete a textura vizinha sem abrir outra fonte.
      const padding = lead || tailPad ? `,tpad=start=${lead}:start_mode=clone:stop=${tailPad}:stop_mode=clone` : "";
      const index = segment++;
      const { displayWidth, displayHeight } = source.timing.orientation;
      const crops: string[][] = [];
      for (let frame = first; frame < end; frame += 1) {
        const current = sequence[frame]!;
        if (current.filter !== initial.filter) throw new LayeredError(`filtro variável no vídeo ${initial.clipId}`);
        const rect = current.overlay?.rect;
        const target = rect ? { width: rect[2] * viewport.width, height: rect[3] * viewport.height } : panelViewport;
        crops.push(cropForVideo(current, { width: displayWidth, height: displayHeight }, target).map((value) => value.toFixed(8)));
      }
      const crop = ["crop_w", "crop_h", "crop_x", "crop_y"].map((field, column) => {
        const changes = crops.flatMap((frame, index) => frame[column] === crops[index - 1]?.[column]
          ? [] : [{ value: frame[column]!, index }]);
        return `${field}='${frameExpression(changes, "n", ({ index }) => index, ({ value }) => value)}'`;
      }).join(":");
      const interpolation = source.frameInterpolation;
      const sampleFps = interpolation === undefined ? undefined : { num: Math.ceil(fps.num / fps.den / source.timing.playbackRate - 1e-8), den: 1 };
      const interpolationTiming = source.interpolationWindow ? {
        ...source.timing,
        start: source.timing.start - source.interpolationWindow.elapsed,
        offset: source.timing.offset - (source.timing.reversePlayback ?
          source.interpolationWindow.duration - source.timing.duration - source.interpolationWindow.elapsed : source.interpolationWindow.elapsed) * source.timing.playbackRate,
        duration: source.interpolationWindow.duration,
      } : source.timing;
      const sampling = sampleFps === undefined ? source.timing : { ...interpolationTiming, offset: 0 };
      const { seekFrame, sourceEnd, requested, reverseWindow } = planVideoFrames(sampling, fps, first, end, options.startFrame ?? 0, options.videoClock, sampleFps);
      const begin = requested[0]!.raw;
      // A extração de referência aplica fps antes de -ss. O trim preserva a fase dessa grade.
      const reuse = shared && panel === 1;
      const slot = reuse ? 0 : stream++;
      const cefInput = `cefv${slot}`;
      if (!reuse) {
        if (cefSources !== undefined) cefSources.push({ label: cefInput, path: source.input });
        else {
          if (vram) inputs.push(...vulkanDecodeArgs);
          else if (nvdec.has(source.input)) inputs.push(...NVDEC_ARGS);
          inputs.push(...(vram ? ["-noautorotate", "-display_rotation", "0"] : ["-autorotate"]), "-threads", "2", "-i", source.input);
        }
      }
      const label = `v${index}`;
      const count = end - first;
      const timing: string[] = [];
      const sparse = requested.some(({ raw }, index) => raw - begin !== index);
      if (!reverseWindow && sparse) {
        const select = frameExpression(requested, "n", ({ raw }) => raw - begin, ({ raw }) => `eq(n,${raw - begin})`);
        timing.push(`select='${select}'`);
      }
      const explicitClock = options.videoClock !== undefined || sampleFps !== undefined;
      if (explicitClock) timing.push("settb=1/90000");
      if (requested.some(({ output }, index) => output !== index) || explicitClock) {
        const pts = frameExpression(requested, "N", (_, index) => index, ({ output }) => String(output));
        // Sem duração após o último PTS, fps pode descartá-lo e o tpad posterior clona o quadro anterior.
        const expression = explicitClock ? `(${pts})/(${rate}*TB)` : pts;
        timing.push(`setpts='${expression}'`, `tpad=stop=${count}:stop_mode=clone`, `fps=fps=${rate}:start_time=0`);
      } else timing.push("setpts=N");
      // O concat estima a duração pelo último PTS; um quadro auxiliar evita duração zero.
      const filters: string[] = [];
      if (sampleFps !== undefined) {
        if (cefSources === undefined) throw new LayeredError("interpolação exige CEF/Vulkan");
        const offset = Math.max(0, interpolationTiming.offset).toFixed(9);
        const limit = (interpolationTiming.offset + interpolationTiming.duration * interpolationTiming.playbackRate).toFixed(9);
        filters.push(`trim=start=${offset}:end=${limit}`, "settb=AVTB", `setpts=PTS-${offset}/TB`,
          `fruc_vulkan=fps=${sampleFps.num}:perf=${interpolation}`, `fps=fps=${sampleFps.num}:start_time=0`,
          // Uma seleção pode começar depois do último PTS que o filtro conseguiu interpolar.
          `tpad=stop=${sourceEnd}:stop_mode=clone`);
      } else {
        const sampleRate=options.videoClock?.fps ?? fps;
        if (source.timing.freezeFrame && source.sourceDuration !== undefined && source.timing.offset < source.sourceDuration) filters.push(`tpad=stop_mode=clone:stop_duration=${(2*sampleRate.den/sampleRate.num).toFixed(9)}`);
        filters.push(`fps=${options.videoClock === undefined ? rate : `${options.videoClock.fps.num}/${options.videoClock.fps.den}`}`);
      }
      const segmentFrames = count + (needsConcatPadding && (first > firstVisible || nextFirst < sequence.length) ? 1 : 0);
      filters.push(`trim=start_frame=${reverseWindow?.low ?? seekFrame + begin}:end_frame=${sourceEnd}`);
      if (reverseWindow) {
        if (!vram) throw new LayeredError("reversão de vídeo exige Vulkan");
        if (sparse) {
          const select = frameExpression(requested.toReversed(), "n", ({ raw }) => reverseWindow.last - raw - reverseWindow.low,
            ({ raw }) => `eq(n,${reverseWindow.last - raw - reverseWindow.low})`);
          filters.push(`select='${select}'`);
        }
        filters.push("reverse", "format=vulkan");
      }
      filters.push(
        ...timing,
        `tpad=stop=${count + (needsConcatPadding ? 1 : 0)}:stop_mode=clone`, `trim=end_frame=${segmentFrames}`, "setsar=1",
      );
      const blur = initial.overlay?.blur ?? 0;
      const overlaySize = blur && initial.overlay ? {
        width: Math.max(2, Math.round(initial.overlay.rect[2] * viewport.width)),
        height: Math.max(2, Math.round(initial.overlay.rect[3] * viewport.height)),
      } : panelViewport;
      const imageSize = { width: Math.min(overlaySize.width, panelViewport.width), height: Math.min(overlaySize.height, panelViewport.height) };
      const cropFilter = `libplacebo=w=${imageSize.width}:h=${imageSize.height}:fit_mode=fill:upscaler=bilinear:downscaler=bilinear:${crop}`;
      if (source.videoStabilize !== undefined) {
        if (cefSources === undefined || options.ffmpeg === undefined) throw new LayeredError("estabilização exige CEF/Vulkan");
        const inputFps = options.videoClock?.fps ?? fps;
        const perSecond = inputFps.num / inputFps.den;
        const radius = Math.max(1, Math.round(perSecond / 4));
        const intensity = source.videoStabilize / 100;
        // Na interpolação aparada, raw é relativo à janela original, não ao novo offset visível.
        const window = source.stabilizationWindow;
        const stabilizationTiming = sampleFps !== undefined ? interpolationTiming : window ? {
          ...source.timing,
          start: source.timing.start - window.elapsed,
          offset: source.timing.offset - window.elapsed * source.timing.playbackRate,
          duration: window.duration,
        } : source.timing;
        let at = 0;
        const positions = Array.from({ length: count }, (_, frame) => {
          while (requested[at + 1] !== undefined && requested[at + 1]!.output <= frame) at++;
          const raw = reverseWindow ? reverseWindow.last - requested[at]!.raw : seekFrame + requested[at]!.raw;
          return sampleFps === undefined ? raw : (stabilizationTiming.offset + raw * sampleFps.den / sampleFps.num) * perSecond;
        });
        const clipStart = Math.round(stabilizationTiming.offset * perSecond);
        const clipEnd = clipStart + Math.max(1, Math.ceil(clipSourceTimeAt(stabilizationTiming.duration, stabilizationTiming.playbackRate, stabilizationTiming.speedCurve) * perSecond - 1e-9));
        const start = Math.max(clipStart, Math.floor(Math.min(positions[0]!, positions.at(-1)!)) - radius);
        const stop = Math.max(start + 1, Math.min(clipEnd, Math.ceil(Math.max(positions[0]!, positions.at(-1)!)) + radius + 1));
        const key = JSON.stringify([source.input, inputFps.num, inputFps.den, start, stop]);
        let measured = cameraMotion.get(key);
        if (measured === undefined) {
          try { measured = await measureCameraMotion(options.ffmpeg, source.input, inputFps, start, stop - start, directory, options.signal); }
          catch (error) {
            options.signal?.throwIfAborted();
            const reason = String(error).trim().split(/\r?\n/).at(-1);
            throw new LayeredError("a análise de estabilização em Vulkan falhou em " + initial.clipId + ": " + reason);
          }
          cameraMotion.set(key, measured);
        }
        const correction = stabilizeTrajectory(measured, radius, intensity);
        const shifts = positions.map(position => {
          const before = Math.max(0, Math.min(correction.length - 1, Math.floor(position - start)));
          const after = Math.min(before + 1, correction.length - 1);
          if (before === after || measured[after] === null) return correction[before]!;
          const phase = Math.max(0, Math.min(1, position - start - before));
          const [x0, y0] = correction[before]!, [x1, y1] = correction[after]!;
          return [x0 + (x1 - x0) * phase, y0 + (y1 - y0) * phase] as const;
        });
        const shader = "stabilize-" + index + ".hook";
        await writeFile(join(directory, shader), stabilizationShader(shifts, intensity));
        filters.push("libplacebo=" + rgbVulkan + ":custom_shader_path=" + shader, "format=vulkan");
      }
      if (source.videoDenoise !== undefined) {
        if (cefSources === undefined) throw new LayeredError("redução de ruído exige CEF/Vulkan");
        filters.push(denoiseVulkan(source.videoDenoise));
      }
      if (vram) {
        // Igual à interpretação BT.601/sRGB dos quadros JPEG do caminho integral.
        filters.push(...vulkanRotation(source.timing.orientation.rotation, displayWidth, displayHeight), ...(source.timing.orientation.mirrored ? ["vflip_vulkan"] : []),
          "setparams=colorspace=smpte170m:color_trc=iec61966-2-1", `${cropFilter}:${rgbVulkan}`, "format=vulkan");
        if (source.videoGrade) {
          const name = `grade-${source.videoGrade.key}.hook`;
          if (!gradeFiles.has(name)) {
            await writeFile(join(directory, name), source.videoGrade.text);
            gradeFiles.add(name);
          }
          filters.push(`libplacebo=${rgbVulkan}:custom_shader_path=${name}`, "format=vulkan");
        }
        const changes = parseVideoFilters(initial.filter);
        if (changes.length > 0) {
          const file = `color-${index}.hook`;
          await writeFile(join(directory, file), colorShader(changes));
          filters.push(`libplacebo=${rgbVulkan}:custom_shader_path=${file}`, "format=vulkan");
        }
        if (blur > 0) {
          const [sigmaX, sigmaY] = [blur * imageSize.width / overlaySize.width, blur * imageSize.height / overlaySize.height]
            .map(sigma => Math.max(0.01, sigma));
          const kernel = (sigma: number) => Math.min(127, Math.ceil(sigma * 3) * 2 + 1);
          filters.push(`gblur_vulkan=sigma=${sigmaX}:sigmaV=${sigmaY}:size=${kernel(sigmaX!)}:sizeV=${kernel(sigmaY!)}`,
            `libplacebo=w=${panelViewport.width}:h=${panelViewport.height}:fit_mode=fill:${rgbVulkan}`, "format=vulkan");
        }
      } else {
        filters.push("format=gbrp", `${cropFilter}:format=gbrp:disable_linear=1:dithering=none`, ...videoColorFilters(initial.filter));
      }
      const sourceLabel = cefSources === undefined ? `${slot}:v` : cefInput;
      if (shared && panel === 0) graph.push(`[${sourceLabel}]split=2[camera0][camera1]`);
      const current = shared ? "camera" + panel : sourceLabel;
      if (source.videoMatte !== undefined) {
        if (cefSources === undefined || options.ffmpeg === undefined || options.ffprobe === undefined) throw new LayeredError("remoção de fundo exige CEF/Vulkan");
        options.onMatte?.(initial.clipId);
        const scale = Math.min(1, 512 / Math.max(panelViewport.width, panelViewport.height));
        const small = (edge: number) => Math.max(256, Math.round(edge * scale / 2) * 2);
        const analysisSize = { width: small(panelViewport.width), height: small(panelViewport.height) };
        const input = join(directory, "matte-source-" + index + ".mp4");
        const mask = join(directory, "matte-" + index + ".ivf");
        const prep = "matte-frames-" + index + ".filter";
        // O framesync exige PTS posterior ao último quadro visível da máscara.
        const matteFrames = segmentFrames + 1;
        await writeFile(join(directory, prep), "[0:v:0]" + filters.join(",") + ",tpad=stop=1:stop_mode=clone,settb=1/90000,setpts=N/(" + rate + "*TB)," +
          vulkanOutputFilter(analysisSize).replace("fit_mode=contain", "fit_mode=fill") + "[out]\n");
        try {
          await runLayeredFfmpeg(options.ffmpeg, [
            "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", "-nostats", "-progress", "pipe:1",
            ...vulkanDeviceArgs, ...vulkanDecodeArgs, "-noautorotate", "-display_rotation", "0", "-i", source.input,
            "-/filter_complex", prep, "-map", "[out]", "-an", "-frames:v", String(matteFrames), "-fps_mode", "passthrough",
            ...vulkanEncoderArgs(analysisSize, fps, "high", 1_500_000), "-video_track_timescale", "90000", "-y", input,
          ], directory, options.signal, "preparação Vulkan da máscara", matteFrames, true);
          await generatePersonMatte(options.ffprobe, input, mask, fps, matteFrames, options.signal);
        } catch (error) {
          options.signal?.throwIfAborted();
          throw new LayeredError("a remoção de fundo falhou em " + initial.clipId + ": " + (error instanceof Error ? error.message : String(error)));
        } finally { await rm(input, { force: true }); }
        const maskLabel = "cefm" + index;
        cefSources.push({ label: maskLabel, path: mask });
        const shader = "matte-compose-" + index + ".hook";
        await writeFile(join(directory, shader), matteCompositeShader(source.videoMatte, blended && panel > 0));
        const { width, height } = panelViewport;
        graph.push(
          "[" + current + "]" + filters.join(",") + "[subject" + index + "]",
          "[" + maskLabel + "]libplacebo=w=" + width + ":h=" + height + ":fit_mode=fill:" + rgbVulkan + ",format=vulkan[matte" + index + "]",
          "[subject" + index + "][matte" + index + "]libplacebo=inputs=2:w=" + (2 * width) + ":h=" + height +
            ":pos_x='idx*" + width + "':pos_y=0:pos_w=" + width + ":pos_h=" + height + ":" + rgbVulkan + "[mattepair" + index + "]",
          "[mattepair" + index + "]libplacebo=w=" + width + ":h=" + height + ":fit_mode=fill:" + rgbVulkan +
            ":custom_shader_path=" + shader + ",format=vulkan,trim=end_frame=" + segmentFrames + padding + "[" + label + "]",
        );
      } else {
        graph.push("[" + current + "]" + filters.join(",") + padding + "[" + label + "]");
      }
      segments.push(`[${label}]`);
      paddingFrames.push(nextFirst + segments.length - 1);
      first = nextFirst;
    }
    if (segments.length === 1) videoLabels.push(segments[0]!);
    else {
      const label = `[video${panel}]`;
      // Remove os auxiliares e recompõe a grade de PTS do intervalo.
      const select = `select='${paddingFrames.map((frame) => `not(eq(n,${frame}))`).join("*")}'`;
      const pts = blended ? `,${select},setpts=N/(${rate}*TB)` : multiSegment ? `,${select},settb=${fps.den}/${fps.num},setpts=N` : "";
      graph.push(`${segments.join("")}concat=n=${segments.length}:v=1:a=0${pts}${label}`);
      videoLabels.push(label);
    }
  }
  // Framesync precisa de EOF após o último PTS em cada ramo para compor o último quadro.
  if (blended && cefSources !== undefined) for (let index = 0; index < videoLabels.length; index++) {
    graph.push(`${videoLabels[index]}fps=fps=${rate}:eof_action=pass[video-timed${index}]`);
    videoLabels[index] = `[video-timed${index}]`;
  }
  let base = videoLabels[0]!;
  if (baseCompositionActive) {
    if (!vram || cefSources === undefined || stacked || frames.some(frame => (frame.baseOpacity !== undefined || frame.video.translation !== undefined) && frame.baseColor === undefined))
      throw new LayeredError("opacidade do vídeo de fundo exige CEF/Vulkan e fundo sólido compatível");
    const shader=baseBackground ? experimentalVideoTranslationSequenceShader(frames.map(frame=>({opacity:frame.baseOpacity ?? 1,x:frame.video.translation?.[0] ?? 0,y:frame.video.translation?.[1] ?? 0}))) :
      videoBaseOpacityShader(frames.map(frame=>({opacity:frame.baseOpacity ?? 1,color:frame.baseColor ?? [255,255,255],x:frame.video.translation?.[0] ?? 0,y:frame.video.translation?.[1] ?? 0})));
    if (baseBackground && (!options.capture.background || frames.some(frame=>frame.background !== undefined))) throw new LayeredError("fundo do vídeo incompatível com textura de fundo ausente ou compartilhada");
    await writeFile(join(directory, "base-opacity.hook"),shader);
    if (baseBackground) graph.push(`${base}libplacebo=${rgbVulkan}:custom_shader_path=base-opacity.hook,format=vulkan[base-alpha]`,vulkanOverlay("[cefbackground]","[base-alpha]","[base-opacity]",viewport));
    else graph.push(`${base}libplacebo=${rgbVulkan}:custom_shader_path=base-opacity.hook,format=vulkan[base-opacity]`);
    base = "[base-opacity]";
  }
  if (composite) {
    if (!baseCompositionActive && frames.some(frame => frame.video.translation)) {
      const file = "composite-base-translation.hook";
      await writeFile(join(directory, file), experimentalVideoTranslationSequenceShader(frames.map(({ video }) =>
        ({ x: video.translation?.[0] ?? 0, y: video.translation?.[1] ?? 0, opacity: 1 }))));
      graph.push(`${base}libplacebo=${rgbVulkan}:custom_shader_path=${file},format=vulkan[composite-base]`);
      base = "[composite-base]";
    }
    for (let index = 1; index < videoLabels.length; index++) {
      const file = `composite-video-${index}.hook`, output = `composite-video-${index}`;
      const states = frames.map((frame): CompositeFrame => {
        const layer = frame.videoLayers?.[index];
        if (layer?.video.overlay) return { ...layer.video.overlay, opacity: layer.opacity };
        const x = (layer?.video.translation?.[0] ?? 0) / viewport.width, y = (layer?.video.translation?.[1] ?? 0) / viewport.height;
        return { rect: [x, y, 1, 1], opacity: layer?.opacity ?? 0 };
      });
      await writeFile(join(directory, file), videoCompositeShader(states));
      graph.push(...compositeVideoFilters(base.slice(1, -1), videoLabels[index]!.slice(1, -1), output, file, viewport));
      base = `[${output}]`;
    }
  } else if (blended && translated && baseCompositionActive) {
    const shader = experimentalVideoTranslationSequenceShader(frames.map(frame => {
      const layer = frame.videoLayers?.[1];
      return { x: layer?.video.translation?.[0] ?? 0, y: layer?.video.translation?.[1] ?? 0, opacity: layer?.opacity ?? 0 };
    }));
    await writeFile(join(directory, "video-upper-translation.hook"),shader);
    graph.push(`${videoLabels[1]}libplacebo=${rgbVulkan}:custom_shader_path=video-upper-translation.hook,format=vulkan[upper-translated]`,
      vulkanOverlay(base,"[upper-translated]","[composed-upper]",viewport));
    base = "[composed-upper]";
  } else if (blended && translated) {
    await writeFile(join(directory, "video-black.hook"), "//!HOOK MAIN\n//!BIND HOOKED\nvec4 hook() { return vec4(0.0, 0.0, 0.0, 1.0); }\n");
    graph.push(`${videoLabels[0]}split=2[video-original][video-black-source]`,
      `[video-black-source]libplacebo=${rgbVulkan}:custom_shader_path=video-black.hook,format=vulkan[video-black]`);
    for (let index = 0; index < 2; index++) {
      const shader = experimentalVideoTranslationSequenceShader(frames.map((frame) => {
        const layer = frame.videoLayers?.[index];
        const video = layer?.video ?? frame.video;
        return { x: video.translation?.[0] ?? 0, y: video.translation?.[1] ?? 0, opacity: layer?.opacity ?? (index === 0 ? 1 : 0) };
      }));
      const file = `video-translation-${index}.hook`;
      await writeFile(join(directory, file), shader);
      const input = index === 0 ? "[video-original]" : videoLabels[1]!;
      graph.push(`${input}libplacebo=${rgbVulkan}:custom_shader_path=${file},format=vulkan[translated${index}]`,
        vulkanOverlay(index === 0 ? "[video-black]" : "[composed0]", `[translated${index}]`, `[composed${index}]`, viewport));
    }
    base = "[composed1]";
  } else if (blended) {
    const shader = experimentalVideoTranslationSequenceShader(frames.map((frame) => ({
      x: 0, y: 0, opacity: frame.videoLayers?.[1]?.opacity ?? 0,
    })));
    await writeFile(join(directory, "video-opacity.hook"), shader);
    graph.push(`${videoLabels[1]}libplacebo=${rgbVulkan}:custom_shader_path=video-opacity.hook,format=vulkan[videoalpha]`, vulkanOverlay(base, "[videoalpha]", "[videoblend]", viewport));
    base = "[videoblend]";
  }
  if (stacked) {
    const output = vram ? `${rgbVulkan},format=vulkan` : "format=gbrp:disable_linear=1:dithering=none";
    graph.push(`${videoLabels.join("")}libplacebo=inputs=2:w=${viewport.width}:h=${viewport.height}:pos_x=0:pos_y='idx*${panelViewport.height}':pos_w=${viewport.width}:pos_h=${panelViewport.height}:${output}[stacked]`);
    base = "[stacked]";
  }
  if (options.capture.background && !baseBackground) {
    if (cefSources !== undefined) graph.push(vulkanOverlay(base, "[cefbackground]", "[background]", viewport));
    else {
      if (vram) inputs.push("-loop", "1");
      inputs.push("-framerate", rate, "-i", "background.png");
      if (vram) {
        graph.push(`[${stream}:v]trim=end_frame=${frames.length},${uploadRgba}[gradient]`, vulkanOverlay(base, "[gradient]", "[background]", viewport));
      } else graph.push(`${base}[${stream}:v]overlay=format=gbrp:eof_action=repeat[background]`);
    }
    base = "[background]";
    stream += 1;
  }
  const radii = new Set(frames.flatMap(({ glass }) => glass.map(({ sigma }) => sigma)).filter((sigma) => sigma > 0));
  const width = Math.ceil(viewport.width / 2);
  const height = Math.ceil(viewport.height / 2);
  for (const [index, sigma] of [...radii].entries()) {
    if (vram) {
      const file = `glass-${index}.hook`;
      await writeFile(join(directory, file), glassShader(sigma, frames.map(({ glass }) => glass.filter((region) => region.sigma === sigma))));
      graph.push(`${base}libplacebo=${rgbVulkan}:custom_shader_path=${file},format=vulkan[glass${index}]`);
      base = `[glass${index}]`;
      continue;
    }
    const masks = new Map<number, string>();
    const paths = new Map<string, string>();
    let previous: string | undefined;
    for (const [frame, { glass }] of frames.entries()) {
      options.signal?.throwIfAborted();
      const regions = glass.filter((region) => region.sigma === sigma);
      const key = JSON.stringify(regions);
      if (key === previous) continue;
      let path = paths.get(key);
      if (path === undefined) {
        path = `mask-${index}-${frame}.pgm`;
        await writeFile(join(directory, path), glassMask(width, height, regions));
        paths.set(key, path);
      }
      masks.set(frame, path);
      previous = key;
    }
    const listPath = `mask-${index}.ffconcat`;
    await writeFile(join(directory, listPath), frameList(masks, fps, frames.length));
    inputs.push("-f", "concat", "-safe", "0", "-i", listPath);
    graph.push(
      `${base}split[plain${index}][forblur${index}]`,
      `[forblur${index}]scale=${width}:${height}:flags=bilinear,gblur=sigma=${sigma / 2}:steps=3,scale=${viewport.width}:${viewport.height}:flags=bilinear[blur${index}]`,
      `[${stream}:v]fps=${rate},scale=${viewport.width}:${viewport.height}:flags=bilinear,format=gbrp[mask${index}]`,
      `[plain${index}][blur${index}][mask${index}]maskedmerge[glass${index}]`,
    );
    base = `[glass${index}]`;
    stream += 1;
  }
  if (cefSources !== undefined) graph.push(vulkanOverlay(base, "[cefhtml]", "[html]", viewport));
  else {
    await writeFile(join(directory, "layers.ffconcat"), frameList(names, fps, frames.length));
    inputs.push("-f", "concat", "-safe", "0", "-i", "layers.ffconcat");
    if (vram) graph.push(`[${stream}:v]fps=${rate},trim=end_frame=${frames.length},${uploadRgba}[overlay]`, vulkanOverlay(base, "[overlay]", "[html]", viewport));
    else graph.push(
      `[${stream}:v]fps=${rate},format=rgba[overlay]`,
      `${base}[overlay]overlay=format=gbrp:eof_action=repeat[html]`,
    );
  }
  base = "[html]";
  const progress = frames.map((frame) => frame.progress);
  const bar = progress.find((frame) => frame !== undefined);
  if (bar !== undefined) {
    if (cefSources !== undefined) {
      if (progress.some((frame) => frame !== undefined && (frame.x !== bar.x || frame.y !== bar.y ||
          frame.width !== bar.width || frame.height !== bar.height))) {
        throw new LayeredError("a faixa de progresso separada precisa manter a mesma caixa");
      }
      await writeFile(join(directory, "progress.hook"), progressShader(progress, bar));
      graph.push(`${base}libplacebo=${rgbVulkan}:custom_shader_path=progress.hook,format=vulkan[withbar]`);
    } else {
      const path = "progress.rgba";
      await writeProgress(join(directory, path), progress, bar, options.signal);
      inputs.push("-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${bar.width}x${bar.height}`, "-framerate", rate, "-i", path);
      if (vram) graph.push(`[${stream + 1}:v]${uploadRgba}[bar]`, vulkanOverlay(base, "[bar]", "[withbar]", viewport, bar));
      else graph.push(`${base}[${stream + 1}:v]overlay=x=${bar.x}:y=${bar.y}:format=gbrp[withbar]`);
    }
    base = "[withbar]";
  }
  // A composição pode propagar duração zero no último quadro; restaura a grade antes do encoder.
  graph.push(`${base}${blended && cefSources !== undefined ? `fps=fps=${rate}:eof_action=pass,` : ""}${vram ? vulkanOutputFilter(options.outputSize, options.outputColorProfile) : "format=yuv420p"}[out]`);
  await writeFile(join(directory, "layers.filter"), `${graph.join(";\n")}\n`);
  const videoArgs = vram ? vulkanEncoderArgs(viewport, fps, options.preset) : options.av1Nvenc === true
    ? ["-c:v", "av1_nvenc", "-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq",
      { draft: "44", standard: "38", high: "31" }[options.preset], "-b:v", "0", "-pix_fmt", "yuv420p"]
    : buildVideoArgs(options.codec, options.preset);
  return [
    "-hide_banner", "-loglevel", "error", "-xerror", "-filter_complex_threads", "4", "-nostats", "-progress", "pipe:1",
    ...(vram ? vulkanDeviceArgs : nvdec.size > 0 ? CUDA_DEVICE_ARGS : []),
    ...inputs, "-/filter_complex", "layers.filter", "-map", "[out]",
    "-frames:v", String(frames.length), ...videoArgs,
    "-r", rate, "-video_track_timescale", "90000", ...buildMuxArgs(options.codec), "-y", options.outPath,
  ];
}
