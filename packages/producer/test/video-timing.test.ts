// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planVideoFrames, visibleFrameSpan } from "../src/video-timing.ts";

test("janela de quadros visíveis respeita início e fim entre quadros", () => {
  const fps = {num: 30000, den: 1001};
  assert.deepEqual(visibleFrameSpan(0.011, 1, fps), {first: 1, count: 30});
  assert.deepEqual(visibleFrameSpan(1.001, 1, fps), {first: 30, count: 30});
  assert.deepEqual(visibleFrameSpan(0.011, 0.001, fps), {first: 1, count: 0});
  assert.deepEqual(visibleFrameSpan(0.0000000005, 1, {num:30,den:1}), {first: 0, count: 30});
  assert.deepEqual(visibleFrameSpan(0, 1.0000000005, {num:30,den:1}), {first: 0, count: 30});
  assert.deepEqual(visibleFrameSpan(0, 1.0000000015, {num:30,den:1}), {first: 0, count: 31});
});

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

test("timestamp fracionário de origem afeta a amostra da fonte na grade de saída", () => {
  const timing = { start: 0.14, offset: 0.2, duration: 2, playbackRate: 1 };
  const plan = planVideoFrames(timing, { num: 10, den: 1 }, 0, 3, 0, { fps: { num: 20, den: 1 }, sourceStartSeconds: 0.31 });
  assert.deepEqual(plan, { seekFrame: 4, sourceEnd: 12, requested: [
    { raw: 3, output: 0 }, { raw: 5, output: 1 }, { raw: 7, output: 2 },
  ] });
});

test("grade para interpolação preserva o começo da seleção e avança a câmera lenta a cada quadro", () => {
  const result = planVideoFrames({ start: 0, offset: 0, duration: 3, playbackRate: 0.5 }, { num: 30, den: 1 },
    0, 3, 0, { fps: { num: 24, den: 1 }, sourceStartSeconds: 0.5 }, { num: 60, den: 1 });
  assert.deepEqual(result.requested, [{ raw: 15, output: 0 }, { raw: 16, output: 1 }, { raw: 17, output: 2 }]);
  assert.equal(result.sourceEnd, 18);
});
