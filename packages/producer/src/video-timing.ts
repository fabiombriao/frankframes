// FrankFrames — proprietário. Ver LICENSE na raiz.
import { sourceTimeAt, timeOfFrame } from "@frankframes/contract";
import type { Fps, SpeedCurve } from "@frankframes/contract";

/** Quadros da grade da composição cujos instantes estão na janela do clipe. */
export function visibleFrameSpan(start: number, duration: number, fps: Fps): { first: number; count: number } {
  // O relógio da composição considera 1 ns de tolerância nas bordas de visibilidade.
  const first = Math.max(0, Math.ceil((start - 1e-9) * fps.num / fps.den));
  const end = Math.ceil((start + duration - 1e-9) * fps.num / fps.den);
  return { first, count: Math.max(0, end - first) };
}

/** Fase visual independente do relógio de áudio de um vídeo aparado ou dividido. */
export function visualSpeedCurve(timing: { playbackRate: number; speedCurve?: SpeedCurve; videoPhase?: { elapsed: number; duration: number } }): SpeedCurve | undefined {
  if (timing.speedCurve) return timing.speedCurve;
  if (!timing.videoPhase) return undefined;
  return { elapsed: timing.videoPhase.elapsed, points: [{ time: 0, rate: timing.playbackRate }, { time: timing.videoPhase.duration, rate: timing.playbackRate }] };
}

/** Fase na grade original da curva, conservada quando um clip é dividido. */
export function curveFrameWindow(duration: number, offset: number, curve: SpeedCurve, reverse: boolean, fps: Fps) {
  const perSecond = fps.num / fps.den;
  const source = (time: number) => sourceTimeAt(time, 1, curve.points) * perSecond;
  const begin = source(curve.elapsed), end = source(curve.elapsed + duration), total = source(curve.points.at(-1)!.time);
  const origin = Math.round(offset * perSecond - (reverse ? total - end : begin));
  const advanceBefore = Math.floor(begin + 1e-9);
  const advanceLast = Math.max(advanceBefore, Math.ceil(end - 1e-9) - 1);
  const reversedEnd = origin + Math.ceil(total - 1e-9) - 1;
  const first = reverse ? reversedEnd - advanceLast : origin + advanceBefore;
  const last = reverse ? reversedEnd - advanceBefore : origin + advanceLast;
  return { first: Math.max(0, first), last: Math.max(0, last), advanceBefore: advanceBefore + (reverse ? 0 : Math.max(0, -first)) };
}

/** Planeja a grade de uma fonte independentemente das demais fontes da cena. */
export function planVideoFrames(
  timing: { start: number; offset: number; duration: number; playbackRate: number; speedCurve?: SpeedCurve; videoPhase?: { elapsed: number; duration: number }; freezeFrame?: true; reversePlayback?: true },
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
  const curve = visualSpeedCurve(timing);
  const window = curve && curveFrameWindow(timing.duration, timing.offset, curve, timing.reversePlayback === true, sourceFps);
  const seekFrame = window?.first ?? Math.round(timing.offset / frameSeconds);
  if (timing.freezeFrame) return { seekFrame, sourceEnd: seekFrame + 1, requested: [{ raw: 0, output: 0 }] };
  const maxFrame = window ? window.last - window.first : Math.max(0, Math.ceil(timing.duration * timing.playbackRate / frameSeconds - 1e-9) - 1);
  const phaseTolerance = sampleFps === undefined ? 0 : 1e-9;
  const requested: Array<{ raw: number; output: number }> = [];
  for (let frame = first; frame < end; frame += 1) {
    const seconds = sourceStartSeconds + timeOfFrame(frame + startFrame, fps);
    const local = seconds - timing.start;
    const sample = curve && window ?
      Math.floor(sourceTimeAt(curve.elapsed + local, 1, curve.points) * framesPerSecond + 1e-9) - window.advanceBefore :
      Math.floor(local * timing.playbackRate * framesPerSecond + phaseTolerance);
    const raw = Math.max(0, Math.min(maxFrame, sample));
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
