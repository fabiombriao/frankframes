// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Experimento CUDA → Vulkan: sem download intermediário e sem codificação de vídeo. */
export function cudaVulkanBlendArgs(base: string, top: string): string[] {
  if (!base.trim() || !top.trim()) throw new Error("E_VIDEO_BLEND_SOURCE: duas fontes são obrigatórias");
  const input = (path: string) => ["-hwaccel", "cuda", "-hwaccel_device", "cu", "-hwaccel_output_format", "cuda", "-i", path];
  return ["-hide_banner", "-loglevel", "debug", "-init_hw_device", "cuda=cu:0", "-init_hw_device", "vulkan=vk:0",
    "-filter_hw_device", "vk", ...input(base), ...input(top), "-filter_complex",
    "[0:v]trim=end_frame=1,setpts=PTS-STARTPTS,hwmap=derive_device=vulkan:mode=read+direct[a];" +
    "[1:v]trim=end_frame=1,setpts=PTS-STARTPTS,hwmap=derive_device=vulkan:mode=read+direct[b];" +
    "[a][b]libplacebo=inputs=2:format=rgba,hwdownload,format=rgba,showinfo[out]",
    "-map", "[out]", "-frames:v", "1", "-an", "-f", "null", "-"];
}

/** O resultado só é aceito se ambos os decoders escolherem CUDA e houver um quadro final. */
export async function probeCudaVulkanBlend(ffmpeg: string, base: string, top: string): Promise<string> {
  let stderr: string;
  try {
    ({ stderr } = await promisify(execFile)(ffmpeg, cudaVulkanBlendArgs(base, top), { maxBuffer: 16 * 1024 * 1024 }));
  } catch (error) {
    const detail = String((error as { stderr?: string }).stderr ?? error);
    const relevant = detail.split(/\r?\n/).filter((line) => /Failed to map frame|Error while filtering|Function not implemented|Error initializing|Impossible to convert/i.test(line)).join("\n");
    throw new Error(`E_VIDEO_BLEND_INTEROP: experimento falhou: ${relevant || detail.slice(-2000)}`);
  }
  if ((stderr.match(/Format cuda chosen by get_format\(\)/gi) ?? []).length < 2)
    throw new Error("E_VIDEO_BLEND_INTEROP: decodificação CUDA das duas fontes não comprovada");
  const checksums = [...stderr.matchAll(/\bn:\s*0\s+pts:.*?\bchecksum:([0-9A-F]{8})/gi)];
  if (checksums.length !== 1) throw new Error("E_VIDEO_BLEND_INTEROP: resultado ausente ou ambíguo");
  return checksums[0]![1]!;
}
