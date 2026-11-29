// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Diagnóstico isolado: descarrega apenas o quadro escolhido, sem codificar vídeo. */
export function cudaProbeArgs(path: string, frame: number): string[] {
  if (!path.trim() || !Number.isSafeInteger(frame) || frame < 0 || frame >= Number.MAX_SAFE_INTEGER)
    throw new Error("E_VIDEO_CUDA: fonte ou quadro inválido");
  return ["-hide_banner", "-loglevel", "debug", "-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-i", path,
    "-vf", `trim=start_frame=${frame}:end_frame=${frame + 1},hwdownload,format=nv12,showinfo`,
    "-frames:v", "1", "-an", "-f", "null", "-"];
}

export function parseCudaProbe(log: string): string {
  // A negociação do decoder e hwdownload ambos precisam comprovar a superfície CUDA.
  if (!/Format cuda chosen by get_format\(\)/i.test(log)) throw new Error("E_VIDEO_CUDA: decodificação CUDA não comprovada");
  const checksums = [...log.matchAll(/\bn:\s*0\s+pts:.*?\bchecksum:([0-9A-F]{8})/gi)];
  if (checksums.length !== 1) throw new Error("E_VIDEO_CUDA: quadro selecionado ausente ou ambíguo");
  return checksums[0]![1]!;
}

export async function probeCudaFrame(ffmpeg: string, path: string, frame: number) {
  const start = performance.now();
  const { stderr } = await run(ffmpeg, cudaProbeArgs(path, frame), { maxBuffer: 8 * 1024 * 1024 });
  return { path, frame, checksum: parseCudaProbe(stderr), elapsedMs: performance.now() - start };
}

