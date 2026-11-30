// FrankFrames — proprietário. Ver LICENSE na raiz.
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { waveformFor } from "../packages/cli/src/studio-waveform.ts";
import { resolveFfmpeg } from "../packages/producer/src/ffmpeg.ts";

const input = process.argv[2];
if (!input) throw new Error("Uso: node scripts/bench-waveform.ts <arquivo-de-mídia>");
const source = resolve(input);
const size = (await stat(source)).size;
const { ffmpeg } = await resolveFfmpeg();
const cacheDir = await mkdtemp(join(tmpdir(), "ff-waveform-benchmark-"));
try {
  for (const condition of ["frio", "cache"]) {
    const started = performance.now();
    const waveform = await waveformFor(ffmpeg, source, { cacheDir });
    console.log(JSON.stringify({ condition, elapsedMs: Math.round(performance.now() - started), sourceBytes: size,
      audioSeconds: waveform.duration, peaks: waveform.peaks.length, peaksPerSecond: waveform.peaksPerSecond,
      pcmBytesPerSecond: 16000, note: "PCM estimado; CPU e memória do FFmpeg não medidas" }));
  }
} finally { await rm(cacheDir, { recursive: true, force: true }); }
