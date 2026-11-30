import { test } from "node:test";
import assert from "node:assert/strict";
import { loadComposition, sourceTimeAt, timelineTimeAt } from "../src/index.ts";

test("mapa de velocidade integra cada trecho e converte o tempo nas duas direções", () => {
  const points = [{ time: 0, rate: 0.5 }, { time: 4, rate: 2.5 }, { time: 6, rate: 1.5 }];
  const samples = [[-1, -0.5], [0, 0], [1, 0.75], [3, 3.75], [4, 6], [5, 8.25], [6, 10], [7, 11.5]] as const;
  for (const [timeline, source] of samples) {
    assert.equal(sourceTimeAt(timeline, 1, points), source);
    assert.ok(Math.abs(timelineTimeAt(source, 1, points) - timeline) < 1e-12);
  }
});

test("composição exige mídia, duração e uma curva ordenada sem congelamento ou interpolação", () => {
  const valid = '{"points":[{"time":0,"rate":0.5},{"time":2,"rate":2.5}]}';
  const wrap = (body: string) => loadComposition(`<main data-composition-id="x" data-duration="2">${body}</main>`);
  assert.equal(wrap(`<video src="v.mp4" data-duration="2" data-speed-curve='${valid}'></video>`).clips[0]?.speedCurve?.elapsed, 0);
  for (const [tag, attrs, curve] of [
    ["div", 'data-start="0" data-duration="2"', valid], ["audio", 'data-start="0" src="a.wav"', valid],
    ["video", 'data-duration="2" src="v.mp4" data-freeze-frame="true"', valid],
    ["video", 'data-duration="2" src="v.mp4" data-frame-interpolation="fast"', valid],
    ["video", 'data-duration="2" src="v.mp4"', valid.replace('"time":2', '"time":0')],
    ["video", 'data-duration="2" src="v.mp4"', valid.replace('"rate":2.5', '"rate":11')],
  ]) {
    assert.ok(wrap(`<${tag} ${attrs} data-speed-curve='${curve}'></${tag}>`).diagnostics.some(item => item.code === "E_MEDIA_SPEED_CURVE_INVALID"), `${tag} ${attrs} ${curve}`);
  }
});

test("mapa de velocidade preserva o resultado com curvas quase constantes e fora da janela", () => {
  const points = [{ time: 0, rate: 1.5 }, { time: 10, rate: 1.500000001 }, { time: 13, rate: 0.1 }];
  for (let frame = -30; frame <= 420; frame++) {
    const local = frame * 1001 / 30000;
    const source = sourceTimeAt(local, 1, points);
    assert.ok(Math.abs(timelineTimeAt(source, 1, points) - local) < 1e-12);
    assert.equal(sourceTimeAt(local, 1.25), local * 1.25);
    assert.equal(timelineTimeAt(source, 1.25), source / 1.25);
  }
});
