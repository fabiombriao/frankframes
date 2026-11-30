// FrankFrames — proprietário. Ver LICENSE na raiz.
import { wordsToTimeline, type TimelineClip } from "./timeline.ts";
import { TranscribeError, type Word } from "./types.ts";

interface Fps { num: number; den: number }
export interface ReviewWord extends Word { index: number; suggested: boolean }
export interface TranscriptCut { startFrame: number; endFrame: number }
const interjections = new Set(["ah", "ahn", "ã", "hã", "hum", "hmm", "hm", "uh", "uhh", "erm"]);
const epsilon = 1e-8;

function cutError(message: string): never {
  throw new TranscribeError("E_TRANSCRIPT_CUT", message);
}

/** Sugestões conservadoras e tempos absolutos do clipe. A seleção inicial fica a cargo do editor. */
export function transcriptReviewWords(words: readonly Word[], clip: TimelineClip): ReviewWord[] {
  return wordsToTimeline(words, clip).map((word, index) => {
    const token = word.word.normalize("NFC").toLowerCase().replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
    return { ...word, index, suggested: word.end - word.start <= 1.2 && interjections.has(token) };
  });
}

/** Propõe cortes de quadro sem consumir nenhuma palavra que tenha ficado fora da seleção. */
export function planTranscriptCuts(words: readonly ReviewWord[], selected: readonly number[], clip: TimelineClip, fps: Fps): TranscriptCut[] {
  if (!Number.isSafeInteger(fps.num) || !Number.isSafeInteger(fps.den) || fps.num <= 0 || fps.den <= 0) {
    return cutError("A composição precisa ter uma taxa de quadros válida.");
  }
  const ids = new Set(selected);
  if (ids.size !== selected.length || selected.some(index => !Number.isSafeInteger(index) || index < 0 || index >= words.length)) {
    return cutError("A seleção mudou. Reabra a revisão da transcrição.");
  }
  if (!ids.size) return [];
  const stop = clip.start + clip.duration;
  const limitFrame = (time: number) => time * fps.num / fps.den;
  const frames: TranscriptCut[] = [];
  const gaps: Array<{ start: number; end: number }> = [];
  let cursor = clip.start;
  for (const word of words) {
    if (ids.has(word.index)) continue;
    if (word.start > cursor + epsilon) gaps.push({ start: cursor, end: word.start });
    cursor = Math.max(cursor, word.end);
  }
  if (cursor < stop - epsilon) gaps.push({ start: cursor, end: stop });
  let gapIndex = 0;
  for (const word of words) {
    if (!ids.has(word.index)) continue;
    while (gaps[gapIndex] && gaps[gapIndex]!.end <= word.start + epsilon) gapIndex++;
    const gap = gaps[gapIndex];
    if (!gap || word.start < gap.start - epsilon || word.end > gap.end + epsilon) {
      return cutError(`O tempo de “${word.word.trim()}” se sobrepõe ao de uma palavra preservada.`);
    }
    const startFrame = Math.max(Math.ceil(limitFrame(gap.start) - epsilon), Math.floor(limitFrame(word.start) + epsilon));
    const endFrame = Math.min(Math.floor(limitFrame(gap.end) + epsilon), Math.ceil(limitFrame(word.end) - epsilon));
    if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || endFrame <= startFrame) {
      return cutError(`“${word.word.trim()}” está próximo demais da fala vizinha para um corte na grade de quadros.`);
    }
    const previous = frames.at(-1);
    if (previous && startFrame <= previous.endFrame) previous.endFrame = Math.max(previous.endFrame, endFrame);
    else frames.push({ startFrame, endFrame });
  }
  const removedFrames = frames.reduce((total, part) => total + part.endFrame - part.startFrame, 0);
  if (limitFrame(clip.duration) - removedFrames < 1 - epsilon) return cutError("Mantenha pelo menos um quadro do clipe.");
  return frames;
}
