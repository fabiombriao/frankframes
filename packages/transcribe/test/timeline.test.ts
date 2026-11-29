import { test } from "node:test";
import assert from "node:assert/strict";
import { wordsToTimeline } from "../src/index.ts";

const clip = { start: 10, offset: 5, playbackRate: 2, duration: 2 };
test("converte deslocamento e velocidade, recortando as bordas", () => {
  const words = [
    { word: "fora", start: 3, end: 5 },
    { word: "início", start: 4, end: 6 },
    { word: "meio", start: 6, end: 7 },
    { word: "fim", start: 8, end: 10 },
    { word: "fora", start: 9, end: 10 },
  ];
  const original = structuredClone(words);
  assert.deepEqual(wordsToTimeline(words, clip), [
    { word: "início", start: 10, end: 10.5 },
    { word: "meio", start: 10.5, end: 11 },
    { word: "fim", start: 11.5, end: 12 },
  ]);
  assert.deepEqual(words, original);
});
test("mantém precisão e aceita velocidade reduzida", () => {
  const [word] = wordsToTimeline([{ word: "a", start: 1.1, end: 1.3 }], { start: 0.2, offset: 1, playbackRate: 0.5, duration: 1 });
  assert.ok(Math.abs(word!.start - 0.4) < 1e-12);
  assert.ok(Math.abs(word!.end - 0.8) < 1e-12);
});
test("rejeita parâmetros inválidos e resultados não finitos", () => {
  for (const change of [{ start: NaN }, { start: -1 }, { offset: Infinity }, { offset: -1 }, { playbackRate: 0 }, { playbackRate: -1 }, { duration: 0 }, { duration: Infinity }, { start: Number.MAX_VALUE, duration: Number.MAX_VALUE }]) {
    assert.throws(() => wordsToTimeline([], { ...clip, ...change }), { code: "E_WORD_TIMELINE" });
  }
});
test("rejeita palavras inválidas ou fora de ordem, inclusive fora da janela", () => {
  for (const words of [
    [{ word: "x", start: NaN, end: 1 }], [{ word: "x", start: -1, end: 1 }],
    [{ word: "x", start: 1, end: Infinity }], [{ word: "x", start: 2, end: 2 }],
    [{ word: "x", start: 3, end: 2 }], [{ word: "", start: 1, end: 2 }],
    [{ word: "x", start: 3, end: 4 }, { word: "y", start: 2, end: 3 }],
  ]) assert.throws(() => wordsToTimeline(words, clip), { code: "E_WORD_TIMELINE" });
});
