// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, realpath, stat, readdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { detectFfmpeg, assertFfmpegAllowed, EncodePolicyError } from "@frankframes/encode";
import { physicalVideoGpuPolicy, VideoGpuPolicyError } from "./video-gpu-policy.ts";
import { rgbVulkan, vulkanDecodeArgs, vulkanDeviceArgs, vulkanEncoderArgs, vulkanRotation } from "./layered-vram.ts";
import { denoiseVulkan } from "./video-denoise.ts";
import { measureCameraMotion, stabilizationShader, stabilizeTrajectory } from "./video-stabilization.ts";
import { hasShaderFailure, probeVideo } from "@frankframes/engine";
import { currentVideoGpuLease, withExclusiveVideoWork, withVideoGpuSlot } from "./gpu-slot.ts";
import { planVideoFrames, visibleFrameSpan } from "./video-timing.ts";

const run = promisify(execFile);
const cudaInput = ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-nofind_stream_info"];
const proxyMaxEdge = 960;
const proxyScale = `w='min(${proxyMaxEdge},iw)':h='min(${proxyMaxEdge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
/** Menor quadro que o av1_vulkan aceita no FFmpeg LGPL vendorizado com driver NVIDIA. */
export const vulkanAv1MinSize = { width: 192, height: 128 } as const;
/** Dimensões pares do proxy: no máximo 960 px na maior aresta, sem ampliar a fonte. */
export function proxyDimensions(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, proxyMaxEdge / Math.max(width, height));
  return { width: Math.max(2, Math.floor(width * scale / 2) * 2), height: Math.max(2, Math.floor(height * scale / 2) * 2) };
}
function timelineProxyFilters(start: number, duration: number, rate: number, fps: {num:number;den:number}, frames: number, timelineStart: number, phase?: {elapsed:number;duration:number}, holdLastSourceFrame?: true): string {
  const firstFrame = visibleFrameSpan(timelineStart, duration, fps).first;
  const plan = planVideoFrames({ start: timelineStart, offset: start, duration, playbackRate: rate, ...(phase ? {videoPhase:phase} : {}) }, fps, firstFrame, firstFrame + frames, 0);
  const requested = plan.requested, begin = requested[0]!.raw;
  const expression = (variable: string, index: (item: {raw:number;output:number}, position: number) => number, value: (item: {raw:number;output:number}) => string) => {
    const branch = (first: number, end: number): string => {
      if (end-first === 1) return value(requested[first]!);
      const mid = Math.floor((first+end)/2);
      return `if(lt(${variable},${index(requested[mid]!,mid)}),${branch(first,mid)},${branch(mid,end)})`;
    };
    return branch(0, requested.length);
  };
  const filters = [...(holdLastSourceFrame ? [`tpad=stop_mode=clone:stop_duration=${(2*fps.den/fps.num).toFixed(9)}`] : []), `fps=${fps.num}/${fps.den}`, `trim=start_frame=${plan.seekFrame+begin}:end_frame=${plan.sourceEnd}`];
  if (requested.some(({raw}, index) => raw-begin !== index))
    filters.push(`select='${expression("n", item => item.raw-begin, item => `eq(n,${item.raw-begin})`)}'`);
  if (requested.some(({output}, index) => output !== index))
    filters.push(`setpts='${expression("N", (_item,index) => index, item => String(item.output))}'`, `tpad=stop=${frames}:stop_mode=clone`, `fps=fps=${fps.num}/${fps.den}:start_time=0`);
  else filters.push("setpts=N");
  filters.push(`tpad=stop=${frames}:stop_mode=clone`, `trim=end_frame=${frames}`, "setsar=1");
  return filters.join(",");
}
export async function runProxyFfmpeg(file: string, args: string[], signal?: AbortSignal, cwd?: string, checkShader = false, maxIdleMs?: number): Promise<void> {
  canceled(signal);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], ...(cwd ? { cwd } : {}) });
    let stderr = "";
    let spawnError: Error | undefined;
    let idle = false;
    let shaderFailure = false;
    let lastFrame = -1;
    let progressTail = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      if (maxIdleMs !== undefined) timer = setTimeout(() => { idle = true; child.kill(); }, maxIdleMs);
    };
    refresh();
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4 * 1024 * 1024);
      if (maxIdleMs !== undefined) {
        progressTail = (progressTail + chunk).slice(-1024);
        for (const match of progressTail.matchAll(/(?:^|[\r\n])frame=\s*(\d+)/g)) {
          const frame = Number(match[1]);
          if (frame > lastFrame) { lastFrame = frame; refresh(); }
        }
      }
      if (checkShader && !shaderFailure && hasShaderFailure(stderr)) {
        shaderFailure = true; child.kill();
      }
    });
    child.on("error", (error) => { spawnError = error; });
    const abort = () => { child.kill(); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (spawnError) reject(spawnError);
      else if (idle) reject(Object.assign(new Error("FFmpeg ficou inativo durante a geração do proxy"), { stderr }));
      else if (shaderFailure || code !== 0)
        reject(Object.assign(new Error(shaderFailure ? "shader de vídeo falhou" : `FFmpeg saiu com código ${code}`), { stderr }));
      else resolve();
    });
  });
}
export type ProxyRoute = "nvidia" | "cpu";

/** Os proxies interpolados NVIDIA sempre passam por libplacebo, mesmo sem efeitos extras. */
export async function runProxyEncoder(file: string, args: string[], selected: ProxyRoute, interpolated: boolean,
  signal?: AbortSignal, cwd?: string, extraShader = false): Promise<void> {
  await runProxyFfmpeg(file, args, signal, cwd, (selected === "nvidia" && interpolated) || extraShader, 60_000);
}

export class ProxyError extends Error {
  readonly code: string;
  readonly hint: string;
  constructor(code: string, message: string, hint: string, cause?: unknown) {
    super(`${code}: ${message}`, { cause });
    this.name = "ProxyError";
    this.code = code;
    this.hint = hint;
  }
}
export interface ProxyOptions {
  source: string;
  cacheDir: string;
  ffmpeg: string;
  ffprobe: string;
  signal?: AbortSignal;
  maxCacheBytes?: number;
  maxCacheEntries?: number;
  maxTemporaryBytes?: number;
  /** Janela em segundos da fonte e qualidade do fluxo óptico para prévia. */
  interpolation?: { start: number; duration: number; fps: number; frameRate?: {num:number;den:number}; timelineRate?: number; timelineStart?: number; timelinePhase?: {elapsed:number;duration:number}; quality: "none" | "fast" | "medium" | "slow"; plain?: true; holdLastSourceFrame?: true; mirrorOrientation?: {rotation:number;displayWidth:number;displayHeight:number}; denoise?: number; stabilize?: { intensity: number; fps: {num:number;den:number} }; grade?: { mode: "vulkan" | "cpu"; key: string; text: string } };
}
export interface ProxyResult { file: string; key: string; route: ProxyRoute; cached: boolean }

/** A rota é decidida pela sondagem física; este plano nunca escolhe fallback por erro. */
export function interpolatedProxyArgs(selected: ProxyRoute, input: string, output: string, interpolation: NonNullable<ProxyOptions["interpolation"]>, size: {width:number;height:number}, maxTemporaryBytes: number): string[] {
  if (interpolation.quality === "none" && !interpolation.stabilize && !interpolation.denoise && !interpolation.plain) throw new ProxyError("E_PROXY_INTERPOLATION", "proxy sem interpolação exige efeito", "Ative um efeito ou escolha uma qualidade de interpolação.");
  if (selected === "cpu" && interpolation.stabilize) throw new ProxyError("E_PROXY_GPU_UNSUPPORTED", "prévia estabilizada exige NVIDIA Vulkan", "Use uma GPU compatível para visualizar o efeito.");
  const outputFps = interpolation.quality === "none" ? interpolation.stabilize?.fps ?? interpolation.frameRate ?? {num:interpolation.fps,den:1} : {num:interpolation.fps,den:1};
  const fpsText = `${outputFps.num}/${outputFps.den}`;
  const frames = interpolation.timelineRate !== undefined
    ? visibleFrameSpan(interpolation.timelineStart ?? 0, interpolation.duration / interpolation.timelineRate, outputFps).count
    : Math.ceil(interpolation.duration * interpolation.fps - 1e-9);
  if (frames < 1) throw new ProxyError("E_PROXY_INTERPOLATION", "clipe não contém quadro visível", "Aumente a duração ou ajuste o início do clipe.");
  const sourceFrames = Math.ceil(interpolation.duration * interpolation.fps - 1e-9);
  const firstFrame = Math.round(interpolation.start * interpolation.fps);
  const timing = interpolation.timelineRate !== undefined
    ? timelineProxyFilters(interpolation.start, interpolation.duration / interpolation.timelineRate, interpolation.timelineRate, outputFps, frames, interpolation.timelineStart ?? 0, interpolation.timelinePhase, interpolation.holdLastSourceFrame)
    : interpolation.quality === "none"
    ? `fps=${fpsText},trim=start_frame=${firstFrame}:end_frame=${firstFrame+sourceFrames},settb=AVTB,setpts=(PTS-STARTPTS)/${interpolation.timelineRate ?? 1}`
    : `trim=start=${interpolation.start}:end=${interpolation.start + interpolation.duration},settb=AVTB,setpts=PTS-${interpolation.start}/TB`;
  const finish = interpolation.timelineRate !== undefined ? "null" : `fps=fps=${fpsText}:start_time=0,tpad=stop=${frames}:stop_mode=clone,trim=end_frame=${frames}`;
  const mirror = interpolation.mirrorOrientation;
  if(mirror && selected!=="nvidia") throw new ProxyError("E_PROXY_GPU_UNSUPPORTED", "espelhamento de prévia exige NVIDIA Vulkan", "Use uma GPU compatível para visualizar o efeito.");
  const orientation = mirror ? `,${[...vulkanRotation(mirror.rotation,mirror.displayWidth,mirror.displayHeight),"vflip_vulkan","sidedata=mode=delete:type=DISPLAYMATRIX"].join(",")}` : "";
  const start = ["-hide_banner", "-loglevel", "verbose", "-xerror"];
  if (selected === "nvidia") return [...start, ...vulkanDeviceArgs, ...vulkanDecodeArgs, "-extra_hw_frames", "8", "-noautorotate", "-i", input, "-map", "0:v:0", "-an", "-vf",
    `${timing}${interpolation.quality === "none" ? "" : `,fruc_vulkan=fps=${interpolation.fps}:perf=${interpolation.quality}`},${finish}${orientation}${interpolation.stabilize ? `,libplacebo=${rgbVulkan}:custom_shader_path=proxy-stabilize.hook,format=vulkan` : ""}${interpolation.denoise ? `,${denoiseVulkan(interpolation.denoise)}` : ""}${interpolation.grade ? `,setparams=colorspace=smpte170m:color_trc=iec61966-2-1,libplacebo=${rgbVulkan},libplacebo=${rgbVulkan}:custom_shader_path=proxy-grade.hook,format=vulkan` : ""},libplacebo=w=${size.width}:h=${size.height}:format=nv12:colorspace=smpte170m:range=tv:disable_linear=1:dithering=none,format=vulkan`,
    "-frames:v", String(frames), ...vulkanEncoderArgs(size, outputFps, "standard"), "-r", fpsText, "-movflags", "+faststart", "-fs", String(maxTemporaryBytes), "-n", output];
  const method = {fast:"ds",medium:"epzs",slow:"umh",none:"ds"}[interpolation.quality];
  return [...start, "-noautorotate", "-i", input, "-map", "0:v:0", "-an", "-vf",
    `${timing},scale=${size.width}:${size.height}${interpolation.quality === "none" ? "" : `,minterpolate=fps=${interpolation.fps}:mi_mode=mci:me=${method}`},${finish}${interpolation.denoise ? `,nlmeans=s=${interpolation.denoise}:p=5:r=9` : ""}${interpolation.grade ? ",format=rgb24,lut3d=file=proxy-grade.cube:interp=trilinear" : ""},format=yuv420p`,
    "-frames:v", String(frames), "-c:v", "libsvtav1", "-preset", "10", "-crf", "42", "-threads", "2", "-r", fpsText, "-movflags", "+faststart", "-fs", String(maxTemporaryBytes), "-n", output];
}

function canceled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ProxyError("E_PROXY_CANCELED", "geração cancelada", "Solicite novamente se necessário.");
}
function diskFailure(error: unknown): ProxyError | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const detail = error as { code?: unknown; stderr?: unknown; message?: unknown };
  if (detail.code === "ENOSPC" || /no space left on device/i.test(`${detail.stderr ?? ""} ${detail.message ?? ""}`))
    return new ProxyError("E_PROXY_DISK", "espaço em disco esgotado ao gerar proxy", "Libere espaço no disco do cache e tente novamente.", error);
  return undefined;
}
/** Classifica falhas da codificação sem substituir o cancelamento. */
export function diagnoseProxyFailure(error: unknown, selected: ProxyRoute, codec: string, signal?: AbortSignal): ProxyError {
  canceled(signal);
  return diskFailure(error) ?? new ProxyError(selected === "nvidia" ? "E_PROXY_GPU_UNSUPPORTED" : "E_PROXY_ENCODE", `FFmpeg falhou na rota ${selected}, fonte ${codec}: ${String((error as { stderr?: string })?.stderr ?? error)}`, "Confira codec, driver e mídia; nenhuma troca automática de rota foi feita.", error);
}
async function identity(path: string, signal?: AbortSignal): Promise<string> {
  canceled(signal);
  const real = await realpath(path);
  const before = await stat(real, { bigint: true });
  if (!before.isFile()) throw new ProxyError("E_PROXY_SOURCE", "fonte não é arquivo regular", "Escolha um vídeo regular.");
  const hash = createHash("sha256");
  const stream = createReadStream(real, { signal });
  for await (const chunk of stream) hash.update(chunk as Buffer);
  const after = await stat(real, { bigint: true });
  const metadata = (s: typeof before) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String);
  if (JSON.stringify(metadata(before)) !== JSON.stringify(metadata(after)) || await realpath(path) !== real)
    throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a leitura", "Aguarde a gravação terminar e tente novamente.");
  return JSON.stringify({ real, metadata: metadata(after), hash: hash.digest("hex") });
}
async function route(signal?: AbortSignal): Promise<ProxyRoute> {
  canceled(signal);
  try {
    return await physicalVideoGpuPolicy("PROXY", undefined, process.platform, signal);
  } catch (error) {
    canceled(signal);
    if (error instanceof VideoGpuPolicyError) {
      throw new ProxyError(error.code, error.detail, "Confira a visibilidade do adaptador, os drivers e o suporte a CUDA/NVENC.", error);
    }
    throw error;
  }
}
async function sourceCodec(file: string, ffprobe: string, signal?: AbortSignal): Promise<{ description: string; duration: number; videoDuration: number }> {
  try {
    const { stdout } = await run(ffprobe, ["-v", "error", "-skip_frame:v", "all", "-select_streams", "v:0", "-show_entries", "stream=codec_name,profile,width,height,duration:format=duration", "-of", "json", file], { signal, windowsHide: true });
    const parsed = JSON.parse(stdout) as { streams?: Array<Record<string, unknown>>; format?: { duration?: string } };
    const stream = parsed.streams?.[0];
    const duration = Number(parsed.format?.duration);
    if (!stream?.codec_name || !Number.isFinite(duration) || duration <= 0) throw new Error("vídeo ou duração ausente");
    const trackDuration = Number(stream.duration);
    const videoDuration = Number.isFinite(trackDuration) && trackDuration > 0 ? trackDuration : duration;
    return { description: JSON.stringify(stream), duration, videoDuration };
  } catch (error) {
    canceled(signal);
    throw diskFailure(error) ?? new ProxyError("E_PROXY_SOURCE_CODEC", "não foi possível identificar o codec da fonte", "Confira a mídia e o ffprobe.", error);
  }
}
async function digest(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
/** A validação decodifica o arquivo inteiro; também precisa detectar travamento do driver. */
export async function validateProxyDecode(file: string, ffmpeg: string, selected: ProxyRoute, signal?: AbortSignal, runner = runProxyFfmpeg): Promise<void> {
  await runner(ffmpeg, ["-v", "error", "-nostats", "-stats_period", "2", "-progress", "pipe:2", "-xerror", ...(selected === "nvidia" ? cudaInput : []), "-i", file,
    "-map", "0:v:0", ...(selected === "nvidia" ? ["-vf", "format=cuda"] : []), "-c:v", "wrapped_avframe", "-f", "null", "-"], signal, undefined, false, 60_000);
}
async function validate(file: string, ffprobe: string, ffmpeg: string, duration: number, selected: ProxyRoute, signal?: AbortSignal, expected?: string): Promise<void> {
  const info = await lstat(file);
  if (!info.isFile() || info.size === 0) throw new Error("arquivo de cache inválido");
  if (expected !== undefined && await digest(file, signal) !== expected) throw new Error("digest do cache divergente");
  const { stdout } = await run(ffprobe, ["-v", "error", "-nofind_stream_info", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,duration:format=duration", "-of", "json", file], { signal, windowsHide: true });
  const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_name?: string; width?: number; height?: number; duration?: string }>; format?: { duration?: string } };
  const actual = Number(parsed.format?.duration ?? parsed.streams?.[0]?.duration);
  if (parsed.streams?.[0]?.codec_name !== "av1" || !parsed.streams[0].width || !parsed.streams[0].height || Math.max(parsed.streams[0].width, parsed.streams[0].height) > proxyMaxEdge || !Number.isFinite(actual) || Math.abs(actual - duration) > Math.max(0.25, duration * 0.02)) throw new Error("codec ou duração do proxy inválido");
  await validateProxyDecode(file, ffmpeg, selected, signal);
}
/** Serializa a publicação com lock liberado pelo sistema ao encerrar o processo. */
export async function acquireProxyPublicationLock(cacheDir: string, signal?: AbortSignal): Promise<() => void> {
  const legacy = join(cacheDir, ".publish-lock");
  try {
    await lstat(legacy);
    throw new ProxyError("E_PROXY_BUSY", "lock antigo sem identidade verificável", "Encerre todos os processos FrankFrames e somente então remova manualmente: " + legacy);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const db = new DatabaseSync(join(cacheDir, ".publish-lock.sqlite"), { timeout: 0 });
  try {
    for (let attempt = 0; ; attempt++) {
      canceled(signal);
      try { db.exec("BEGIN IMMEDIATE"); break; }
      catch (error) {
        if ((error as { errcode?: number }).errcode !== 5) throw error;
        if (attempt >= 300) throw new ProxyError("E_PROXY_BUSY", "cache ocupado", "Aguarde o processo de publicação terminar e tente novamente.");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return () => { try { db.exec("ROLLBACK"); } finally { db.close(); } };
  } catch (error) { db.close(); throw error; }
}
/** Gera um proxy MP4 independente; o arquivo original nunca é aberto para escrita. */
export async function generateProxy(options: ProxyOptions): Promise<ProxyResult> {
  const { source, cacheDir, ffmpeg, ffprobe, signal } = options;
  let temp: string | undefined;
  let unlock: (() => void) | undefined;
  const maxBytes = options.maxCacheBytes ?? 20 * 1024 ** 3;
  const maxEntries = options.maxCacheEntries ?? 100;
  const maxTemporaryBytes = options.maxTemporaryBytes ?? 2 * 1024 ** 3;
  const interpolation = options.interpolation;
  if (interpolation && (!Number.isFinite(interpolation.start) || interpolation.start < 0 || !Number.isFinite(interpolation.duration) || interpolation.duration <= 0 ||
      (interpolation.plain !== undefined && (interpolation.plain !== true || interpolation.quality !== "none" || interpolation.timelineRate === undefined || interpolation.frameRate === undefined || interpolation.denoise !== undefined || interpolation.stabilize !== undefined)) ||
      (interpolation.holdLastSourceFrame !== undefined && (interpolation.holdLastSourceFrame !== true || !interpolation.plain || interpolation.timelinePhase !== undefined)) ||
      (interpolation.mirrorOrientation !== undefined && (!interpolation.plain || ![0,90,-90,180,-180,270,-270].includes(interpolation.mirrorOrientation.rotation) || !Number.isSafeInteger(interpolation.mirrorOrientation.displayWidth) || interpolation.mirrorOrientation.displayWidth<1 || !Number.isSafeInteger(interpolation.mirrorOrientation.displayHeight) || interpolation.mirrorOrientation.displayHeight<1)) ||
      !Number.isFinite(interpolation.fps) || (interpolation.quality !== "none" && !Number.isInteger(interpolation.fps)) || interpolation.fps < 1 || interpolation.fps > 240 || !["none", "fast", "medium", "slow"].includes(interpolation.quality) ||
      (interpolation.frameRate !== undefined && (!Number.isSafeInteger(interpolation.frameRate.num) || interpolation.frameRate.num <= 0 || !Number.isSafeInteger(interpolation.frameRate.den) || interpolation.frameRate.den <= 0 || Math.abs(interpolation.fps-interpolation.frameRate.num/interpolation.frameRate.den)>1e-9 || interpolation.quality !== "none")) ||
      (interpolation.timelineRate !== undefined && (!Number.isFinite(interpolation.timelineRate) || interpolation.timelineRate < 0.1 || interpolation.timelineRate > 10 || interpolation.quality !== "none" || (!interpolation.denoise && !interpolation.plain) || !!interpolation.stabilize)) ||
      (interpolation.timelineStart !== undefined && (!Number.isFinite(interpolation.timelineStart) || interpolation.timelineStart < 0 || interpolation.timelineRate === undefined)) ||
      (interpolation.timelinePhase !== undefined && (interpolation.timelineRate === undefined || !Number.isFinite(interpolation.timelinePhase.elapsed) || !Number.isFinite(interpolation.timelinePhase.duration) || interpolation.timelinePhase.duration <= 0 || interpolation.timelinePhase.elapsed + interpolation.duration / interpolation.timelineRate > interpolation.timelinePhase.duration + 1e-9)) ||
      (interpolation.quality === "none" && (interpolation.stabilize ? Math.abs(interpolation.fps-interpolation.stabilize.fps.num/interpolation.stabilize.fps.den)>1e-9 : (!interpolation.denoise && !interpolation.plain) || (!interpolation.frameRate && !Number.isInteger(interpolation.fps)))) ||
      (interpolation.denoise !== undefined && (!Number.isFinite(interpolation.denoise) || interpolation.denoise < 0 || interpolation.denoise > 10)) ||
      (interpolation.stabilize !== undefined && (!Number.isFinite(interpolation.stabilize.intensity) || interpolation.stabilize.intensity <= 0 || interpolation.stabilize.intensity > 100 || !Number.isSafeInteger(interpolation.stabilize.fps.num) || interpolation.stabilize.fps.num <= 0 || !Number.isSafeInteger(interpolation.stabilize.fps.den) || interpolation.stabilize.fps.den <= 0))))
    throw new ProxyError("E_PROXY_INTERPOLATION", "janela ou qualidade de interpolação inválida", "Informe início, duração, FPS e qualidade válidos.");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxTemporaryBytes) || maxTemporaryBytes < 1)
    throw new ProxyError("E_PROXY_LIMIT", "limites de cache inválidos", "Informe limites inteiros positivos.");
  try {
    const priorLease = currentVideoGpuLease();
    const initial = await identity(source, signal);
    return await withVideoGpuSlot(() => withExclusiveVideoWork(async waited => {
      try {
        if (waited || priorLease === undefined || currentVideoGpuLease() !== priorLease) {
          let current: string;
          try { current = await identity(source, signal); }
          catch (error) {
            canceled(signal);
            if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
              throw new ProxyError("E_PROXY_CHANGED", "fonte removida durante a espera", "Atualize a Biblioteca e tente novamente.");
            throw error;
          }
          if (current !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a espera", "Atualize a Biblioteca e tente novamente.");
        }
        const facts = await detectFfmpeg(ffmpeg);
        assertFfmpegAllowed(facts, "distribution");
        const selected = await route(signal);
        if (interpolation?.stabilize && selected !== "nvidia") throw new ProxyError("E_PROXY_GPU_UNSUPPORTED", "prévia estabilizada exige NVIDIA Vulkan", "Use uma GPU compatível para visualizar o efeito.");
        if (interpolation?.grade && (interpolation.grade.mode !== (selected === "nvidia" ? "vulkan" : "cpu") || typeof interpolation.grade.text !== "string" || typeof interpolation.grade.key !== "string"))
          throw new ProxyError("E_PROXY_INTERPOLATION", "correção de cor incompatível com a rota", "Atualize a prévia e confira a capacidade da GPU.");
        const encoder = selected === "nvidia" ? (interpolation ? "av1_vulkan" : "av1_nvenc") : "libsvtav1";
        if (!facts.encoders.includes(encoder)) throw new ProxyError("E_PROXY_ENCODER", "encoder AV1 indisponível", "Instale o FFmpeg permitido com o encoder necessário.");
        const real = JSON.parse(initial) as { real: string };
        const codec = await sourceCodec(real.real, ffprobe, signal);
        if (interpolation?.mirrorOrientation) {
          const orientation = await probeVideo(ffprobe, real.real, signal), expected = interpolation.mirrorOrientation;
          if (!orientation.mirrored || orientation.rotation!==expected.rotation || orientation.displayWidth!==expected.displayWidth || orientation.displayHeight!==expected.displayHeight)
            throw new ProxyError("E_PROXY_INTERPOLATION", "orientação divergente da fonte", "Atualize a prévia e confira a mídia.");
        }
        if (interpolation && interpolation.start + interpolation.duration > codec.videoDuration + 1e-6)
          throw new ProxyError("E_PROXY_INTERPOLATION", "janela excede a duração da fonte", "Escolha um trecho dentro da mídia.");
        const expectedDuration = interpolation ? interpolation.timelineRate !== undefined
          ? visibleFrameSpan(interpolation.timelineStart ?? 0, interpolation.duration / interpolation.timelineRate, interpolation.frameRate ?? {num:interpolation.fps,den:1}).count / interpolation.fps
          : interpolation.duration : codec.duration;
        const gradeIdentity = interpolation?.grade && { mode: interpolation.grade.mode, key: interpolation.grade.key, digest: createHash("sha256").update(interpolation.grade.text).digest("hex") };
        const key = createHash("sha256").update(JSON.stringify({ version: 5, initial, selected, ...(interpolation ? { interpolation: { ...interpolation, ...(interpolation.timelineRate !== undefined ? { timelinePlanVersion: 4 } : {}), ...(interpolation.holdLastSourceFrame ? {holdPlanVersion:2} : {}), ...(gradeIdentity ? { grade: gradeIdentity } : {}) } } : {}) })).digest("hex");
        await mkdir(cacheDir, { recursive: true });
        const entry = join(cacheDir, key);
        const file = join(entry, "proxy.mp4");
        const checkCache = async () => {
          const expected = (await readFile(join(entry, "sha256"), "utf8")).trim();
          if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error("digest ausente ou inválido");
          await validate(file, ffprobe, ffmpeg, expectedDuration, selected, signal, expected);
        };
        let exists = true;
        try { await lstat(entry); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false; else throw error; }
        if (exists) {
          try { await checkCache(); } catch (error) { canceled(signal); throw diskFailure(error) ?? new ProxyError("E_PROXY_CACHE", "cache inválido", "Remova a entrada inteira do cache e tente novamente: " + entry, error); }
          if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou", "Tente novamente após terminar a edição.");
          return { file, key, route: selected, cached: true };
        }
        temp = join(cacheDir, `.${randomUUID()}.partial`);
        await mkdir(temp);
        const output = join(temp, "proxy.mp4");
        if (interpolation?.grade) await writeFile(join(temp, interpolation.grade.mode === "vulkan" ? "proxy-grade.hook" : "proxy-grade.cube"), interpolation.grade.text, "utf8");
        if (interpolation?.stabilize) {
          const {fps,intensity} = interpolation.stabilize;
          const rate=fps.num/fps.den, start=Math.round(interpolation.start*rate);
          const count=Math.max(1,Math.ceil(interpolation.duration*rate-1e-9));
          const measured=await measureCameraMotion(ffmpeg,real.real,fps,start,count,resolve(temp),signal);
          const correction=stabilizeTrajectory(measured,Math.max(1,Math.round(rate/4)),intensity/100);
          const shifts=Array.from({length:Math.ceil(interpolation.duration*interpolation.fps-1e-9)},(_,frame)=>{
            const position=interpolation.quality === "none" ? frame*rate/interpolation.fps : (interpolation.start+frame/interpolation.fps)*rate-start;
            const before=Math.max(0,Math.min(correction.length-1,Math.floor(position))),after=Math.min(before+1,correction.length-1);
            if(before===after || measured[after]===null) return correction[before]!;
            const phase=Math.max(0,Math.min(1,position-before));
            const [x0,y0]=correction[before]!,[x1,y1]=correction[after]!;
            return [x0+(x1-x0)*phase,y0+(y1-y0)*phase] as const;
          });
          await writeFile(join(temp,"proxy-stabilize.hook"),stabilizationShader(shifts,intensity/100));
        }
        const info = JSON.parse(codec.description) as { codec_name: string; width: number; height: number };
        const dimensions=interpolation?.mirrorOrientation ? {width:interpolation.mirrorOrientation.displayWidth,height:interpolation.mirrorOrientation.displayHeight} : info;
        const size = proxyDimensions(dimensions.width, dimensions.height);
        if (selected === "nvidia" && interpolation && (size.width < vulkanAv1MinSize.width || size.height < vulkanAv1MinSize.height))
          throw new ProxyError("E_PROXY_GPU_UNSUPPORTED", `fonte ${size.width}x${size.height} menor que o mínimo do av1_vulkan (${vulkanAv1MinSize.width}x${vulkanAv1MinSize.height})`, "Use uma fonte maior ou um efeito que dispense o proxy Vulkan.");
        const args = interpolation ? interpolatedProxyArgs(selected, real.real, resolve(output), interpolation, size, maxTemporaryBytes)
          : ["-hide_banner", "-loglevel", "verbose", "-xerror", ...(selected === "nvidia" ? (info.codec_name === "mpeg4" ? cudaInput.filter(arg => arg !== "-nofind_stream_info") : cudaInput) : []), "-i", real.real, "-map", "0:v:0", "-map", "0:a:0?", "-vf", (selected === "nvidia" ? "scale_cuda=" : "scale=") + proxyScale, "-c:v", selected === "nvidia" ? "av1_nvenc" : "libsvtav1", ...(selected === "nvidia" ? ["-pix_fmt", "cuda", "-preset", "p4", "-cq", "28"] : ["-preset", "10", "-crf", "42"]), "-c:a", "aac", "-fs", String(maxTemporaryBytes), "-n", output];
        args.splice(1, 0, "-nostats", "-stats_period", "2", "-progress", "pipe:2");
        if (interpolation?.timelineRate !== undefined) {
          const position = args.indexOf("-vf");
          if (position < 0 || !args[position+1]) throw new Error("filtro de proxy ausente");
          await writeFile(join(temp, "proxy-timing.filter"), args[position+1]!, "utf8");
          args.splice(position, 2, "-/filter:v", "proxy-timing.filter");
        }
        try { await runProxyEncoder(ffmpeg, args, selected, interpolation !== undefined, signal, interpolation?.grade || interpolation?.stabilize || interpolation?.timelineRate !== undefined ? resolve(temp) : undefined, interpolation?.grade?.mode === "vulkan" || !!interpolation?.stabilize); }
        catch (error) { throw diagnoseProxyFailure(error, selected, codec.description, signal); }
        if ((await stat(output)).size >= maxTemporaryBytes)
          throw new ProxyError("E_PROXY_LIMIT", "limite de arquivo temporário atingido", "Aumente maxTemporaryBytes ou use uma fonte menor.");
        try { await validate(output, ffprobe, ffmpeg, expectedDuration, selected, signal); }
        catch (error) { canceled(signal); throw diskFailure(error) ?? new ProxyError("E_PROXY_VALIDATE", `validação completa falhou na rota ${selected}, fonte ${codec.description}: ${String((error as { stderr?: string }).stderr ?? error)}`, "Confira a mídia, o decodificador e o driver; nenhuma troca de rota foi feita.", error); }
        await writeFile(join(temp, "sha256"), await digest(output, signal));
        if (interpolation?.grade) await rm(join(temp, interpolation.grade.mode === "vulkan" ? "proxy-grade.hook" : "proxy-grade.cube"));
        if (interpolation?.timelineRate !== undefined) await rm(join(temp, "proxy-timing.filter"));
        if (interpolation?.stabilize) {
          await rm(join(temp,"proxy-stabilize.hook"));
          await rm(join(temp,"camera-motion.hook"),{force:true});
        }
        if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a geração", "Tente novamente após terminar a edição.");
        canceled(signal);
        // A transação protege a contagem e a publicação entre processos.
        unlock = await acquireProxyPublicationLock(cacheDir, signal);
        const entries = (await readdir(cacheDir, { withFileTypes: true })).filter((item) => item.isDirectory() && /^[a-f0-9]{64}$/.test(item.name));
        let bytes = (await stat(output)).size + (await stat(join(temp, "sha256"))).size;
        for (const item of entries) {
          for (const name of await readdir(join(cacheDir, item.name))) {
            const info = await lstat(join(cacheDir, item.name, name));
            if (!info.isFile()) throw new ProxyError("E_PROXY_CACHE", "entrada de cache inválida", "Inspecione a entrada antes de tentar novamente.");
            bytes += info.size;
          }
        }
        if (!entries.some((item) => item.name === key) && (entries.length >= maxEntries || bytes > maxBytes))
          throw new ProxyError("E_PROXY_LIMIT", "limite de cache atingido", "Libere espaço no cache ou aumente os limites.");
        canceled(signal);
        if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a geração", "Tente novamente após terminar a edição.");
        canceled(signal);
        try { await rename(temp, entry); }
        catch (error) {
          if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          try { await checkCache(); } catch (cause) { canceled(signal); throw diskFailure(cause) ?? new ProxyError("E_PROXY_CACHE", "cache concorrente inválido", "Remova o cache indicado: " + entry, cause); }
          if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a geração", "Tente novamente após terminar a edição.");
          canceled(signal);
          return { file, key, route: selected, cached: true };
        }
        return { file, key, route: selected, cached: false };
      } finally {
        if (unlock) unlock();
        if (temp) await rm(temp, { recursive: true, force: true });
      }
    }, signal), signal);
  } catch (error) {
    canceled(signal);
    if (error instanceof ProxyError || error instanceof EncodePolicyError) throw error;
    throw diskFailure(error) ?? new ProxyError("E_PROXY_IO", "falha ao gerar ou verificar proxy", "Confira os caminhos, permissões e ferramentas de vídeo.", error);
  }
}
