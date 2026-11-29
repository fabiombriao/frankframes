// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectVideoLayers } from "../src/video-scene.ts";

const a = { clipId: "a", fit: "cover" as const, position: [0.5, 0.5] as [number, number], zoom: 1, fx: .5, fy: .5, filter: "none" };
const b = { ...a, clipId: "b" };
const fps = { num: 4, den: 1 };
const clips = [
  { clipId: "a", start: 0, duration: 3, offset: 1, playbackRate: 1 },
  { clipId: "b", start: 1, duration: 2, offset: .5, playbackRate: .5 },
];

test("um vídeo conserva exatamente o formato anterior", () => {
  assert.deepEqual(inspectVideoLayers([{ video: a, opacity: 1 }], clips, fps, 0), { video: a });
});

test("quadros da transição preservam ordem, opacidade e tempo de cada fonte", () => {
  for (const [frame, opacity, sourceA, sourceB] of [[4, 0, 8, 2], [5, .5, 9, 2], [6, 1, 10, 3]] as const) {
    assert.deepEqual(inspectVideoLayers([{ video: a, opacity: 1 }, { video: b, opacity }], clips, fps, frame), {
      video: a, videoLayers: [{ video: a, opacity: 1, sourceFrame: sourceA }, { video: b, opacity, sourceFrame: sourceB }],
    });
  }
});

test("recusa três fontes, identificadores ausentes, opacidade inválida e quadros fora do clip", () => {
  assert.throws(() => inspectVideoLayers([{ video: a, opacity: 1 }, { video: b, opacity: 1 }, { video: a, opacity: 1 }], clips, fps, 4), /dois/);
  assert.throws(() => inspectVideoLayers([{ video: a, opacity: 1 }, { video: b, opacity: 2 }], clips, fps, 4), /opacidade/);
  assert.throws(() => inspectVideoLayers([{ video: a, opacity: 1 }, { video: b, opacity: 1 }], clips, fps, 3), /intervalo/);
  assert.throws(() => inspectVideoLayers([{ video: b, opacity: 1 }], [], fps, 4), /clip/);
});
