// FrankFrames — proprietário. Ver LICENSE na raiz.
import { timeOfFrame } from "@frankframes/contract";
import type { Fps } from "@frankframes/contract";

/** Planeja a grade de uma fonte independentemente das demais fontes da cena. */
export function planVideoFrames(
  timing: { start: number; offset: number; duration: number; playbackRate: number },
  fps: Fps, first: number, end: number, startFrame: number,
): { seekFrame: number; sourceEnd: number; requested: Array<{ raw: number; output: number }> } {
  if (!Number.isInteger(first) || !Number.isInteger(end) || !Number.isInteger(startFrame) || first < 0 || end <= first || startFrame < 0 ||
      ![timing.start, timing.offset, timing.duration, timing.playbackRate, fps.num, fps.den].every(Number.isFinite) ||
      timing.offset < 0 || timing.duration <= 0 || timing.playbackRate <= 0 || fps.num <= 0 || fps.den <= 0) {
    throw new Error("parâmetros inválidos para sincronismo de vídeo");
  }
  const frameSeconds = fps.den / fps.num;
  const seekFrame = Math.round(timing.offset / frameSeconds);
  const maxFrame = Math.max(0, Math.ceil(timing.duration * timing.playbackRate / frameSeconds - 1e-9) - 1);
  const requested: Array<{ raw: number; output: number }> = [];
  for (let frame = first; frame < end; frame += 1) {
    const seconds = timeOfFrame(frame + startFrame, fps);
    const raw = Math.max(0, Math.min(maxFrame, Math.floor((seconds - timing.start) * timing.playbackRate * (fps.num / fps.den))));
    if (raw !== requested.at(-1)?.raw) requested.push({ raw, output: frame - first });
  }
  return { seekFrame, sourceEnd: seekFrame + requested.at(-1)!.raw + 1, requested };
}
