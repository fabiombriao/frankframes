// FrankFrames — proprietário. Ver LICENSE na raiz.
import { stat } from "node:fs/promises";
import { assetPath } from "@frankframes/engine";

/** Descoberta explícita não cai silenciosamente em outro helper. */
export async function resolveCudaEqHelper(explicit?: string): Promise<string> {
  const configured = explicit ?? process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  if (configured !== undefined) {
    if (!configured.trim()) throw new Error("E_AUDIO_EQ_UNAVAILABLE: caminho do helper CUDA vazio.");
    return configured;
  }
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("E_AUDIO_EQ_UNAVAILABLE: helper CUDA automático disponível apenas para Windows x64; configure FRANKFRAMES_AUDIO_EQ_CUDA.");
  }
  const file = assetPath("audio", "cuda", "win64", "cuda-audio-eq.exe");
  try {
    if (!(await stat(file)).isFile()) throw new Error("não é um arquivo regular");
  } catch (error) {
    throw new Error(`E_AUDIO_EQ_UNAVAILABLE: helper CUDA não instalado em ${file}; configure FRANKFRAMES_AUDIO_EQ_CUDA.`, { cause: error });
  }
  return file;
}
