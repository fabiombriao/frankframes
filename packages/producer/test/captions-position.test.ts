import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCaptionComposition, changeCaptionPosition, changeCaptionFontSize, changeCaptionPreset, readCaptionFile } from "../src/captions.ts";

test("legendas preservam FPS racional e recusam fração inválida", () => {
  const segments = [{ start: 0, end: 2, text: "olá" }];
  assert.match(buildCaptionComposition(segments, { fps: { num: 30000, den: 1001 } }), /data-fps="30000\/1001"/);
  assert.throws(() => buildCaptionComposition(segments, { fps: { num: 30, den: 0 } }), /FPS racional inválido/);
  assert.throws(() => buildCaptionComposition(segments, { fps: { num: NaN, den: 1 } }), /FPS racional inválido/);
});

test("posição preserva modelos e cues em retrato e paisagem e recusa alterações inseguras", () => {
  for (const [width, height] of [[1080, 1920], [1920, 1080]] as const) {
    const original = buildCaptionComposition([{ start: 0, end: 2, text: "olá" }], { width, height, style: "glow" });
    const changed = changeCaptionPosition(original, 100);
    assert.equal(readCaptionFile(changed).options.bottom, 100);
    assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
    assert.match(changed, /bottom: 100px;/);
    assert.equal(readCaptionFile(changeCaptionPreset(changed, "box")).options.bottom, 100);
    for (const value of [-1, height, 1.5, NaN]) assert.throws(() => changeCaptionPosition(original, value));
    assert.throws(() => changeCaptionPosition(original.replace("bottom:", "bottom: 1px; /*"), 100));
  }
});


test("fonte da faixa recalcula cues e recusa personalizações", () => {
  const original = buildCaptionComposition([{ start: 0, end: 2, text: "uma legenda longa com várias palavras para reduzir o tamanho" }], { fontSize: 60, maxCharsPerLine: 12, maxLines: 1 });
  const changed = changeCaptionFontSize(original, 80);
  assert.equal(readCaptionFile(changed).options.fontSize, 80);
  assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
  assert.equal(changeCaptionFontSize(changed, 60), original);
  for (const value of [0, 1.5, NaN, 99999]) assert.throws(() => changeCaptionFontSize(original, value));
  assert.throws(() => changeCaptionFontSize(original.replace(/style="font-size:\d+px"/, 'style="font-size:3px"'), 80));
  assert.throws(() => changeCaptionFontSize(original.replace('bottom:', 'bottom: 1px; /*'), 80));
});
