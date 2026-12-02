import { test } from "node:test";
import assert from "node:assert/strict";
import { loadComposition } from "@frankframes/contract";
import { editMulticam, extractClipAudio } from "../src/edit.ts";
import { audioClipsFor } from "../src/preview-audio.ts";
import { buildAudioGraph } from "../src/audio.ts";

const source = `<div data-composition-id="main" data-root="true" data-duration="10">
<div data-clip-id="intro" data-start="0" data-duration="1"></div>
<video data-clip-id="v" src="media/a&amp;b.mp4" data-start="intro + 1" data-duration="4" data-offset="2" data-playback-rate="1.5" data-volume="0.7" data-fade-in="0.5" data-fade-out="0.8" data-audio-role="voice" data-track="2"></video>
</div>`;

test("separação preserva atributos e produz o mesmo grafo sem duplicar áudio", () => {
  const result = extractClipAudio(source, { clipId: "v", newId: "audio-v" });
  const before = loadComposition(source);
  const after = loadComposition(result);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  const video = after.clips.find(c => c.id === "v")!;
  const audio = after.clips.find(c => c.id === "audio-v")!;
  assert.equal(video.hasAudio, false);
  assert.equal(audio.mediaSrc, "media/a&b.mp4");
  for (const key of ["start", "authoredDuration", "offset", "playbackRate", "volume", "fadeIn", "fadeOut", "audioRole", "track"] as const) assert.deepEqual(audio[key], before.clips.find(c => c.id === "v")![key], key);
  assert.match(result, /data-start="intro \+ 1"/);
  const getMix = (composition: typeof before) => audioClipsFor({ composition, entryDir: ".", seconds: 10 });
  const a = getMix(before), b = getMix(after);
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  assert.deepEqual({ ...a[0], clipId: "" }, { ...b[0], clipId: "" });
  assert.equal(buildAudioGraph(a, 10).filter, buildAudioGraph(b, 10).filter);
});

test("recusa entradas que não consegue preservar", () => {
  for (const input of [
    source.replace('</video>', '<source src="x.mp4"></video>'),
    source.replace('data-clip-id="v"', 'data-clip-id="v" data-has-audio="false"'),
    source.replace('data-root="true"', `data-root="true" data-audio-mixer='[{"group":"visual","track":2,"gain":0.5,"mute":false}]'`),
  ]) assert.throws(() => extractClipAudio(input, { clipId: "v", newId: "new" }));
  assert.throws(() => extractClipAudio(source, { clipId: "v", newId: "intro" }));
  assert.throws(() => extractClipAudio(source, { clipId: "v", newId: "bad id" }));
});

test("EDT-137 separação preserva automação de volume e keyframes visuais", () => {
  const variants = [
    `data-keyframes='[{"time":0,"volume":0.2,"opacity":0.3},{"time":4,"volume":0.9,"opacity":1}]'`,
    `data-volume-keyframes='[{"time":1,"volume":0.2},{"time":3,"volume":0.9}]' data-volume-elapsed="1" data-volume-window-start="1" data-volume-window-duration="2" data-volume-extension-keyframes='[{"time":0,"volume":0.1},{"time":4,"volume":0.8}]'`,
  ];
  for (const attributes of variants) {
    const input=source.replace('data-clip-id="v"',`data-clip-id="v" ${attributes}`);
    const before=loadComposition(input);assert.equal(before.ok,true,JSON.stringify(before.diagnostics));
    const result=extractClipAudio(input,{clipId:'v',newId:'audio-v'}),after=loadComposition(result);
    assert.equal(after.ok,true,JSON.stringify(after.diagnostics));
    const video=after.clips.find(clip=>clip.id==='v')!,audio=after.clips.find(clip=>clip.id==='audio-v')!;
    assert.equal(video.hasAudio,false);assert.deepEqual(audio.keyframes,before.clips.find(clip=>clip.id==='v')!.keyframes);
    assert.deepEqual(after.motion.v,before.motion.v);
    const mix=(composition:typeof before)=>audioClipsFor({composition,entryDir:'.',seconds:10});
    assert.equal(buildAudioGraph(mix(after),10).filter,buildAudioGraph(mix(before),10).filter);
  }
});

test("solo impede separação com mensagem clara", () => {
  const input = source.replace('data-root="true"', `data-root="true" data-audio-mixer='[{"group":"audio","track":9,"gain":1,"mute":false,"solo":true}]'`);
  assert.throws(() => extractClipAudio(input, { clipId: "v", newId: "new" }), /desative o solo/i);
});

test("extração preserva janela de fade de vídeo dividido", () => {
  const input = '<main data-composition-id="c" data-duration="2"><video data-clip-id="v" src="x.mp4" data-duration="1" data-offset="1" data-fade-in="2" data-fade-elapsed="1" data-fade-duration="2"></video></main>';
  const before = audioClipsFor({composition: loadComposition(input), entryDir: '.', seconds: 2});
  const after = audioClipsFor({composition: loadComposition(extractClipAudio(input, {clipId:'v', newId:'a'})), entryDir: '.', seconds: 2});
  assert.equal(buildAudioGraph(before, 2).filter, buildAudioGraph(after, 2).filter);
});

test("trocas multicâmera mantêm a fala contínua, referências e offsets em velocidade alterada", () => {
  const authored = source.replace("</video>", '</video><div data-clip-id="next" data-start="v" data-duration="1"></div>');
  const v = { clipId: "v", audioId: "speech", startWithAlternate: false, alternate: { src: "other.mp4", shift: -0.41, duration: 10 },
    cuts: [{ time: 3, id: "v-2" }, { time: 4.5, id: "v-3" }] };
  const before = loadComposition(authored);
  const after = loadComposition(editMulticam(authored, v));
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  assert.deepEqual(after.clips.filter(c => c.tag === "video").map(c => [c.mediaSrc, c.start, c.end, c.offset, c.hasAudio]), [
    ["media/a&b.mp4", 2, 3, 2, false],
    ["other.mp4", 3, 4.5, 3.09, false],
    ["media/a&b.mp4", 4.5, 6, 5.75, false],
  ]);
  assert.equal(after.clips.find(c => c.id === "next")?.start, 6);
  const mix = (composition: typeof before) => audioClipsFor({ composition, entryDir: ".", seconds: 10 });
  assert.deepEqual(mix(after).map(audio => ({ ...audio, clipId: "v" })), mix(before));
  assert.throws(() => editMulticam(authored, { ...v, alternate: { ...v.alternate, duration: 4 } }), /não cobre/);
  assert.throws(() => editMulticam(authored, { ...v, cuts: v.cuts.toReversed() }), /em ordem/);
});
