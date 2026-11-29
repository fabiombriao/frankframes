// FrankFrames — proprietário. Ver LICENSE na raiz.
import { TranscribeError, type Word } from "./types.ts";

export interface TimelineClip {
  start: number;
  offset: number;
  playbackRate: number;
  duration: number;
}

/** Converte segundos da fonte em segundos absolutos da timeline, sem alterar a entrada. */
export function wordsToTimeline(words: readonly Word[], clip: TimelineClip): Word[] {
  const fail = (): never => { throw new TranscribeError("E_WORD_TIMELINE", "Tempos ou palavras inválidos; confira os intervalos, a ordem e os parâmetros do clip."); };
  const { start, offset, playbackRate, duration } = clip;
  if (![start, offset, playbackRate, duration].every(Number.isFinite) || start < 0 || offset < 0 || playbackRate <= 0 || duration <= 0) fail();
  const sourceEnd = offset + duration * playbackRate;
  const timelineEnd = start + duration;
  if (!Number.isFinite(sourceEnd) || !Number.isFinite(timelineEnd) || sourceEnd <= offset || timelineEnd <= start) fail();
  let previous = -Infinity;
  const result: Word[] = [];
  for (const word of words) {
    if (!word || typeof word.word !== "string" || !word.word.trim() || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end <= word.start || word.start < previous) fail();
    previous = word.start;
    if (word.end <= offset || word.start >= sourceEnd) continue;
    const begin = word.start <= offset ? start : start + (word.start - offset) / playbackRate;
    const end = word.end >= sourceEnd ? timelineEnd : start + (word.end - offset) / playbackRate;
    if (!Number.isFinite(begin) || !Number.isFinite(end) || end <= begin) fail();
    result.push({ word: word.word, start: begin, end });
  }
  return result;
}
