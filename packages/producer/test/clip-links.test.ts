import { test } from "node:test";
import assert from "node:assert/strict";
import { loadComposition, sampleTracks } from "@frankframes/contract";
import { linkClips, unlinkClips, linkedClipMembers } from "../src/edit.ts";

const source = `<!doctype html><!-- intacto --><main data-composition-id="main" data-duration="10">
<video data-clip-id="v" data-start="1" data-duration="2" src="a.mp4"></video>
<audio data-clip-id="a" data-start="v + 1" data-duration="2" src="a.wav"></audio>
<div data-clip-id="c" data-start="0" data-duration="1">Texto &amp; mais</div></main>`;

test("vínculos persistem, são idempotentes e preservam tempos e HTML", () => {
  const linked = linkClips(source, ["v", "a"], "g-1");
  assert.deepEqual(linkedClipMembers(linked, "g-1"), ["v", "a"]);
  assert.equal(linkClips(linked, ["a", "v"], "g-1"), linked);
  const extended = linkClips(linked, ["v", "c"], "g-1");
  assert.deepEqual(linkedClipMembers(extended, "g-1"), ["v", "a", "c"]);
  assert.deepEqual(loadComposition(extended).clips.map(c => [c.start, c.end]), loadComposition(source).clips.map(c => [c.start, c.end]));
  const unlinked = unlinkClips(extended, ["v", "a", "c"]);
  assert.deepEqual(linkedClipMembers(unlinked, "g-1"), []);
  assert.equal(unlinkClips(unlinked, ["v"]), unlinked);
  assert.equal(extended.replaceAll(' data-ff-link-group="g-1"', ''), source);
  assert.equal(unlinked, source.replace('data-duration="2" src="a.mp4"', 'data-duration="2" src="a.mp4" ').replace('data-duration="2" src="a.wav"', 'data-duration="2" src="a.wav" ').replace('data-duration="1">', 'data-duration="1" >'));
});

test("recusa IDs inválidos, conflitos, ambiguidades e subcomposições", () => {
  const linked = linkClips(source, ["v", "a"], "g");
  for (const run of [
    () => linkClips(linked, ["v", "c"], "outro"),
    () => linkClips(source, ["v", "v"], "g"),
    () => linkClips(source, ["v", "a"], "bad id"),
    () => unlinkClips(source, ["inexistente"]),
    () => linkedClipMembers(source.replace('data-clip-id="v"', 'data-clip-id="v" data-ff-link-group="bad id"'), "g"),
    () => linkClips(source.replace('data-clip-id="v"', 'data-clip-id="v" data-clip-id="v"'), ["v", "a"], "g"),
    () => linkClips(source.replace('data-clip-id="v"', 'data-clip-id="v" data-composition-src="child.html"'), ["v", "a"], "g"),
  ]) assert.throws(run);
});

import { splitLinkedClips } from "../src/edit.ts";

test("EDT-121: divide os painéis legados mantendo o posicionamento e a fase do foco", () => {
  const legacy = `<!doctype html><style>
  [data-portrait-stack]>video{position:absolute;left:0;width:100%;height:50%;object-fit:cover}
  #rosto-superior{top:0}
  #rosto-inferior{top:50%}
  </style><main data-composition-id="podcast-vertical" data-portrait-stack data-width="1080" data-height="1920" data-fps="30" data-duration="3">
    <video id="rosto-superior" data-clip-id="rosto-superior" data-ff-link-group="podcast" src="source.mp4" data-start="0" data-duration="3" data-offset="0.25" data-track="0" data-keyframes='[{"time":0,"focusX":0.25},{"time":3,"focusX":0.75}]'></video>
    <video id="rosto-inferior" data-clip-id="rosto-inferior" data-ff-link-group="podcast" src="source.mp4" data-start="0" data-duration="3" data-offset="0.25" data-track="1" data-has-audio="false" muted data-keyframes='[{"time":0,"focusX":0.8},{"time":3,"focusX":0.2}]'></video>
  </main>`;
  const request = { groupId: "podcast", at: 1.5, newGroupId: "after",
    newIds: { "rosto-superior": "superior-after", "rosto-inferior": "inferior-after" } };
  const result = splitLinkedClips(legacy, request);
  const before = loadComposition(legacy);
  const after = loadComposition(result);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  assert.match(result, /\[data-portrait-panel="superior"\]\)\{top:0\}/);
  assert.match(result, /\[data-portrait-panel="inferior"\]\)\{top:50%\}/);
  assert.doesNotMatch(result, /\sid="rosto-(?:superior|inferior)"/);
  assert.deepEqual(linkedClipMembers(result, "after"), ["superior-after", "inferior-after"]);
  for (const panel of ["superior", "inferior"]) {
    assert.match(result, new RegExp(`<video[^>]*data-clip-id="${panel}-after"[^>]*data-portrait-panel="${panel}"`));
    for (const frame of [44, 45, 46]) {
      const time = frame / 30;
      const original = before.clips.find(clip => clip.id === "rosto-" + panel)!;
      const id = frame < 45 ? original.id : panel + "-after";
      const edited = after.clips.find(clip => clip.id === id)!;
      assert.equal(edited.hasAudio, original.hasAudio);
      assert.ok(Math.abs((edited.offset + (time - edited.start!)) - (original.offset + time)) < 1e-12);
      assert.deepEqual(sampleTracks(after.motion[id]![0]!, time - edited.start! + edited.animationElapsed),
        sampleTracks(before.motion[original.id]![0]!, time));
    }
  }
  const custom = legacy.replace("#rosto-superior{top:0}", "#rosto-superior{top:0} #rosto-superior{opacity:0.5}");
  assert.throws(() => splitLinkedClips(custom, request), { code: "E_SPLIT_UNSUPPORTED" });
});

