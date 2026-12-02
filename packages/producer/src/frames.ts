// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { probeVideo, probeVideoDuration, removeOrWarn } from "@frankframes/engine";
import { inspectVulkanLuma, inspectVulkanLumaGroup, vulkanLumaReadbackBytes, writeFrameLumaShader } from "./frame-luma-vulkan.ts";
import { physicalVideoGpuPolicy } from "./video-gpu-policy.ts";
import { withExclusiveVideoWork, withVideoGpuSlot } from "./gpu-slot.ts";

const run = promisify(execFile);

/** Códigos do comando `frames` (entram no `docs/reference/diagnostics.md`). */
export const FRAMES_ERROR_CODES = ["E_FRAMES_INPUT", "E_FRAMES_TIME", "E_FRAMES_GPU"] as const;
export type FramesCode = (typeof FRAMES_ERROR_CODES)[number];

/** Falha do `frames`, com código estável e dica acionável. */
export class FramesError extends Error {
  readonly code: FramesCode;
  readonly hint: string;

  constructor(code: FramesCode, message: string, hint: string) {
    super(message);
    this.name = "FramesError";
    this.code = code;
    this.hint = hint;
  }
}

/** Miniatura em cinza usada nas estatísticas: 64×36 = 2304 bytes. */
const THUMB_WIDTH = 64;
const THUMB_HEIGHT = 36;
/** Abaixo deste desvio padrão (escala 0–255) o frame é chapado: tela preta, fundo sem texto. */
const UNIFORM_STD = 2;
const VULKAN_GROUP_WINDOW = 8;
const VULKAN_GROUP_LIMIT = 64;
const TIME_HINT = "use segundos ou porcentagem, ex. `--at 10%,2.5`";

interface FrameLuma {
  /** Instante em segundos (arredondado a 1 ms). */
  t: number;
  meanLuma: number;
  stdLuma: number;
  /** `stdLuma < 2`: nada para ver neste instante. */
  uniform: boolean;
}
export interface FrameStat extends FrameLuma { png: string }

export interface FramesMetricsReport {
  file: string;
  durationSeconds: number;
  frames: Array<FrameLuma & { png?: string }>;
  processing?: { route: "vulkan" | "cpu"; analysisReadbackBytes: number };
}
export interface FramesReport extends FramesMetricsReport {
  frames: FrameStat[];
}

const ms = (seconds: number): number => Math.round(seconds * 1000);

/**
 * Lê `--at`: lista separada por vírgula de segundos (`1.5`) ou porcentagens da duração (`10%`).
 * Cada instante precisa estar em `[0, duração)`. Devolve em ordem crescente, sem repetidos (a 1 ms).
 */
export function parseFrameTimes(spec: string, durationSeconds: number): number[] {
  const tokens = spec.split(",").map((token) => token.trim());
  if (tokens.some((token) => token === "")) {
    throw new FramesError("E_FRAMES_TIME", `lista de instantes vazia ou com item vazio: "${spec}"`, TIME_HINT);
  }
  const found = new Map<number, number>();
  for (const token of tokens) {
    if (!/^\d+(?:\.\d+)?%?$/.test(token)) {
      throw new FramesError("E_FRAMES_TIME", `instante inválido: "${token}"`, TIME_HINT);
    }
    const value = token.endsWith("%") ? (Number(token.slice(0, -1)) * durationSeconds) / 100 : Number(token);
    const rounded = ms(value);
    if (!(value >= 0) || rounded / 1000 >= durationSeconds) {
      throw new FramesError("E_FRAMES_TIME", `instante fora do vídeo: "${token}" (duração ${durationSeconds} s; vale de 0 até antes do fim)`, TIME_HINT);
    }
    found.set(rounded, rounded / 1000);
  }
  return [...found.entries()].sort((a, b) => a[0] - b[0]).map(([, seconds]) => seconds);
}

