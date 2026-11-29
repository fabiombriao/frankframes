// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planVideoFrames } from "../src/video-timing.ts";

test("fontes sobrepostas preservam suas próprias grades e offsets", () => {
  const fps = { num: 4, den: 1 };
  const a = planVideoFrames({ start: 0, offset: 1, duration: 3, playbackRate: 1 }, fps, 3, 7, 0);
  const b = planVideoFrames({ start: 1, offset: .5, duration: 2, playbackRate: .5 }, fps, 4, 7, 0);
  assert.deepEqual(a, { seekFrame: 4, sourceEnd: 11, requested: [
    { raw: 3, output: 0 }, { raw: 4, output: 1 }, { raw: 5, output: 2 }, { raw: 6, output: 3 },
  ] });
  assert.deepEqual(b, { seekFrame: 2, sourceEnd: 4, requested: [
    { raw: 0, output: 0 }, { raw: 1, output: 2 },
  ] });
  assert.deepEqual(planVideoFrames({ start: 0, offset: 1, duration: 3, playbackRate: 1 }, fps, 0, 4, 3), a);
});

test("sincronismo rejeita intervalo vazio e velocidades inválidas", () => {
  const timing = { start: 0, offset: 0, duration: 1, playbackRate: 1 };
  const fps = { num: 30, den: 1 };
  assert.throws(() => planVideoFrames(timing, fps, 1, 1, 0), /parâmetros inválidos/);
  assert.throws(() => planVideoFrames({ ...timing, playbackRate: 0 }, fps, 0, 1, 0), /parâmetros inválidos/);
});
