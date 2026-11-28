// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { freemem } from "node:os";
import { resolve, join } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { renderComposition } from "@frankframes/producer";
import type { RenderOptions, RenderResult, RenderStage } from "@frankframes/producer";
import { median } from "./bench/common.ts";

export interface BenchmarkOptions { entry: string; out: string; comparison: string; cache: string }
export interface Dependencies {
  render: (options: RenderOptions) => Promise<RenderResult>;
  gpu: () => Promise<string>;
  now: () => number;
  free: () => number;
}
export async function benchmark(options: BenchmarkOptions, deps: Dependencies): Promise<void> {
  if (!options.cache.trim()) throw new Error("Informe a condição de cache");
  const entry = resolve(options.entry), comparison = resolve(options.comparison), out = resolve(options.out);
  if (!(await stat(entry)).isFile() || !(await stat(comparison)).isFile()) throw new Error("Entrada e comparação devem ser arquivos");
  // mkdir exclusivo protege também artefatos de execuções incompletas.
  await mkdir(out);
  const gpu = await deps.gpu();
  const records: Array<{ totalSeconds: number }> = [];
  for (let run = 1; run <= 3; run++) {
    const freeBytes = deps.free();
    if (freeBytes < 1.5 * 1024 ** 3) throw new Error("Menos de 1,5 GiB de RAM livre; rodada não iniciada");
    const started = deps.now();
    const events: Array<{ stage: RenderStage; percent: number; message?: string; seconds: number }> = [];
    const output = join(out, `run-${run}.mp4`);
    const result = await deps.render({ entry, outPath: output, vram: true, strictVram: true, gpu: "hardware", workers: 1, codec: "av1", preset: "standard", onProgress(stage, percent, message) {
      events.push({ stage, percent, message, seconds: (deps.now() - started) / 1000 });
    } });
    const totalSeconds = (deps.now() - started) / 1000;
    const first = events.filter((event, index) => events.findIndex((other) => other.stage === event.stage) === index);
    const stageSeconds = Object.fromEntries(first.map((event, index) => [event.stage, (first[index + 1]?.seconds ?? totalSeconds) - event.seconds]));
    const summary = events.map((event) => event.message ?? "").find((message) => /CEF em VRAM:/.test(message));
    const match = summary?.match(/CEF em VRAM: (\d+) frames, (\d+) texturas, (\d+) software, ([\d.]+) s/);
    if (result.videoRoute !== "cef-vulkan" || !match || Number(match[1]) !== result.frames || Number(match[3]) !== 0) throw new Error("Rota ou resumo CEF inválido; verifique a execução");
    const record = { run, entry, comparison, cache: options.cache, gpu, freeBytes, output, totalSeconds, stageSeconds, frames: result.frames, videoRoute: result.videoRoute, cef: { frames: Number(match[1]), textures: Number(match[2]), softwareCallbacks: Number(match[3]), seconds: Number(match[4]) }, warnings: result.warnings, events };
    await writeFile(join(out, `run-${run}.json`), JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
    records.push(record);
  }
  await writeFile(join(out, "summary.json"), JSON.stringify({ entry, comparison, cache: options.cache, gpu, runs: records, medianSeconds: median(records.map((r) => r.totalSeconds)) }, null, 2) + "\n", { flag: "wx" });
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { entry: { type: "string" }, out: { type: "string" }, comparison: { type: "string" }, cache: { type: "string" } }, strict: true });
  if (!values.entry || !values.out || !values.comparison || !values.cache) throw new Error("Uso: --entry HTML --out DIRETÓRIO_NOVO --comparison MP4 --cache DESCRIÇÃO");
  await benchmark({ entry: values.entry, out: values.out, comparison: values.comparison, cache: values.cache }, {
    render: renderComposition, now: () => performance.now(), free: freemem,
    gpu: async () => (await promisify(execFile)("nvidia-smi", ["--query-gpu=index,name,driver_version,memory.total", "--format=csv,noheader,nounits"])).stdout.trim(),
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
