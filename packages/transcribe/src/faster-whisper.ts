// FrankFrames — proprietário. Ver LICENSE na raiz.
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { delimiter, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TranscribeError } from "./types.ts";
import type { Segment, Transcriber, Word } from "./types.ts";

/** Distribui palavras pontuais em até 20 ms cada, sem alterar o intervalo total de fala. */
function repairZeroWords(words: Word[], bounds: Array<{ start: number; end: number }>): void {
  const minimum = 0.001;
  for (let i = 0; i < words.length;) {
    if (i && words[i]!.start < words[i - 1]!.start) throw new Error("palavras fora de ordem");
    if (words[i]!.end > words[i]!.start) { i++; continue; }
    const at = words[i]!.start;
    let end = i + 1;
    while (end < words.length && words[end]!.start === at && words[end]!.end === at) end++;
    const count = end - i;
    const before = words[i - 1], after = words[end];
    const lower = Math.max(...bounds.slice(i, end).map(bound => bound.start), before ? before.start + minimum : 0);
    const availableBefore = Math.max(0, at - lower);
    const upper = Math.min(...bounds.slice(i, end).map(bound => bound.end), after?.end ?? at, words[end + 1]?.start ?? Infinity);
    const availableAfter = after && after.start === at ? Math.max(0, upper - at - minimum) : 0;
    let from: number, to: number;
    if (availableBefore >= count * minimum) {
      from = at - Math.min(count * 0.02, availableBefore);
      to = at;
      if (before && before.end > from) before.end = from;
    } else if (availableAfter >= count * minimum) {
      from = at;
      to = at + Math.min(count * 0.02, availableAfter);
      if (after) after.start = to;
    } else throw new Error("palavra sem espaço temporal");
    for (let j = 0; j < count; j++) {
      words[i + j]!.start = from + (to - from) * j / count;
      words[i + j]!.end = from + (to - from) * (j + 1) / count;
    }
    i = end;
  }
}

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
      const segments: Segment[] = [], words: Word[] = [], bounds: Array<{ start: number; end: number }> = [];
      for (const row of rows) {
        const validTime = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;
        if (!row || !validTime(row.start) || !validTime(row.end) || row.end < row.start || typeof row.text !== "string" || !Array.isArray(row.words)) throw new Error("segmento inválido");
        segments.push({ start: row.start, end: row.end, text: row.text });
        for (const w of row.words) {
          if (!w || !validTime(w.start) || !validTime(w.end) || w.end < w.start || typeof w.word !== "string" || !w.word.trim()) throw new Error("palavra inválida");
          words.push({ start: w.start, end: w.end, word: w.word.trim() });
          bounds.push({ start: row.start, end: row.end });
        }
      }
      repairZeroWords(words, bounds);
      return { provider: "faster-whisper", text: segments.map(s => s.text).join(" ").trim(), segments, words };
    } catch (error) { throw new TranscribeError("E_WHISPER_OUTPUT", "Faster Whisper gerou saída inválida ou tempos de palavra inválidos.", { cause: error }); }
  } };
}