/** Média e desvio padrão (população) dos bytes de uma miniatura em cinza. */
export function lumaStats(gray: Uint8Array): { meanLuma: number; stdLuma: number } {
  let sum = 0;
  for (const value of gray) sum += value;
  const mean = sum / gray.length;
  let squares = 0;
  for (const value of gray) squares += (value - mean) ** 2;
  return { meanLuma: mean, stdLuma: Math.sqrt(squares / gray.length) };
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

function tail(text: string): string {
  return text.trim().split("\n").slice(-3).join(" | ");
}

async function ffmpeg(binary: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
  try {
    const { stdout } = await run(binary, ["-hide_banner", "-loglevel", "error", "-nostdin", ...args], {
      encoding: "buffer",
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      signal,
    });
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    const failure = error as NodeJS.ErrnoException & { stderr?: Buffer };
    const detail = failure.stderr !== undefined && failure.stderr.length > 0 ? tail(failure.stderr.toString("utf8")) : failure.message;
    throw new FramesError("E_FRAMES_INPUT", `o FFmpeg não conseguiu ler o vídeo: ${detail}`, "renderize antes: `frankframes render … --preset draft`");
  }
}

function groupTimes(times: number[]): number[][] {
  const groups: number[][] = [];
  for (const time of times) {
    const group = groups.at(-1);
    if (group && group.length < VULKAN_GROUP_LIMIT && time - group[0]! <= VULKAN_GROUP_WINDOW) group.push(time);
    else groups.push([time]);
  }
  return groups;
}

export interface InspectFramesOptions {
  ffmpeg: string;
  ffprobe: string;
  input: string;
  /** Mesma forma do `--at`: `"10%,50%"` ou `"1.5,3"`. */
  at: string;
  outDir: string;
  statsOnly?: boolean;
  signal?: AbortSignal;
}

/**
 * Extrai um PNG por instante e mede a luminância de uma miniatura 64×36 cinza: dá ao agente (ou à pessoa) uma
 * conferência objetiva de "tem alguma coisa na tela" antes de abrir as imagens. Não decodifica nada além do necessário.
 */
export function inspectFrames(options: InspectFramesOptions & { statsOnly?: false }): Promise<FramesReport>;
export function inspectFrames(options: InspectFramesOptions): Promise<FramesMetricsReport>;
export async function inspectFrames(options: InspectFramesOptions): Promise<FramesMetricsReport> {
  return withVideoGpuSlot(() => withExclusiveVideoWork(() => inspectFramesInternal(options), options.signal), options.signal);
}

async function inspectFramesInternal(options: InspectFramesOptions): Promise<FramesMetricsReport> {
  options.signal?.throwIfAborted();
  if (!existsSync(options.input)) {
    throw new FramesError("E_FRAMES_INPUT", `arquivo ausente: ${options.input}`, "renderize antes: `frankframes render … --preset draft`");
  }
  let durationSeconds: number;
  try {
    durationSeconds = await probeVideoDuration(options.ffprobe, options.input, options.signal);
  } catch (error) {
    options.signal?.throwIfAborted();
    throw new FramesError("E_FRAMES_INPUT", `não consegui medir a duração de ${options.input}: ${(error as Error).message}`, "renderize antes: `frankframes render … --preset draft`");
  }
  const times = parseFrameTimes(options.at, durationSeconds);
  let route: "nvidia" | "cpu";
  try { route = await physicalVideoGpuPolicy("FRAMES", undefined, process.platform, options.signal); }
  catch (error) { options.signal?.throwIfAborted(); throw new FramesError("E_FRAMES_GPU", (error as Error).message, "Confira o adaptador e o driver de vídeo."); }
  const file = options.input;
  const duration = Math.round(durationSeconds * 1000) / 1000;
  const frameStats = (t: number, png: string | undefined, meanLuma: number, stdLuma: number) =>
    ({ t, ...(png === undefined ? {} : { png }), meanLuma: round1(meanLuma), stdLuma: round1(stdLuma), uniform: stdLuma < UNIFORM_STD });
  if (route === "nvidia") {
    const directory = await mkdtemp(join(tmpdir(), "ff-luma-vulkan-"));
    try {
      const orientation = await probeVideo(options.ffprobe, options.input, options.signal);
      if (!options.statsOnly) await mkdir(options.outDir, { recursive: true });
      await writeFrameLumaShader(directory);
      const frames: FramesMetricsReport["frames"] = [];
      const analysis = { ffmpeg: options.ffmpeg, input: resolve(options.input), directory, orientation, signal: options.signal };
      let analysisReadbackBytes = 0;
      const groups = groupTimes(times);
      for (const group of groups) {
        options.signal?.throwIfAborted();
        const measuredGroup = group.length > 1 ? await inspectVulkanLumaGroup({ ...analysis, snapshots: !options.statsOnly }, group) : undefined;
        analysisReadbackBytes += measuredGroup?.bytes ?? 0;
        for (const [index, t] of group.entries()) {
          const png = options.statsOnly ? undefined : join(options.outDir, `t-${ms(t)}.png`);
          let measured = measuredGroup?.frames[index];
          if (measured && png !== undefined && measured.png !== undefined) await copyFile(measured.png, png);
          if (!measured) {
            measured = await inspectVulkanLuma({ ...analysis, time: t, png: png === undefined ? undefined : resolve(png) });
            if (measured) analysisReadbackBytes += vulkanLumaReadbackBytes;
          }
          if (!measured || (png !== undefined && !existsSync(png))) {
            throw new FramesError("E_FRAMES_TIME", `o vídeo não tem frame em t=${t} s`, "use um instante um pouco antes do fim, ex. `--at 90%`");
          }
          frames.push(frameStats(t, png, measured.meanLuma, measured.stdLuma));
        }
      }
      options.signal?.throwIfAborted();
      return { file, durationSeconds: duration, frames, processing: { route: "vulkan", analysisReadbackBytes } };
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof FramesError) throw error;
      const stderr = (error as { stderr?: Buffer }).stderr;
      throw new FramesError("E_FRAMES_GPU", stderr?.length ? tail(stderr.toString()) : (error as Error).message,
        "Confira se o FFmpeg do FrankFrames e o driver NVIDIA suportam o codec e a orientação deste vídeo.");
    } finally { await removeOrWarn(directory); }
  }
  if (!options.statsOnly) await mkdir(options.outDir, { recursive: true });

  const frames: FramesMetricsReport["frames"] = [];
  for (const t of times) {
    options.signal?.throwIfAborted();
    const png = options.statsOnly ? undefined : join(options.outDir, `t-${ms(t)}.png`);
    const grayFilter = `scale=${THUMB_WIDTH}:${THUMB_HEIGHT},format=gray`;
    const gray = await ffmpeg(options.ffmpeg, [
      "-ss", String(t), "-i", options.input, "-an",
      ...(png === undefined ? ["-filter_complex", `[0:v]${grayFilter}[gray]`] :
        ["-filter_complex", `[0:v]split=2[png][thumb];[thumb]${grayFilter}[gray]`, "-map", "[png]", "-frames:v", "1", "-y", png]),
      "-map", "[gray]", "-frames:v", "1", "-f", "rawvideo", "pipe:1",
    ], options.signal);
    if (png !== undefined && !existsSync(png)) {
      throw new FramesError("E_FRAMES_TIME", `o vídeo não tem frame em t=${t} s`, "use um instante um pouco antes do fim, ex. `--at 90%`");
    }
    if (gray.length !== THUMB_WIDTH * THUMB_HEIGHT) {
      throw new FramesError("E_FRAMES_INPUT", `miniatura de t=${t} s com ${gray.length} bytes (esperado ${THUMB_WIDTH * THUMB_HEIGHT})`, "renderize antes: `frankframes render … --preset draft`");
    }
    const { meanLuma, stdLuma } = lumaStats(gray);
    frames.push(frameStats(t, png, meanLuma, stdLuma));
  }
  options.signal?.throwIfAborted();
  return { file, durationSeconds: duration, frames, processing: { route: "cpu", analysisReadbackBytes: 0 } };
}
