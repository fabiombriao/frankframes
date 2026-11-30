import assert from "node:assert/strict";
import { test } from "node:test";
import { planTranscriptCuts, transcriptReviewWords } from "../src/cuts.ts";

const fps = { num: 30, den: 1 };

test("EDT-131 mapeia a fala com offset e velocidade e sugere apenas interjeições", () => {
  const clip = { start: 2, offset: 4, playbackRate: 2, duration: 4 };
  const words = transcriptReviewWords([
    { word: "olá", start: 4.2, end: 4.8 },
    { word: "Hã,", start: 5.1, end: 5.9 },
    { word: "tipo", start: 6.3, end: 6.7 },
    { word: "vamos", start: 6.75, end: 7.35 },
  ], clip);
  assert.deepEqual(words.map(word => word.suggested), [false, true, false, false]);
  assert.deepEqual(planTranscriptCuts(words, [1], clip, fps), [{ startFrame: 76, endFrame: 89 }]);
  assert.deepEqual(planTranscriptCuts(words, [], clip, fps), []);
  assert.deepEqual(planTranscriptCuts(words, [1, 2], clip, { num: 30_000, den: 1_001 }), [
    { startFrame: 76, endFrame: 89 }, { startFrame: 94, endFrame: 101 },
  ]);
  assert.throws(() => planTranscriptCuts(words, [1, 1], clip, fps), { code: "E_TRANSCRIPT_CUT" });
  assert.throws(() => planTranscriptCuts(words, [4], clip, fps), { code: "E_TRANSCRIPT_CUT" });
});

test("EDT-131 protege a fala vizinha e exige que sobre pelo menos um quadro", () => {
  const clip = { start: 0, offset: 0, playbackRate: 1, duration: 1.005 };
  const words = transcriptReviewWords([
    { word: "ok", start: 0, end: 0.25 },
    { word: "ah", start: 0.24, end: 0.65 },
    { word: "vamos", start: 0.65, end: 1.005 },
  ], clip);
  assert.throws(() => planTranscriptCuts(words, [1], clip, fps), /se sobrepõe/);
  assert.throws(() => planTranscriptCuts(words, [0, 1, 2], clip, fps), /pelo menos um quadro/);
  const near = transcriptReviewWords([
    { word: "ok", start: 0, end: 0.234 },
    { word: "ah", start: 0.234, end: 0.241 },
    { word: "vamos", start: 0.241, end: 0.6 },
  ], clip);
  assert.throws(() => planTranscriptCuts(near, [1], clip, fps), /próximo demais/);
});
