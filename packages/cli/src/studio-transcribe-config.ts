// FrankFrames — proprietário. Ver LICENSE na raiz.
import { readFile } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { parseEnv } from "node:util";
import { discoverFasterWhisper } from "./studio-faster-discovery.ts";

/** Lê apenas configuração de transcrição; nunca altera o ambiente do processo. */
export async function studioTranscribeConfig(
  provider: "local" | "faster-whisper" | "groq" | "openai-compatible",
  env: NodeJS.ProcessEnv = process.env,
  file = resolve(process.cwd(), ".env"),
): Promise<{ apiKey?: string; baseUrl?: string; translationModel?: string; fasterWhisper?: { python: string; modelPath: string; cudaPaths: string[] } }> {
  if (provider === "local") return {};
  if (provider === "faster-whisper") {
    let local: Record<string, string | undefined> = {};
    try { local = parseEnv(await readFile(file, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const value = (key: string) => env[key] || local[key] || "";
    const python = value("FRANKFRAMES_FASTER_WHISPER_PYTHON"), cuda = value("FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS");
    const detected = !python || !cuda ? await discoverFasterWhisper() : { python: "", cudaPaths: [] };
    return { fasterWhisper: { python: python || detected.python, modelPath: value("FRANKFRAMES_FASTER_WHISPER_MODEL"), cudaPaths: cuda ? cuda.split(delimiter).filter(Boolean) : detected.cudaPaths } };
  }
  const key = provider === "groq" ? "GROQ_API_KEY" : "OPENAI_API_KEY";
  const modelKey = provider === "groq" ? "FRANKFRAMES_GROQ_TRANSLATION_MODEL" : "FRANKFRAMES_OPENAI_TRANSLATION_MODEL";
  let local: Record<string, string | undefined> = {};
  if (!env[key] || !env[modelKey] || (provider === "openai-compatible" && !env.OPENAI_BASE_URL)) {
    try { local = parseEnv(await readFile(file, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  const apiKey = env[key] || local[key];
  const baseUrl = provider === "openai-compatible" ? env.OPENAI_BASE_URL || local.OPENAI_BASE_URL : undefined;
  const translationModel = (env[modelKey] || local[modelKey] || "").trim();
  return { ...(apiKey ? { apiKey } : {}), ...(baseUrl ? { baseUrl } : {}), ...(translationModel ? { translationModel } : {}) };
}
