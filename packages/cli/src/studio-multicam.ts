// FrankFrames — proprietário. Ver LICENSE na raiz.
import { audioPeaksInWindow, PEAKS_PER_SECOND } from "./studio-waveform.ts";

const SEARCH_RADIUS = 30;
const REFERENCE_SECONDS = 30;

function features(peaks: number[], stride: number): Float64Array {
  return Float64Array.from({ length: Math.floor(peaks.length / stride) }, (_, i) => {
    let sum = 0;
    for (let j = 0; j < stride; j++) sum += Math.log1p(peaks[i * stride + j]! / 8);
    return sum / stride;
  });
}

function correlation(main: Float64Array, alternate: Float64Array, lag: number, minimum: number): number {
  const start = Math.max(0, -lag);
  const end = Math.min(main.length, alternate.length - lag);
  const count = end - start;
  if (count < minimum) return -1;
  let sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
  for (let i = start; i < end; i++) {
    const x = main[i]!, y = alternate[i + lag]!;
    sx += x; sy += y; xx += x * x; yy += y * y; xy += x * y;
  }
  const vx = xx - sx * sx / count, vy = yy - sy * sy / count;
  if (Math.min(vx, vy) < 0.008 * count) return -1;
  return (xy - sx * sy / count) / Math.sqrt(vx * vy);
}

/** `shift` indica qual instante da segunda câmera corresponde ao mesmo instante da câmera principal. */
export async function syncMulticamAudio(ffmpeg: string, main: string, alternate: string, start: number, duration: number, signal: AbortSignal): Promise<{ shift: number; score: number } | null> {
  const referenceDuration = Math.min(REFERENCE_SECONDS, duration);
  const otherStart = Math.max(0, start - SEARCH_RADIUS);
  const [mainPeaks, otherPeaks] = await Promise.all([
    audioPeaksInWindow(ffmpeg, main, start, referenceDuration, signal),
    audioPeaksInWindow(ffmpeg, alternate, otherStart, start - otherStart + referenceDuration + SEARCH_RADIUS, signal),
  ]);
  signal.throwIfAborted();
  const minimum = Math.max(2 * PEAKS_PER_SECOND, Math.ceil(Math.min(mainPeaks.length, otherPeaks.length) * 0.6));
  const zero = Math.round((start - otherStart) * PEAKS_PER_SECOND);
  const lower = Math.max(minimum - mainPeaks.length, zero - SEARCH_RADIUS * PEAKS_PER_SECOND);
  const upper = Math.min(otherPeaks.length - minimum, zero + SEARCH_RADIUS * PEAKS_PER_SECOND);
  const stride = 5;
  const coarseMain = features(mainPeaks, stride), coarseOther = features(otherPeaks, stride);
  const ranked: { lag: number; score: number }[] = [];
  for (let lag = Math.ceil(lower / stride); lag <= Math.floor(upper / stride); lag++) {
    ranked.push({ lag: lag * stride, score: correlation(coarseMain, coarseOther, lag, Math.floor(minimum / stride)) });
  }
  ranked.sort((a, b) => b.score - a.score);
  const centers: number[] = [];
  for (const item of ranked) {
    if (item.score < 0.25 || centers.length >= 8) break;
    if (centers.every(lag => Math.abs(lag - item.lag) >= 25)) centers.push(item.lag);
  }
  const a = features(mainPeaks, 1), b = features(otherPeaks, 1);
  const refined = centers.map(center => {
    let best = { lag: center, score: -1 };
    for (let lag = Math.max(lower, center - stride); lag <= Math.min(upper, center + stride); lag++) {
      const score = correlation(a, b, lag, minimum);
      if (score > best.score) best = { lag, score };
    }
    return best;
  }).sort((x, y) => y.score - x.score);
  const best = refined[0];
  if (!best || best.score < 0.62 || refined.slice(1).some(item => best.score - item.score < 0.07)) return null;
  return { shift: (best.lag - zero) / PEAKS_PER_SECOND, score: best.score };
}
