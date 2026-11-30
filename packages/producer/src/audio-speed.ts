// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { sourceTimeAt, speedAt } from "@frankframes/contract";
import type { SpeedPoint } from "@frankframes/contract";

const run = promisify(execFile);

/** `atempo` aceita 0.5–2 por instância: encadeia para cobrir a faixa do contrato. */
export function atempoChain(rate: number): string[] {
  const chain: string[] = [];
  let remaining = rate;
  while (remaining > 2) {
    chain.push("atempo=2");
    remaining /= 2;
  }
  while (remaining < 0.5) {
    chain.push("atempo=0.5");
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1) > 1e-9) chain.push(`atempo=${Number(remaining.toFixed(6))}`);
  return chain;
}

interface RampSpec {
  input: string;
  points: readonly SpeedPoint[];
  start: number;
  end: number;
  /** Borda física inferior dos pontos originais, em segundos. */
  origin: number;
  reverse: boolean;
  preservePitch: boolean;
}

interface Window {
  start: number;
  end: number;
  leftOverlap: number;
  rightOverlap: number;
  source: number;
  rate: number;
}

/** Divide só a parte variável. O erro de tempo da aproximação é limitado por janela. */
function rampWindows(spec: RampSpec, sampleRate: number): Window[] {
  const rateAt = (time: number): number => speedAt(time, spec.points);
  const knots = [spec.start, ...spec.points.filter(point => point.time > spec.start && point.time < spec.end).map(point => point.time), spec.end];
  const edges = [Math.round(spec.start * sampleRate)];
  for (let i = 1; i < knots.length; i++) {
    const start = knots[i - 1]!, end = knots[i]!;
    const endRate = rateAt(end), beginRate = rateAt(start);
    const slope = Math.abs(endRate - beginRate) / (end - start);
    const maxSourceWindow = 8 / Math.max(beginRate, endRate);
    for (let at = start; at < end;) {
      const rate = rateAt(at);
      const timeLimit = Math.sqrt(8 * 0.006 * Math.min(beginRate, endRate) / slope);
      const pitchLimit = spec.preservePitch ? Infinity : 0.04 * rate / slope;
      at += Math.max(0.012, Math.min(maxSourceWindow, timeLimit, pitchLimit));
      const sample = Math.round(at * sampleRate);
      if (sample >= Math.round(end * sampleRate)) break;
      if (sample > edges.at(-1)!) edges.push(sample);
    }
    const sample = Math.round(end * sampleRate);
    if (sample > edges.at(-1)!) edges.push(sample);
  }
  const sourceAt = (sample: number) => sourceTimeAt(sample / sampleRate, 1, spec.points) * sampleRate;
  const overlapAt = (i: number) => i === 0 || i === edges.length - 1 ? 0 : Math.floor(Math.min(
    0.006 * sampleRate, (edges[i]! - edges[i - 1]!) / 4, (edges[i + 1]! - edges[i]!) / 4,
  ));
  return edges.slice(0, -1).map((start, i) => {
    const end = edges[i + 1]!;
    const source = sourceAt(start);
    return { start, end, source, rate: (sourceAt(end) - source) / (end - start), leftOverlap: overlapAt(i), rightOverlap: overlapAt(i + 1) };
  });
}

