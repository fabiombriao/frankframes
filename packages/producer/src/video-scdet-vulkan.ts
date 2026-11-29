// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface VulkanSceneOptions { path: string; offset?: number; duration?: number; threshold?: number; signal?: AbortSignal }
export interface VulkanSceneCut { time: number; score: number }
type Runner = (file: string, args: string[], signal?: AbortSignal) => Promise<{ stdout: string; stderr: string }>;
const run: Runner = (file, args, signal) => promisify(execFile)(file, args, { maxBuffer: 16 * 1024 * 1024, signal });

export function vulkanSceneArgs(options: VulkanSceneOptions): string[] {
  const { path, offset = 0, duration, threshold = 10 } = options;
  if (!path.trim() || !Number.isFinite(offset) || offset < 0 || (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) || !Number.isFinite(threshold) || threshold <= 0 || threshold > 100)
    throw new Error("E_SCDET_VULKAN: opções inválidas");
  return ["-hide_banner", "-nostdin", "-loglevel", "verbose", "-xerror", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", String(offset),
    ...(duration === undefined ? [] : ["-t", String(duration)]), "-i", path, "-map", "0:v:0", "-an", "-vf", `scale_vulkan=w=320:h=180,scdet_vulkan=threshold=${threshold}:sc_pass=1,metadata=mode=print:file=-`, "-f", "null", "-"];
}

export function parseVulkanSceneMetadata(text: string): VulkanSceneCut[] {
  if (!text.trim()) return [];
  const blocks = text.trim().split(/\r?\n(?=frame:)/);
  let last = -1;
  return blocks.map((block) => {
    const lines = block.split(/\r?\n/);
    const header = /^frame:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\d.]+)$/.exec(lines[0] ?? "");
    const score = lines.filter((line) => /^lavfi\.scd\.score=/.test(line));
    const time = lines.filter((line) => /^lavfi\.scd\.time=/.test(line));
    if (!header || score.length !== 1 || time.length !== 1 || lines.length !== 4 || !/^lavfi\.scd\.mafd=[\d.]+$/.test(lines[1] ?? "") || !/^lavfi\.scd\.score=[\d.]+$/.test(score[0]!) || !/^lavfi\.scd\.time=[\d.]+$/.test(time[0]!)) throw new Error("E_SCDET_VULKAN: metadados inválidos");
    const t = Number(header[1]), s = Number(score[0]!.split("=")[1]), st = Number(time[0]!.split("=")[1]);
    if (!Number.isFinite(t) || !Number.isFinite(s) || !Number.isFinite(st) || t < 0 || t < last || s < 0 || s > 100 || Math.abs(t - st) > 0.001) throw new Error("E_SCDET_VULKAN: metadados fora do intervalo");
    last = t;
    return { time: t, score: s };
  });
}

/** Tempos relativos ao início solicitado; o grafo não solicita hwdownload explícito. */
export async function detectVulkanScenes(ffmpeg: string, options: VulkanSceneOptions, runner: Runner = run): Promise<VulkanSceneCut[]> {
  const args = vulkanSceneArgs(options);
  let result: { stdout: string; stderr: string };
  try { result = await runner(ffmpeg, args, options.signal); } catch (error) { throw new Error(`E_SCDET_VULKAN: falha no dispositivo, codec ou processamento: ${String(error)}`, { cause: error }); }
  if (!/Device \d+ selected:.*NVIDIA/i.test(result.stderr) || !/Vulkan decoder initialization successful/i.test(result.stderr) || !/pixfmt:vulkan/i.test(result.stderr))
    throw new Error("E_SCDET_VULKAN: decodificação NVIDIA Vulkan não comprovada");
  return parseVulkanSceneMetadata(result.stdout);
}