test("corte vinculado preserva keyframes visuais e de volume nos dois lados", () => {
  const source = `<!doctype html><main data-composition-id="test" data-duration="5"><video data-clip-id="v" data-ff-link-group="g" data-start="0" data-duration="4" src="v.mp4" data-keyframes='[{"time":0,"x":0},{"time":4,"x":100}]'></video><audio data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="4" src="a.wav" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
  const before = loadComposition(source);
  const result = splitLinkedClips(source, { groupId: "g", at: 2, newGroupId: "g2", newIds: { v: "v2", a: "a2" } });
  const after = loadComposition(result);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  assert.deepEqual(linkedClipMembers(result, "g"), ["v", "a"]);
  assert.deepEqual(linkedClipMembers(result, "g2"), ["v2", "a2"]);
  for (const [id, t] of [["v", 1], ["v", 2], ["v2", 2], ["v2", 3]] as const) {
    const clip = after.clips.find(c => c.id === id)!;
    assert.deepEqual(sampleTracks(after.motion[id]![0]!, t - clip.start! + (clip.animationElapsed ?? 0)), sampleTracks(before.motion.v![0]!, t));
  }
  for (const [id, t] of [["a", 1], ["a", 2], ["a2", 2], ["a2", 3]] as const) {
    const clip = after.clips.find(c => c.id === id)!;
    assert.deepEqual(clip.keyframes, before.clips.find(c => c.id === "a")!.keyframes);
    assert.equal(t - clip.start! + (clip.volumeElapsed ?? 0), t);
    assert.equal(clip.volumeWindowStart ?? 0, 0);
    assert.equal(clip.volumeWindowDuration, 4);
  }
});

test("corte vinculado durante entrada preserva animação e sincronismo", () => {
  const source = `<main data-composition-id="test" data-duration="5"><video data-clip-id="v" data-ff-link-group="g" data-start="0" data-duration="4" src="v.mp4" data-enter="surgir dur=1 curve=linear" data-exit="apagar dur=1 curve=linear"></video><audio data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="4" src="a.wav"></audio></main>`;
  const before = loadComposition(source);
  const after = loadComposition(splitLinkedClips(source, { groupId: "g", at: 0.5, newGroupId: "g2", newIds: { v: "v2", a: "a2" } }));
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const t of [0.2, 0.5, 0.8, 3.5]) {
    const part = after.clips.find(c => (c.id === "v" || c.id === "v2") && c.start! <= t && t < c.end!)!;
    for (let i = 0; i < before.motion.v!.length; i++) assert.deepEqual(sampleTracks(after.motion[part.id]![i]!, t - part.start! + (part.animationElapsed ?? 0)), sampleTracks(before.motion.v![i]!, t));
    const audio = after.clips.find(c => (c.id === "a" || c.id === "a2") && c.start! <= t && t < c.end!)!;
    assert.equal(audio.offset + t - audio.start!, t);
  }
});
import { audioClipsFor } from "../src/preview-audio.ts";
import { buildAudioGraph } from "../src/audio.ts";

test("corte conjunto mantém quadros adjacentes e trechos do grafo de áudio", () => {
  const input = linkClips(`<main data-composition-id="main" data-duration="10"><video data-clip-id="v" src="v.mp4" data-start="1" data-duration="4" data-offset="2" data-playback-rate="2" data-has-audio="false"></video><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="5" data-offset="1" data-playback-rate="2"></audio></main>`, ["v", "a"], "g");
  const output = splitLinkedClips(input, { groupId: "g", at: 3, newGroupId: "g2", newIds: { v: "v2", a: "a2" } });
  assert.deepEqual(linkedClipMembers(output, "g"), ["v", "a"]);
  assert.deepEqual(linkedClipMembers(output, "g2"), ["v2", "a2"]);
  const before = loadComposition(input), after = loadComposition(output);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const t of [3 - 1 / 30, 3, 3 + 1 / 30]) {
    for (const id of ["v", "a"]) {
      const original = before.clips.find(c => c.id === id)!;
      const part = after.clips.find(c => (c.id === id || c.id === id + "2") && c.start! <= t && t < c.end!)!;
      assert.equal(part.offset + (t - part.start!) * part.playbackRate, original.offset + (t - original.start!) * original.playbackRate);
    }
  }
  const audio = audioClipsFor({ composition: after, entryDir: ".", seconds: 10 });
  assert.deepEqual(audio.map(c => [c.start, c.duration, c.offset, c.playbackRate]), [[0, 3, 1, 2], [3, 2, 7, 2]]);
  const graph = buildAudioGraph(audio, 10).filter;
  assert.match(graph, /atempo=2/); assert.match(graph, /adelay=144000S:all=1/);
});

test("corte vinculado preserva referências externas ao fim de cada membro", () => {
  const input = `<main data-composition-id="main" data-duration="15"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4"></audio><div data-clip-id="after-v" data-start="v + 0.5" data-duration="1"></div><div data-clip-id="after-a" data-start="a + 1" data-duration="1"></div></main>`;
  const before = loadComposition(input);
  const output = splitLinkedClips(input, { groupId: "g", at: 3, newGroupId: "g2", newIds: { v: "v2", a: "a2" } });
  const after = loadComposition(output);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const id of ["after-v", "after-a"]) {
    assert.equal(after.clips.find(c => c.id === id)!.start, before.clips.find(c => c.id === id)!.start);
  }
  assert.match(output, /data-start="v2 \+ 0\.5"/);
  assert.match(output, /data-start="a2 \+ 1"/);
});

