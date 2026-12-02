// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { faceComposition, simplifyFaceKeys, trackFaces } from "../src/face-tracks.ts";

const face = (x: number, y = 0.2) => ({ x, y, width: 0.12, height: 0.25, score: 0.9 });

test("trajetória longa preserva oclusão e fica dentro da tolerância de foco", () => {
  const dense = Array.from({ length: 400 }, (_, index) => {
    const motion = index >= 80 && index <= 120 ? 80 : index;
    return {
      time: index / 4, zoom: 1.5, curve: "linear" as const,
      focusX: .5 + .1 * Math.sin(motion * .038), focusY: .5 + .1 * Math.cos(motion * .032),
    };
  });
  const keys = simplifyFaceKeys(dense);
  assert.ok(keys.length < 240);
  assert.equal(keys[0], dense[0]);
  assert.equal(keys.at(-1), dense.at(-1));
  assert.ok(keys.includes(dense[80]!) && keys.includes(dense[120]!));
  let right = 1;
  for (const sample of dense) {
    while (keys[right]!.time < sample.time) right++;
    const a = keys[right - 1]!;
    const b = keys[right]!;
    const fraction = (sample.time - a.time) / (b.time - a.time);
    for (const axis of ["focusX", "focusY"] as const) {
      const interpolated = a[axis] + fraction * (b[axis] - a[axis]);
      assert.ok(Math.abs(interpolated - sample[axis]) <= .004 + 1e-12);
    }
  }
});

test("trajetória longa que excede a margem é recusada em vez de perder o movimento", () => {
  const dense = Array.from({ length: 400 }, (_, index) => ({
    time: index / 4, focusX: index % 2 === 0 ? .2 : .3, focusY: .5, zoom: 1.5, curve: "linear" as const,
  }));
  assert.throws(() => simplifyFaceKeys(dense), /analise um trecho menor/);
});

test("rastreio conserva os lados e mantém o recorte durante uma detecção perdida", () => {
  const tracks = trackFaces([
    { time: 0, faces: [face(0.2), face(0.72)] },
    { time: 0.25, faces: [face(0.69)] },
    { time: 0.5, faces: [face(0.34, 0.34), face(0.65)] },
  ], 16 / 9);
  assert.equal(tracks.left.found, 2);
  assert.equal(tracks.right.found, 3);
  assert.equal(tracks.left.keys[0]!.focusX, tracks.left.keys[1]!.focusX);
  assert.ok(tracks.left.keys[2]!.focusX > tracks.left.keys[1]!.focusX);
  assert.ok(tracks.left.keys.every(({ focusX }) => focusX < tracks.right.keys[0]!.focusX));
  assert.ok(tracks.right.keys[2]!.focusX < tracks.right.keys[0]!.focusX);
});

test("rastreio não adivinha um segundo participante ausente", () => {
  assert.throws(() => trackFaces([{ time: 0, faces: [face(0.15)] }], 16 / 9), /lado direita/);
});

test("perda temporária de rosto sinaliza revisão sem marcar rastreio contínuo", () => {
  for (const missing of [0, 1, 3]) {
    const samples = Array.from({length:4}, (_, index) => ({time:index*.25, faces:index === missing ? [face(.72)] : [face(.2),face(.72)]}));
    const tracks = trackFaces(samples, 16/9);
    assert.equal(tracks.left.recovered, false);
    assert.match(faceComposition('source.mp4',0,1,tracks), /data-tracking-review="occlusion"/);
  }
  const complete = trackFaces(Array.from({length:4}, (_, index) => ({time:index*.25,faces:[face(.2),face(.72)]})),16/9);
  assert.doesNotMatch(faceComposition('source.mp4',0,1,complete), /data-tracking-review/);
});

test("identifica blocos de amostras sem foco por lado", () => {
  const rows = [[face(.2),face(.72)], [face(.72)], [face(.72)], [face(.2),face(.72)], [face(.2)], [face(.2),face(.72)]];
  const tracked = trackFaces(rows.map((faces,index)=>({time:index*.25,faces})),16/9);
  assert.deepEqual(tracked.left.missedRanges, [{start:.25,end:.5}]);
  assert.deepEqual(tracked.right.missedRanges, [{start:1,end:1}]);
});

test("reframe gera um retrato válido com as duas trilhas e áudio único", () => {
  const tracks = trackFaces([{ time: 0, faces: [face(0.15), face(0.72)] }], 16 / 9);
  const html = faceComposition("assets/source.mp4", 15.25, 2, tracks, true);
  const composition = loadComposition(html);
  assert.ok(composition.ok, JSON.stringify(composition.diagnostics));
  assert.equal(composition.width, 1080);
  assert.equal(composition.height, 1920);
  assert.match(html, /id="rosto-superior"[^>]*object-position:100% 50%/);
  assert.equal(html.match(/data-has-audio="false"/g)?.length, 1);
  assert.equal(html.match(/data-offset="15.25"/g)?.length, 2);
});

test("oclusão não entrega o foco a uma detecção distante no mesmo painel", () => {
  const tracks = trackFaces([
    { time: 0, faces: [face(0.20), face(0.72)] },
    { time: 0.25, faces: [face(0.20, 0.6), face(0.72)] },
    { time: 0.5, faces: [face(0.22), face(0.72)] },
  ], 16 / 9);
  assert.equal(tracks.left.keys[1]!.focusX, tracks.left.keys[0]!.focusX);
  assert.ok(tracks.left.keys[2]!.focusX > tracks.left.keys[1]!.focusX);
  assert.equal(tracks.left.found, 2);
});

test("recupera candidato único persistente após movimento ou troca de plano", () => {
  for (const gap of [0, 8]) {
    const samples = [{time:0, faces:[face(.2), face(.72)]}, ...Array.from({length:gap}, (_, i) => ({time:(i+1)*.25, faces:[face(.72)]})), ...Array.from({length:3}, (_, i) => ({time:(gap+i+1)*.25, faces:[face(.2, .6), face(.72)]}))];
    const tracks = trackFaces(samples, 16/9);
    assert.equal(tracks.left.keys.at(-2)!.focusY, tracks.left.keys[0]!.focusY);
    assert.notEqual(tracks.left.keys.at(-1)!.focusY, tracks.left.keys[0]!.focusY);
  }
});

test("intruso transitório e múltiplos candidatos não causam recuperação", () => {
  const rows = [[face(.2),face(.72)], [face(.2,.6),face(.72)], [face(.72)], ...Array.from({length:5}, () => [face(.1,.6),face(.3,.6),face(.72)]), [face(.22),face(.72)]];
  const tracks = trackFaces(rows.map((faces,i) => ({time:i*.25, faces})), 16/9);
  assert.ok(tracks.left.keys.slice(1,-1).every(k => k.focusY === tracks.left.keys[0]!.focusY));
  assert.ok(tracks.left.keys.at(-1)!.focusX > tracks.left.keys[0]!.focusX);
});
