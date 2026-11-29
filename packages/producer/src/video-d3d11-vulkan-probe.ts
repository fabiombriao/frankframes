// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Sonda isolada: D3D11VA → hwmap direto → composição Vulkan; só o resultado é descarregado. */
export function d3d11VulkanBlendArgs(base: string, top: string): string[] {
  if (!base.trim() || !top.trim()) throw new Error("E_VIDEO_BLEND_SOURCE: duas fontes são obrigatórias");
  const input = (path: string) => ["-hwaccel", "d3d11va", "-hwaccel_device", "dx", "-hwaccel_output_format", "d3d11", "-i", path];
  return ["-hide_banner", "-loglevel", "debug", "-init_hw_device", "d3d11va=dx:0", "-init_hw_device", "vulkan=vk:0",
    "-filter_hw_device", "vk", ...input(base), ...input(top), "-filter_complex",
    "[0:v]trim=end_frame=1,setpts=PTS-STARTPTS,hwmap=derive_device=vulkan:mode=read+direct[a];" +
    "[1:v]trim=end_frame=1,setpts=PTS-STARTPTS,hwmap=derive_device=vulkan:mode=read+direct[b];" +
    "[a][b]libplacebo=inputs=2:format=rgba,hwdownload,format=rgba,showinfo[out]",
    "-map", "[out]", "-frames:v", "1", "-an", "-f", "null", "-"];
}

export async function probeD3d11VulkanBlend(ffmpeg: string, base: string, top: string): Promise<string> {
  let stderr: string;
  try {
    ({ stderr } = await promisify(execFile)(ffmpeg, d3d11VulkanBlendArgs(base, top), { maxBuffer: 16 * 1024 * 1024 }));
  } catch (error) {
    const detail = String((error as { stderr?: string }).stderr ?? error);
    const relevant = detail.split(/\r?\n/).filter((line) => /Failed to map|Failed to creat|Failed to configure|Error while filtering|Function not implemented|Error initializing|Impossible to convert|Error reinitializing|not implemented/i.test(line)).join("\n");
    throw new Error(`E_VIDEO_BLEND_INTEROP: experimento D3D11 falhou: ${relevant || detail.slice(-2000)}`);
  }
  if ((stderr.match(/Format d3d11 chosen by get_format\(\)/gi) ?? []).length < 2)
    throw new Error("E_VIDEO_BLEND_INTEROP: decodificação D3D11 das duas fontes não comprovada");
  const checksums = [...stderr.matchAll(/\bn:\s*0\s+pts:.*?\bchecksum:([0-9A-F]{8})/gi)];
  if (checksums.length !== 1) throw new Error("E_VIDEO_BLEND_INTEROP: resultado ausente ou ambíguo");
  return checksums[0]![1]!;
}
