// FrankFrames — proprietário. Ver LICENSE na raiz.
import { sourceTimeAt, timeOfFrame } from "@frankframes/contract";
import type { Fps, SpeedPoint } from "@frankframes/contract";

/** Planeja a grade de uma fonte independentemente das demais fontes da cena. */
export function planVideoFrames(
  timing: { start: number; offset: number; duration: number; playbackRate: number; speedPoints?: readonly SpeedPoint[]; freezeFrame?: true; reversePlayback?: true },
  fps: Fps, first: number, end: number, startFrame: number,
  videoClock?: { fps: Fps; sourceStartSeconds: number },
  sampleFps?: Fps,
): {
  seekFrame: number;
  sourceEnd: number;
  requested: Array<{ raw: number; output: number }>;
  /** Faixa física ascendente, com limite superior exclusivo. `requested` continua na ordem da timeline. */
  reverseWindow?: { first: number; last: number; low: number; high: number };
} {
  const sourceFps = sampleFps ?? videoClock?.fps ?? fps;
  const sourceStartSeconds = videoClock?.sourceStartSeconds ?? 0;
  if (!Number.isInteger(first) || !Number.isInteger(end) || !Number.isInteger(startFrame) || first < 0 || end <= first || startFrame < 0 ||
      ![timing.start, timing.offset, timing.duration, timing.playbackRate, fps.num, fps.den, sourceFps.num, sourceFps.den, sourceStartSeconds].every(Number.isFinite) ||
      sourceStartSeconds < 0 || timing.offset < 0 || timing.duration <= 0 || timing.playbackRate <= 0 || fps.num <= 0 || fps.den <= 0 ||
      sourceFps.num <= 0 || sourceFps.den <= 0) {
    throw new Error("parâmetros inválidos para sincronismo de vídeo");
  }
  const frameSeconds = sourceFps.den / sourceFps.num;
  const framesPerSecond = sourceFps.num / sourceFps.den;
  const seekFrame = Math.round(timing.offset / frameSeconds);
  if (timing.freezeFrame) return { seekFrame, sourceEnd: seekFrame + 1, requested: [{ raw: 0, output: 0 }] };
  const sourceDuration = sourceTimeAt(timing.duration, timing.playbackRate, timing.speedPoints);
  const maxFrame = Math.max(0, Math.ceil(sourceDuration / frameSeconds - 1e-9) - 1);
  const phaseTolerance = sampleFps === undefined ? 0 : 1e-9;
  const requested: Array<{ raw: number; output: number }> = [];
  for (let frame = first; frame < end; frame += 1) {
    const seconds = sourceStartSeconds + timeOfFrame(frame + startFrame, fps);
    const sourceTime = sourceTimeAt(seconds - timing.start, timing.playbackRate, timing.speedPoints);
    const raw = Math.max(0, Math.min(maxFrame, Math.floor(sourceTime * framesPerSecond + phaseTolerance)));
    if (raw !== requested.at(-1)?.raw) requested.push({ raw, output: frame - first });
  }
  const lastRaw = requested.at(-1)!.raw;
  if (!timing.reversePlayback) return { seekFrame, sourceEnd: seekFrame + lastRaw + 1, requested };
  const last = seekFrame + maxFrame;
  const low = last - lastRaw;
  const high = last - requested[0]!.raw + 1;
  return { seekFrame, sourceEnd: high, requested, reverseWindow: { first: seekFrame, last, low, high } };
}

/** Teto conservador de trabalho por janela de reversão, em quadros retidos na VRAM. */
export function reverseWindowFrames(width: number, height: number): number {
  const fractionOfVram = 128 * 1024 * 1024;
  // Estima uma textura de alta precisão por quadro. O teto em quadros evita buffers
  // muito grandes em fontes pequenas e não conta superfícies internas do driver.
  return Math.max(1, Math.min(48, Math.floor(fractionOfVram / (width * height * 8))));
}