/** O áudio preparado retém a janela original para cortes e fades ficarem invariantes. */
export async function renderSpeedAudio(
  spec: RampSpec, ffmpeg: string, filterOption: string, workspace: string, name: string, sampleRate: number, signal?: AbortSignal,
): Promise<string> {
  if (![spec.start, spec.end, spec.origin].every(time => Number.isSafeInteger(Math.round(time * sampleRate)))) {
    throw new RangeError("A janela de áudio da curva excede a precisão de amostras.");
  }
  const windows = rampWindows(spec, sampleRate);
  if (windows.length === 0) throw new RangeError("A janela de áudio da curva dura menos de uma amostra.");
  const totalSource = sourceTimeAt(spec.points.at(-1)!.time, 1, spec.points) * sampleRate;
  const runOptions = { signal, maxBuffer: 4 << 20, cwd: workspace };
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  const pcm = ["-c:a", "pcm_f32le", "-rf64", "auto"];
  const parts: string[] = [];
  const maxWindows = 24;
  // Vizinhos de lotes partilham uma janela e trocam no meio dela, longe de um crossfade.
  for (let begin = 0; begin < windows.length;) {
    signal?.throwIfAborted();
    let end = Math.min(windows.length, begin + 2);
    while (end < windows.length && end - begin < maxWindows &&
        windows[end]!.source + (windows[end]!.end - windows[end]!.start) * windows[end]!.rate - windows[begin]!.source <= 16 * sampleRate) end++;
    const batch = windows.slice(begin, end);
    const guard = 0.095 * sampleRate;
    const sourceWindows = batch.map(window => {
      const outputLength = window.end - window.start + window.leftOverlap + window.rightOverlap;
      const sourceStart = Math.floor(window.source - (window.leftOverlap + guard) * window.rate);
      const sourceEnd = Math.ceil(window.source + (window.end - window.start + window.rightOverlap + guard) * window.rate);
      const trim = Math.round((window.source - sourceStart) / window.rate) - window.leftOverlap;
      return { ...window, sourceStart, sourceEnd, trim, outputLength };
    });
    const sourceLow = Math.min(...sourceWindows.map(window => window.sourceStart));
    const sourceHigh = Math.max(...sourceWindows.map(window => window.sourceEnd));
    const length = sourceHigh - sourceLow;
    const physicalStart = Math.round(spec.origin * sampleRate + (spec.reverse ? totalSource - sourceHigh : sourceLow));
    const seek = Math.max(0, physicalStart);
    // Seeking ligeiramente antes mantém atrim preciso mesmo com timestamps fracionários.
    const seekSeconds = Math.max(0, Math.floor((seek / sampleRate - 0.05) * 1000) / 1000);
    const inputTrim = seek - Math.round(seekSeconds * sampleRate);
    const before = Math.min(length, seek - physicalStart);
    const base = [`aresample=${sampleRate}:async=1:min_hard_comp=0.001`, "aformat=channel_layouts=stereo",
      `atrim=start_sample=${inputTrim}:end_sample=${inputTrim + Math.max(0, length - before)}`, "asetpts=N/SR/TB"];
    if (before) base.push(`adelay=${before}S:all=1`);
    base.push(`apad=whole_len=${length}`, `atrim=end_sample=${length}`);
    if (spec.reverse) base.push("areverse");
    base.push("asetpts=N/SR/TB");
    const split = batch.length > 1 ? `,asplit=${batch.length}` : "";
    const graph = ["[0:a]" + base.join(",") + split + batch.map((_, i) => `[in${i}]`).join("")];
    for (const [i, window] of sourceWindows.entries()) {
      const speed = spec.preservePitch ? atempoChain(window.rate) : [`asetrate=${Math.round(sampleRate * window.rate)}`, `aresample=${sampleRate}`];
      const stop = window.trim + window.outputLength;
      graph.push(`[in${i}]` + [
        `atrim=start_sample=${window.sourceStart - sourceLow}:end_sample=${window.sourceEnd - sourceLow}`, "asetpts=N/SR/TB", ...speed,
        `apad=whole_len=${stop}`, `atrim=start_sample=${window.trim}:end_sample=${stop}`, "asetpts=N/SR/TB",
      ].join(",") + `[s${i}]`);
    }
    let composed = "s0";
    for (let i = 1; i < batch.length; i++) {
      const overlap = batch[i]!.leftOverlap * 2;
      graph.push(`[${composed}][s${i}]${overlap ? `acrossfade=ns=${overlap}` : "concat=n=2:v=0:a=1"}[join${i}]`);
      composed = `join${i}`;
    }
    const first = batch[0]!, last = batch.at(-1)!;
    const trimStart = begin === 0 ? 0 : first.leftOverlap + Math.floor((first.end - first.start) / 2);
    const trimEnd = end === windows.length ? last.end : last.start + Math.floor((last.end - last.start) / 2);
    graph.push(`[${composed}]atrim=start_sample=${trimStart}:end_sample=${trimEnd - first.start + first.leftOverlap},asetpts=N/SR/TB[out]`);
    const part = `${name}-${parts.length}.wav`, filter = `${name}.filter`;
    await writeFile(join(workspace, filter), graph.join(";"), "utf8");
    await run(ffmpeg, [...args, "-ss", String(seekSeconds), "-vn", "-sn", "-dn", "-i", spec.input,
      filterOption, filter, "-map", "[out]", ...pcm, part], runOptions);
    parts.push(part);
    if (end === windows.length) break;
    begin = end - 1;
  }
  if (parts.length === 1) return join(workspace, parts[0]!);
  const list = `${name}.txt`, combined = `${name}.wav`;
  await writeFile(join(workspace, list), parts.map(part => `file '${part}'`).join("\n"), "utf8");
  await run(ffmpeg, [...args, "-f", "concat", "-i", list, "-c:a", "copy", "-rf64", "auto", combined], runOptions);
  return join(workspace, combined);
}