test("corte vinculado preserva referências entre membros sobrepostos", () => {
  for (const reverse of [false, true]) {
    const video = `<video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="0" data-duration="4" data-offset="2"></video>`;
    const audio = `<audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="v - 3" data-duration="4" data-offset="1"></audio>`;
    const input = `<main data-composition-id="main" data-duration="12">${reverse ? audio + video : video + audio}<div data-clip-id="neighbor" data-start="a + 1" data-duration="1"></div></main>`;
    const before = loadComposition(input);
    const output = splitLinkedClips(input, { groupId: "g", at: 2.5, newGroupId: "g2", newIds: { v: "v2", a: "a2" } });
    const after = loadComposition(output);
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    assert.equal(after.clips.find(c => c.id === "neighbor")!.start, before.clips.find(c => c.id === "neighbor")!.start);
    for (const [id, times] of [["v", [0.5, 2.4, 2.5, 3.5]], ["a", [1.2, 2.4, 2.5, 4.5]]] as const) {
      const original = before.clips.find(c => c.id === id)!;
      for (const t of times) {
        const part = after.clips.find(c => (c.id === id || c.id === id + "2") && c.start! <= t && t < c.end!)!;
        assert.equal(part.offset + (t - part.start!) * part.playbackRate, original.offset + (t - original.start!) * original.playbackRate);
      }
    }
  }
});

test("corte conjunto recusa casos sem equivalência comprovada", () => {
  const base = linkClips(`<main data-composition-id="main" data-duration="10"><video data-clip-id="v" src="v.mp4" data-start="0" data-duration="5"></video><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="5"></audio></main>`, ["v", "a"], "g");
  const req = { groupId: "g", at: 2, newGroupId: "g2", newIds: { v: "v2", a: "a2" } };
  for (const input of [base.replace('</video>', '<source src="x"></video>'), base.replace('data-clip-id="v"', 'id="visual" data-clip-id="v"'), base.replace('src="a.wav" data-start="0"', 'src="a.wav" data-start="v"')]) assert.throws(() => splitLinkedClips(input, req));
  const faded = base.replace('data-clip-id="a"', 'data-fade-in="3" data-playback-rate="1.5" data-clip-id="a"');
  const second = loadComposition(splitLinkedClips(faded, req)).clips.find(clip => clip.id === "a2")!;
  assert.equal(second.offset, 3);
  assert.equal(second.fadeElapsed, 2);
  assert.equal(second.fadeDuration, 5);
  assert.throws(() => splitLinkedClips(base, { ...req, at: 0 }));
  assert.throws(() => splitLinkedClips(base, { ...req, newIds: { v: "v2", a: "v2" } }));
});
