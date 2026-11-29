// FrankFrames — proprietário. Ver LICENSE na raiz.
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { delimiter, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TranscribeError } from "./types.ts";
import type { Segment, Transcriber, Word } from "./types.ts";

export interface FasterWhisperConfig {
  python: string;
  modelPath: string;
  cudaPaths: string[];
  /** Permite substituir o processo em testes. */
  workerPath?: string;
}

export function createFasterWhisper(config: FasterWhisperConfig): Transcriber {
  return { name: "faster-whisper", async transcribe(file, options) {
    options?.signal?.throwIfAborted();
    if (!config.python || !isAbsolute(config.modelPath) || !config.cudaPaths.length || config.cudaPaths.some(p => !isAbsolute(p))) {
      throw new TranscribeError("E_TRANSCRIBE_UNAVAILABLE", "Faster Whisper exige python, caminho absoluto do modelo local e diretórios CUDA absolutos.");
    }
    for (const path of [config.modelPath, ...config.cudaPaths]) {
      if (!await stat(path).then(s => s.isDirectory(), () => false)) throw new TranscribeError("E_TRANSCRIBE_UNAVAILABLE", `Diretório local inexistente: ${path}. Configure o modelo CTranslate2 e as DLLs CUDA instaladas.`);
    }
    options?.signal?.throwIfAborted();
    const worker = config.workerPath ?? fileURLToPath(new URL("./faster-whisper-worker.py", import.meta.url));
    const raw = await new Promise<string>((done, reject) => {
      const child = spawn(config.python, [...(config.workerPath ? [] : ["-I"]), worker, resolve(config.modelPath), resolve(file), options?.language ?? ""], {
        windowsHide: true, env: { ...process.env, PATH: [...config.cudaPaths, process.env.PATH ?? ""].join(delimiter), LD_LIBRARY_PATH: [...config.cudaPaths, process.env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter), HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", OMP_NUM_THREADS: "2", PYTHONIOENCODING: "utf-8" }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", bytes = 0, overflow = false, failure: Error | undefined;
      const abort = () => { child.kill("SIGKILL"); };
      options?.signal?.addEventListener("abort", abort, { once: true });
      if (options?.signal?.aborted) abort();
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 16 * 1024 * 1024) { overflow = true; child.kill("SIGKILL"); }
        else stdout += chunk;
      });
      child.stderr.resume();
      child.on("error", error => { failure = error; });
      child.on("close", code => {
        options?.signal?.removeEventListener("abort", abort);
        if (options?.signal?.aborted) reject(options.signal.reason);
        else if (overflow) reject(new TranscribeError("E_WHISPER_OUTPUT", "Faster Whisper excedeu o limite de saída de 16 MiB."));
        else if (failure || code !== 0) reject(new TranscribeError("E_WHISPER_FAILED", "Faster Whisper falhou. Verifique Python, faster-whisper, modelo e bibliotecas CUDA/cuDNN."));
        else done(stdout);
      });
    });
    try {
      const rows: unknown = JSON.parse(raw);
      if (!Array.isArray(rows)) throw new Error("lista ausente");
      const segments: Segment[] = [], words: Word[] = [];
      for (const row of rows) {
        const validTime = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;
        if (!row || !validTime(row.start) || !validTime(row.end) || row.end < row.start || typeof row.text !== "string" || !Array.isArray(row.words)) throw new Error("segmento inválido");
        segments.push({ start: row.start, end: row.end, text: row.text });
        for (const w of row.words) {
          if (!w || !validTime(w.start) || !validTime(w.end) || w.end <= w.start || typeof w.word !== "string" || !w.word.trim()) throw new Error("palavra inválida");
          words.push({ start: w.start, end: w.end, word: w.word.trim() });
        }
      }
      return { provider: "faster-whisper", text: segments.map(s => s.text).join(" ").trim(), segments, words };
    } catch (error) { throw new TranscribeError("E_WHISPER_OUTPUT", "Faster Whisper gerou saída inválida ou tempos de palavra inválidos.", { cause: error }); }
  } };
}
