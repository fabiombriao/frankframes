import { test } from "node:test";
import assert from "node:assert/strict";
import { sourceTimeAt, timelineTimeAt } from "../src/index.ts";

test("mapa de velocidade integra cada trecho e converte o tempo nas duas direções", () => {
  const points = [{ time: 0, rate: 0.5 }, { time: 4, rate: 2.5 }, { time: 6, rate: 1.5 }];
  const samples = [[-1, -0.5], [0, 0], [1, 0.75], [3, 3.75], [4, 6], [5, 8.25], [6, 10], [7, 11.5]] as const;
  for (const [timeline, source] of samples) {
    assert.equal(sourceTimeAt(timeline, 1, points), source);
    assert.ok(Math.abs(timelineTimeAt(source, 1, points) - timeline) < 1e-12);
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
