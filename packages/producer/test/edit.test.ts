// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyStudioClipPatch, applyPatches, applyTransition, clipLinkGroups, deleteClip, duplicateClip, duplicateLinkedClips, editComposition, editMulticam, EditError, insertFreezeFrame, readCompositionFrameRange, readCompositionMarkers, removeTimelineInterval, setPlaybackDirection, setSpeedCurve, splitClip, splitLinkedClips, trimClipStart } from "../src/edit.ts";
import { loadComposition, sampleTracks } from "@frankframes/contract";
import { keyframeExpression } from "../src/audio.ts";
import { editKeyframes, type KeyframeRequest } from "../src/keyframes-edit.ts";
import { annotateCompiled } from "../src/compile.ts";
import { planVideoFrames, reverseWindowFrames } from "../src/video-timing.ts";

test("corte por quadros preserva janelas vinculadas em frações de segundo",()=>{
  for(const fps of [{num:24,den:1},{num:30,den:1},{num:30000,den:1001}])for(const [left,right] of [[10,13],[17,22]]){
    const source=`<main data-composition-id="c" data-fps="${fps.num}/${fps.den}" data-duration="5"><video data-clip-id="v" data-ff-link-group="g" src="source.mov" data-duration="5" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="source.mov" data-duration="5"></audio></main>`;
    const start=left!*fps.den/fps.num,end=right!*fps.den/fps.num;let id=0;const edited=removeTimelineInterval(source,start,end,()=>`cut-${++id}`),comp=loadComposition(edited);
    assert.equal(comp.ok,true);const clips=comp.clips.filter(clip=>clip.start!==undefined&&clip.start>0);assert.equal(clips.length,2);
    for(const clip of clips){assert.ok(Math.abs(clip.start!-start)<1e-9);assert.ok(Math.abs(clip.offset-end)<1e-9);assert.ok(Math.abs(clip.end!-(5-(end-start)))<1e-9);}
  }
  const referenced='<main data-composition-id="c" data-fps="30" data-duration="5"><video data-clip-id="v" src="v.mp4" data-duration="5" data-has-audio="false"></video><div data-clip-id="title" data-start="v - 2.2" data-duration="0.2">Texto</div></main>';
  let id=0;const result=loadComposition(removeTimelineInterval(referenced,10/30,13/30,()=>`ref-${++id}`));
  assert.ok(Math.abs(result.clips.find(clip=>clip.id==='title')!.start!-2.7)<1e-9);
});

test("multicâmera mantém fase visual com velocidade, curva e direção", () => {
  const fps={num:30,den:1};
  for(const reverse of [false,true]) for(const rate of [0.5,1,1.5]) for(const curved of [false,true]) for(const sourceFps of [{num:24,den:1},{num:30,den:1}]){
    const curve=curved?`data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":2,"rate":1.5}]}'`:"";
    const source=`<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="main.mp4" data-duration="2" data-offset="0.137" data-playback-rate="${rate}" ${reverse?'data-playback-reverse="true"':''} ${curve}></video></main>`;
    const result=editMulticam(source,{clipId:"v",audioId:"audio",alternate:{src:"alt.mp4",duration:10,shift:0.5},startWithAlternate:false,cuts:[{time:1/30,id:"v1"},{time:20/30,id:"v2"},{time:41/30,id:"v3"}]});
    const reference=clipsOf(source).get("v")!,clips=loadComposition(result).clips.filter(clip=>clip.tag==="video");
    const at=(clip:typeof reference,n:number)=>{const plan=planVideoFrames({...clip,start:clip.start!,duration:clip.end!-clip.start!},fps,n,n+1,0,undefined,sourceFps);return plan.reverseWindow?plan.reverseWindow.last-plan.requested[0]!.raw:plan.seekFrame+plan.requested[0]!.raw;};
    for(let n=0;n<60;n++){
      const clip=clips.find(c=>c.start!<=n/30+1e-8&&c.end!>n/30+1e-8);assert.ok(clip);
      assert.equal(at(clip,n),at(reference,n)+(clip.mediaSrc==="alt.mp4"?sourceFps.num/2:0),`reverse=${reverse} rate=${rate} curve=${curved} fps=${sourceFps.num} frame=${n}`);
    }
  }
});

test("estender vídeo preserva quadros anteriores com FPS de fonte diferente", () => {
  const fps={num:30,den:1},sourceFps={num:24,den:1};
  const source='<main data-composition-id="c" data-fps="30" data-duration="3"><video data-clip-id="v" src="v.mp4" data-start="1" data-duration="2" data-offset="0.5" data-has-audio="false"></video></main>';
  const read=(html:string)=>{const c=clipsOf(html).get("v")!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const before=read(source), extended=read(trimClipStart(source,{clipId:"v",start:29/30}));
  const frame=(clip:typeof before,n:number)=>{const p=planVideoFrames(clip,fps,n,n+1,0,undefined,sourceFps);return p.seekFrame+p.requested[0]!.raw;};
  for(let n=30;n<90;n++) assert.equal(frame(extended,n),frame(before,n),`quadro ${n}`);
});

test("extensão de mídia acelerada com áudio sem janela original é recusada", () => {
  for (const tag of ["video","audio"]) {
    const source=`<main data-composition-id="c" data-duration="3"><${tag} data-clip-id="v" src="v.mp4" data-start="1" data-duration="2" data-offset="1" data-playback-rate="1.5"></${tag}></main>`;
    assert.throws(()=>trimClipStart(source,{clipId:"v",start:.5}),{code:"E_TRIM_UNSUPPORTED"});
  }
});

test("extensão de vídeo estabilizado além da janela original é recusada", () => {
  const source='<main data-composition-id="c" data-duration="3"><video data-clip-id="v" src="v.mp4" data-start="1" data-duration="2" data-offset="1" data-has-audio="false" data-video-stabilize="50"></video></main>';
  assert.throws(()=>trimClipStart(source,{clipId:"v",start:.5}),{code:"E_TRIM_UNSUPPORTED"});
});

test("aparo e divisão preservam a fase quando a fonte tem FPS diferente da composição", () => {
  const fps={num:30,den:1};
  for (const sourceFps of [{num:24,den:1},{num:25,den:1},{num:30000,den:1001}]) for (const rate of [.5,1,2]) {
    const source=`<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-offset="0.137" data-playback-rate="${rate}" data-has-audio="false"></video></main>`;
    const cut=1/(30*rate);
    const read=(html:string,id="v")=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const before=read(source), trimmed=read(trimClipStart(source,{clipId:"v",start:cut})), divided=read(splitClip(source,{clipId:"v",at:cut,newId:"v2"}),"v2");
    const frame=(clip:typeof before,n:number)=>{const plan=planVideoFrames(clip,fps,n,n+1,0,undefined,sourceFps);return plan.seekFrame+plan.requested[0]!.raw;};
    for(let n=Math.ceil(cut*30-1e-9);n<60;n++) { assert.equal(frame(trimmed,n),frame(before,n),`aparo ${sourceFps.num}/${sourceFps.den} ${rate} ${n}`); assert.equal(frame(divided,n),frame(before,n),`divisão ${sourceFps.num}/${sourceFps.den} ${rate} ${n}`); }
  }
});

test("estabilização ancora aparos e não altera duração idêntica em voz", () => {
  const source='<main data-composition-id="c" data-fps="24" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="2" data-video-stabilize="60"></video></main>';
  const trimmed=trimClipStart(source,{clipId:"v",start:.25});
  const clip=loadComposition(trimmed).clips[0]!;
  assert.equal(clip.fadeDuration,2);assert.equal(clip.fadeElapsed,.25);
  const shorter=applyStudioClipPatch(trimmed,{clipId:"v",attributes:{"data-duration":"1"}});
  assert.equal(loadComposition(shorter).clips[0]!.fadeDuration,2);
  assert.throws(()=>applyStudioClipPatch(shorter,{clipId:"v",attributes:{"data-duration":"1.76"}}),{code:"E_TRIM_UNSUPPORTED"});
  const voice=source.replace('data-video-stabilize="60"','data-video-stabilize="60" data-audio-role="voice"');
  assert.equal(applyStudioClipPatch(voice,{clipId:"v",attributes:{"data-duration":"2"}}),voice);
  const volume=applyStudioClipPatch(voice,{clipId:"v",attributes:{"data-duration":"2","data-volume":"0.5"}});
  assert.equal(loadComposition(volume).clips[0]!.volume,.5);
  const voiceTrim=trimClipStart(voice,{clipId:"v",start:.25});
  assert.equal(loadComposition(voiceTrim).clips[0]!.fadeDuration,2);
});

test("EDT-142 reverte a janela inteira e conserva seus limites em aparo, divisão e pausa", () => {
  const source = '<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-start="0" data-duration="2" data-offset="1" data-playback-rate="2" data-ff-link-group="take"></video><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="2" data-offset="2" data-playback-rate="2" data-ff-link-group="take"></audio></main>';
  const reversed = setPlaybackDirection(source, "a", true);
  const clip = (html: string, id: string) => loadComposition(html).clips.find(value => value.id === id)!;
  assert.equal(clip(reversed, "v").reversePlayback, true);
  assert.equal(clip(reversed, "a").reversePlayback, true);
  assert.equal(setPlaybackDirection(reversed, "v", false), source);
  assert.throws(() => setPlaybackDirection(source.replace('src="a.wav" data-start="0" data-duration="2"', 'src="a.wav" data-start="0" data-duration="3"'), "v", true),
    { code: "E_MEDIA_REVERSE_INVALID" });
  const split = splitLinkedClips(reversed, { groupId: "take", at: 1, newGroupId: "second", newIds: { v: "vr", a: "ar" } });
  assert.deepEqual(["v", "a", "vr", "ar"].map(id => clip(split, id).offset), [3, 4, 1, 2]);
  assert.equal(clip(trimClipStart(reversed, { clipId: "v", start: 1 }), "v").offset, 1);
  let cursor = 0;
  const held = insertFreezeFrame(reversed, "v", 30, 15, () => "hold" + ++cursor);
  assert.equal(clip(held.source, held.freezeId).offset, 2.966667);
  assert.equal(clip(held.source, held.freezeId).reversePlayback, undefined);
  assert.equal(clip(held.source, held.resumeId).reversePlayback, true);
  assert.equal(clip(held.source, held.resumeId).offset, 1);
});

test("EDT-142 planeja janela física ascendente para amostras invertidas esparsas", () => {
  const plan = planVideoFrames({ start: 0, offset: 0.5, duration: 2, playbackRate: 2, reversePlayback: true }, { num: 30, den: 1 }, 1, 4, 0);
  assert.deepEqual(plan.reverseWindow, { first: 15, last: 134, low: 128, high: 133 });
  assert.deepEqual(plan.requested, [{ raw: 2, output: 0 }, { raw: 4, output: 1 }, { raw: 6, output: 2 }]);
  assert.equal(reverseWindowFrames(256, 256), 48);
  assert.equal(reverseWindowFrames(3840, 2160), 2);
});

test("EDT-142 amostra a curva de velocidade em FPS fracionário na ordem da timeline", () => {
  const timing = {
    start: 0, offset: 0.5, duration: 1, playbackRate: 1,
    speedCurve: { elapsed: 0, points: [{ time: 0, rate: 0.5 }, { time: 1, rate: 2.5 }] },
  };
  const fps = { num: 30000, den: 1001 };
  const forward = planVideoFrames(timing, fps, 0, 11, 0);
  assert.deepEqual(forward, {
    seekFrame: 15, sourceEnd: 24,
    requested: [0, 2, 4, 5, 6, 7, 8, 9, 10].map((output, raw) => ({ raw, output })),
  });
  const reverse = planVideoFrames({ ...timing, reversePlayback: true }, fps, 0, 11, 0);
  assert.deepEqual(reverse.requested, forward.requested);
  assert.deepEqual(reverse.reverseWindow, { first: 15, last: 59, low: 51, high: 60 });
  assert.deepEqual(planVideoFrames(timing, fps, 27, 30, 0).requested,
    [{ raw: 37, output: 0 }, { raw: 40, output: 1 }, { raw: 42, output: 2 }]);
});

test("EDT-142 divisão e aparo conservam a fase dos quadros da curva nos dois sentidos", () => {
  const fps = { num: 24_000, den: 1001 };
  const cut = 33 * fps.den / fps.num;
  const initial = '<main data-composition-id="x" data-duration="4" data-fps="24000/1001"><video data-clip-id="v" data-duration="4" data-offset="0.35" data-speed-curve=\'{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}\' src="x.mp4"></video></main>';
  for (const reverse of [false, true]) {
    const source = reverse ? setPlaybackDirection(initial, "v", true) : initial;
    const split = splitClip(source, { clipId: "v", at: cut, newId: "next" });
    const trimmed = trimClipStart(source, { clipId: "v", start: cut });
    const read = (html: string, id: string) => {
      const comp = loadComposition(html);
      assert.equal(comp.ok, true, JSON.stringify(comp.diagnostics));
      const c = comp.clips.find(clip => clip.id === id)!;
      return { ...c, start: c.start!, duration: c.end! - c.start! };
    };
    const original = read(source, "v"), head = read(split, "v"), tail = read(split, "next"), trim = read(trimmed, "v");
    const sample = (timing: typeof original, frame: number) => {
      const plan = planVideoFrames(timing, fps, frame, frame + 1, 0);
      const raw = plan.requested[0]!.raw;
      return plan.reverseWindow ? plan.reverseWindow.last - raw : plan.seekFrame + raw;
    };
    for (let frame = 0; frame < 94; frame++) {
      assert.equal(sample(frame < 33 ? head : tail, frame), sample(original, frame), `divisão ${frame} ${reverse}`);
      if (frame >= 33) assert.equal(sample(trim, frame), sample(original, frame), `aparo ${frame} ${reverse}`);
    }
    let nextId = 0;
    const freeze = insertFreezeFrame(source, "v", 33, 12, () => `freeze-${++nextId}`);
    const still = read(freeze.source, freeze.freezeId);
    assert.equal(still.freezeFrame, true);
    assert.equal(still.speedCurve, undefined);
    assert.equal(sample(still, 33), sample(original, 33), `congelamento ${reverse}`);
    assert.equal(sample(read(freeze.source, freeze.resumeId), 45), sample(original, 33), `retomada ${reverse}`);
  }
});

test("EDT-142 congela em um quadro silencioso e retoma áudio e vídeo vinculados no offset anterior", () => {
  const source = `<main data-composition-id="c" data-duration="6" data-fps="30" data-ff-markers="0.5,1,3" data-ff-frame-range='{"in":15,"out":120}'><video data-clip-id="v" src="v.mp4" data-ff-link-group="g" data-start="0" data-duration="3" data-offset="1" data-playback-rate="2" data-has-audio="false"></video><audio data-clip-id="a" src="a.wav" data-ff-link-group="g" data-start="0" data-duration="3" data-offset="2" data-playback-rate="2"></audio><div data-clip-id="cue" data-start="v + 0.25" data-duration="1">Depois</div></main>`;
  let n = 0;
  const frozen = insertFreezeFrame(source, "v", 30, 15, () => "f" + ++n);
  const after = loadComposition(frozen.source);
  assert.equal(after.ok, true);
  assert.deepEqual(after.duration, { kind: "authored", seconds: 6.5 });
  assert.deepEqual(readCompositionFrameRange(frozen.source), { in: 15, out: 135 });
  assert.deepEqual(readCompositionMarkers(frozen.source), [0.5, 1.5, 3.5]);
  const at = (id: string) => after.clips.find(clip => clip.id === id)!;
  const hold = at(frozen.freezeId);
  assert.deepEqual([hold.start, hold.end, hold.offset, hold.freezeFrame, hold.hasAudio], [1, 1.5, 3, true, false]);
  const resume = at(frozen.resumeId);
  assert.deepEqual([resume.start, resume.end, resume.offset, resume.playbackRate], [1.5, 3.5, 3, 2]);
  const links = clipLinkGroups(frozen.source);
  assert.equal(links.get(frozen.freezeId), undefined);
  const resumedAudio = after.clips.find(clip => clip.tag === "audio" && links.get(clip.id) === links.get(resume.id))!;
  assert.deepEqual([resumedAudio.start, resumedAudio.end, resumedAudio.offset], [1.5, 3.5, 4]);
  assert.equal(at("cue").start, 3.75);
  assert.deepEqual(planVideoFrames({ start: 1, offset: 3, duration: 0.5, playbackRate: 2, freezeFrame: true },
    { num: 30, den: 1 }, 36, 44, 0), { seekFrame: 90, sourceEnd: 91, requested: [{ raw: 0, output: 0 }] });
});

test("EDT-142 pausa no primeiro quadro conserva mídia em FPS fracionário", () => {
  const source = '<main data-composition-id="c" data-fps="30000/1001" data-duration="2"><video data-clip-id="v" src="v.mp4" data-start="0" data-duration="2"></video></main>';
  const changed = insertFreezeFrame(source, "v", 0, 1, () => "hold");
  assert.equal(changed.resumeId, "v");
  const clips = loadComposition(changed.source).clips;
  assert.ok(Math.abs(clips.find(clip => clip.id === "v")!.start! - 1001 / 30000) < 1e-6);
  assert.equal(clips.find(clip => clip.id === "hold")?.hasAudio, false);
});

test("EDT-142 dividir ou aparar uma pausa mantém o mesmo quadro da fonte", () => {
  const source = '<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-start="1" data-duration="2" data-offset="0.55" data-freeze-frame="true"></video></main>';
  const split = splitClip(source, { clipId: "v", at: 2, newId: "b" });
  assert.deepEqual(loadComposition(split).clips.map(clip => [clip.offset, clip.freezeFrame, clip.hasAudio]),
    [[0.55, true, false], [0.55, true, false]]);
  const trimmed = trimClipStart(source, { clipId: "v", start: 2 });
  assert.equal(loadComposition(trimmed).clips[0]?.offset, 0.55);
});

test("metades com fade editam volume sem alterar a outra metade e mantêm trilha visual", () => {
  const source = `<main data-composition-id="c" data-duration="4"><video data-clip-id="a" src="a.mp4" data-duration="4" data-fade-in="2" data-keyframes='[{"time":0,"x":0,"volume":0.2},{"time":1,"x":10,"volume":0.4},{"time":1.5,"volume":0.5},{"time":4,"x":40,"volume":1}]'></video></main>`;
  const split = splitClip(source, {clipId:"a", at:1, newId:"b"});
  for (const [clipId, time] of [["a", 1], ["b", 0]] as const) {
    const requests: KeyframeRequest[] = [
      {clipId, op:"add", time:0.25, prop:"volume", value:0.5},
      {clipId, op:"edit", time, prop:"volume", value:0.8},
      {clipId, op:"move", time, to:0.75, track:"volume"},
      {clipId, op:"remove", time, prop:"volume"},
      {clipId, op:"remove", time, track:"volume"},
    ];
    const sibling = clipId === "a" ? "b" : "a";
    for (const request of requests) {
      const changed = editKeyframes(split, request);
      assert.notEqual(changed, split);
      assert.deepEqual(loadComposition(changed).clips.find(c => c.id === sibling)!.keyframes, loadComposition(split).clips.find(c => c.id === sibling)!.keyframes);
    }
    assert.notEqual(editKeyframes(split, {clipId, op:"edit", time, prop:"x", value:12}), split);
    assert.notEqual(editKeyframes(split, {clipId, op:"move", time, to:0.5, track:"visual"}), split);
    assert.notEqual(editKeyframes(split, {clipId, op:"remove", time, prop:"x"}), split);
    assert.notEqual(editKeyframes(split, {clipId, op:"add", time:0.5, prop:"opacity", value:0.5}), split);
  }
  assert.notEqual(editKeyframes(split, {clipId:"b", op:"move", time:0.5, to:1}), split);
  assert.notEqual(editKeyframes(split, {clipId:"b", op:"remove", time:0.5}), split);
});

const SOURCE = `<!doctype html>
<html><body>
  <!-- comentário que precisa sobreviver -->
  <div data-composition-id="main" data-root="true" data-duration="4">
    <div data-clip-id="a" data-start="0" data-duration="1" class="clip">olá</div>
    <div data-clip-id="b" data-start="a" data-duration="2" class="clip"><b>negrito</b></div>
  </div>
</body></html>`;

test("troca atributo existente sem re-serializar o arquivo", () => {
  const out = applyPatches(SOURCE, [{ clipId: "a", attributes: { "data-duration": "2.5" } }]);
  assert.ok(out.includes("<!-- comentário que precisa sobreviver -->"), "comentário preservado");
  assert.ok(out.includes('data-duration="2.5"'), "valor novo aplicado");
  assert.ok(out.includes('data-start="0"'));
  const composition = loadComposition(out);
  assert.equal(composition.ok, true);
  assert.deepEqual(composition.duration, { kind: "authored", seconds: 4 });
});

test("cria atributo ausente e remove com null", () => {
  const added = applyPatches(SOURCE, [{ clipId: "a", attributes: { "data-audio-role": "voice" } }]);
  assert.ok(added.includes('data-audio-role="voice"'));
  assert.equal(loadComposition(added).ok, true);

  const removed = applyPatches(SOURCE, [{ clipId: "a", attributes: { class: null } }]);
  const lineOfA = /<div [^>]*data-clip-id="a"[^>]*>/.exec(removed)?.[0] ?? "";
  assert.ok(!lineOfA.includes("class="), `classe deveria sair do clip a: ${lineOfA}`);
  assert.ok(/<div [^>]*data-clip-id="b"[^>]*class="clip"/.test(removed), "o outro clip mantém a classe");
  assert.equal(loadComposition(removed).ok, true);
});

test("edita texto simples e recusa elemento com marcação", () => {
  const out = applyPatches(SOURCE, [{ clipId: "a", text: "novo & melhor" }]);
  assert.ok(out.includes("novo &amp; melhor"));
  assert.equal(loadComposition(out).ok, true);

  assert.throws(
    () => applyPatches(SOURCE, [{ clipId: "b", text: "x" }]),
    (error: unknown) => error instanceof EditError && error.code === "E_TEXT_NOT_EDITABLE",
  );
});

test("clip inexistente e id duplicado falham alto", () => {
  assert.throws(
    () => applyPatches(SOURCE, [{ clipId: "zzz", text: "x" }]),
    (error: unknown) => error instanceof EditError && error.code === "E_CLIP_NOT_FOUND",
  );

  const duplicated = SOURCE.replace('data-clip-id="b"', 'data-clip-id="a"');
  assert.throws(
    () => applyPatches(duplicated, [{ clipId: "a", text: "x" }]),
    (error: unknown) => error instanceof EditError && error.code === "E_AMBIGUOUS_CLIP",
  );
});

const SPLIT_SOURCE = `<!doctype html>
<html><body>
  <div data-composition-id="main" data-root="true">
    <video data-clip-id="v" src="assets/v.mp4" data-start="1" data-duration="4" data-offset="2" data-playback-rate="2" data-fade-in="0.5" data-fade-out="0.5"></video>
    <div data-clip-id="after" data-start="v + 1" data-duration="1" class="clip">fim</div>
  </div>
</body></html>`;

test("split fora de transições preserva amostras e vizinhos", () => {
  const source = `<main data-composition-id="main" data-duration="12"><div data-clip-id="a" data-start="0" data-duration="3"></div><div data-clip-id="b" data-start="a - 1" data-duration="5" data-transition="empurrar"></div><div data-clip-id="c" data-start="b - 1" data-duration="3" data-transition="empurrar"></div><div data-clip-id="d" data-start="b + 2" data-duration="1"></div></main>`;
  const before = loadComposition(source);
  assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
  const result = splitClip(source, { clipId: "b", at: 4.5, newId: "b2" });
  const after = loadComposition(result);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const [oldId, newId, times] of [["a", "a", [2.1, 2.5, 2.9]], ["b", "b", [2.1, 2.5, 2.9]], ["b", "b2", [6.1, 6.5, 6.9]], ["c", "c", [6.1, 6.5, 6.9]]] as const) {
    const oldClip = before.clips.find(c => c.id === oldId)!;
    const newClip = after.clips.find(c => c.id === newId)!;
    for (const t of times) assert.deepEqual(sampleTracks(after.motion[newId]![0]!, t - newClip.start! + (newClip.animationElapsed ?? 0)), sampleTracks(before.motion[oldId]![0]!, t - oldClip.start! + (oldClip.animationElapsed ?? 0)));
  }
  for (const id of ["a", "c", "d"]) assert.equal(after.clips.find(c => c.id === id)!.start, before.clips.find(c => c.id === id)!.start);
  assert.match(result, /data-start="b2 - 1"/);
  for (const at of [3, 6]) assert.doesNotThrow(() => splitClip(source, {clipId:"b", at, newId:"b2"}));
  assert.doesNotThrow(() => splitClip(source, {clipId:"b", at: 6.5, newId:"b2"}));
});

test("split dentro da transição de entrada preserva curvas e parceiro", () => {
  for (const preset of ["empurrar", "dissolver", "cortina", "zoom", "iris"]) {
    const source = `<main data-composition-id="main" data-duration="10"><div data-clip-id="a" data-start="0" data-duration="3"></div><div data-clip-id="b" data-start="a - 1" data-duration="4" data-transition="${preset}"></div><div data-clip-id="c" data-start="b + 1" data-duration="1"></div></main>`;
    const before = loadComposition(source);
    assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
    const after = loadComposition(splitClip(source, { clipId: "b", at: 2.5, newId: "b2" }));
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    assert.equal(after.clips.find(clip => clip.id === "c")!.start, before.clips.find(clip => clip.id === "c")!.start);
    for (const [oldId, newId, times] of [["a", "a", [2.1, 2.4, 2.6, 2.9]], ["b", "b", [2.1, 2.4]], ["b", "b2", [2.5, 2.6, 2.9, 3.1]]] as const) {
      const oldClip = before.clips.find(clip => clip.id === oldId)!;
      const newClip = after.clips.find(clip => clip.id === newId)!;
      if (before.motion[oldId] === undefined) {
        assert.equal(after.motion[newId], undefined);
        continue;
      }
      for (const time of times) assert.deepEqual(sampleTracks(after.motion[newId]![0]!, time - newClip.start! + (newClip.animationElapsed ?? 0)), sampleTracks(before.motion[oldId]![0]!, time - oldClip.start! + (oldClip.animationElapsed ?? 0)), `${preset}, ${newId}, ${time}`);
    }
  }
});

test("split da saída preserva as transições", () => {
  for (const preset of ["dissolver", "cortina", "zoom", "iris", "empurrar"]) {
    const source = `<main data-composition-id="main" data-duration="8"><video data-clip-id="a" src="a.mp4" data-start="0" data-duration="3" data-offset="1" data-camera="aproximar amount=1.1"></video><div data-clip-id="b" data-start="a - 1" data-duration="4" data-transition="${preset}"></div><div data-clip-id="c" data-start="a + 1" data-duration="1"></div></main>`;
    const before = loadComposition(source);
    assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
    const once = splitClip(source, { clipId: "a", at: 2.5, newId: "a2" });
    const after = loadComposition(splitClip(once, { clipId: "a2", at: 2.75, newId: "a3" }));
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    for (const id of ["b", "c"]) assert.equal(after.clips.find(c => c.id === id)!.start, before.clips.find(c => c.id === id)!.start);
    for (const time of [2.1, 2.4, 2.5, 2.6, 2.75, 2.9]) {
      const part = after.clips.find(c => ["a", "a2", "a3"].includes(c.id) && c.start! <= time && time < c.end!)!;
      assert.ok(part, `${preset}, ${time}`);
      assert.ok(Math.abs(part.offset + time - part.start! - (1 + time)) < 1e-9);
      assert.deepEqual(sampleTracks(after.motion[part.id]![0]!, time - part.start! + (part.animationElapsed ?? 0)), sampleTracks(before.motion.a![0]!, time));
      assert.deepEqual(sampleTracks(after.motion.b![0]!, time - 2), sampleTracks(before.motion.b![0]!, time - 2));
    }
  }
});

test("split vinculado da saída preserva empurrar e sincronismo", () => {
  const source = `<main data-composition-id="main" data-duration="8"><video data-clip-id="a" data-ff-link-group="g" src="a.mp4" data-start="0" data-duration="3" data-offset="1"></video><audio data-clip-id="audio" data-ff-link-group="g" src="a.wav" data-start="0" data-duration="3" data-offset="1"></audio><video data-clip-id="b" src="b.mp4" data-start="a - 1" data-duration="4" data-transition="empurrar"></video></main>`;
  const before = loadComposition(source);
  const after = loadComposition(splitLinkedClips(source, { groupId: "g", at: 2.5, newGroupId: "h", newIds: { a: "a2", audio: "audio2" } }));
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const time of [2.1, 2.4, 2.5, 2.8]) {
    const part = after.clips.find(c => ["a", "a2"].includes(c.id) && c.start! <= time && time < c.end!)!;
    const audio = after.clips.find(c => ["audio", "audio2"].includes(c.id) && c.start! <= time && time < c.end!)!;
    assert.ok(Math.abs(part.offset + time - part.start! - (1 + time)) < 1e-9);
    assert.ok(Math.abs(audio.offset + time - audio.start! - (1 + time)) < 1e-9);
    assert.deepEqual(sampleTracks(after.motion[part.id]![0]!, time - part.start! + (part.animationElapsed ?? 0)), sampleTracks(before.motion.a![0]!, time));
  }
});

test("transição em partes recusa cadeia quebrada e exclusão que a invalidaria", () => {
  const source = `<main data-composition-id="main" data-duration="8"><div data-clip-id="a" data-start="0" data-duration="3"></div><div data-clip-id="b" data-start="a - 1" data-duration="4" data-transition="empurrar"></div></main>`;
  const split = splitClip(source, { clipId: "a", at: 2.5, newId: "a2" });
  assert.equal(loadComposition(split).ok, true);
  const broken = split.replace('data-start="a"', 'data-start="2.5"');
  assert.equal(loadComposition(broken).ok, false);
  assert.throws(() => deleteClip(split, { clipId: "a" }), (error: unknown) => error instanceof EditError && error.code === "E_DELETE_UNSUPPORTED");
});

test("dividir entrada e saída em qualquer ordem preserva empurrar", () => {
  const source = `<main data-composition-id="main" data-duration="8"><div data-clip-id="a" data-start="0" data-duration="3"></div><div data-clip-id="b" data-start="a - 1" data-duration="4" data-transition="empurrar"></div></main>`;
  const before = loadComposition(source);
  for (const order of [["a", "b"], ["b", "a"]] as const) {
    let edited = source;
    for (const id of order) edited = splitClip(edited, { clipId: id, at: id === "a" ? 2.75 : 2.5, newId: `${id}2` });
    const after = loadComposition(edited);
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    for (const time of [2.1, 2.4, 2.5, 2.6, 2.75, 2.9]) for (const id of ["a", "b"]) {
      const part = after.clips.find(c => (c.id === id || c.id === `${id}2`) && c.start! <= time && time < c.end!)!;
      const original = before.clips.find(c => c.id === id)!;
      assert.deepEqual(sampleTracks(after.motion[part.id]![0]!, time - part.start! + (part.animationElapsed ?? 0)), sampleTracks(before.motion[id]![0]!, time - original.start!), `${order}, ${id}, ${time}`);
    }
  }
});

test("divisões sucessivas na transição mantêm curvas e áudio vinculado", () => {
  const source = `<main data-composition-id="main" data-duration="8"><video data-clip-id="p" src="p.mp4" data-start="0" data-duration="3"></video><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="p - 1" data-duration="4" data-offset="1" data-transition="empurrar"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="2" data-duration="4" data-offset="1"></audio></main>`;
  const before = loadComposition(source);
  const once = splitLinkedClips(source, { groupId: "g", at: 2.5, newGroupId: "h", newIds: { v: "v2", a: "a2" } });
  const twice = splitLinkedClips(once, { groupId: "h", at: 2.75, newGroupId: "i", newIds: { v2: "v3", a2: "a3" } });
  const after = loadComposition(twice);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const time of [2.1, 2.4, 2.5, 2.6, 2.75, 2.9, 3.1]) {
    const video = after.clips.find(clip => ["v", "v2", "v3"].includes(clip.id) && clip.start! <= time && time < clip.end!)!;
    const audio = after.clips.find(clip => ["a", "a2", "a3"].includes(clip.id) && clip.start! <= time && time < clip.end!)!;
    assert.ok(video && audio, String(time));
    assert.ok(Math.abs(video.offset + time - video.start! - (1 + time - 2)) < 1e-9);
    assert.ok(Math.abs(audio.offset + time - audio.start! - (1 + time - 2)) < 1e-9);
    assert.deepEqual(sampleTracks(after.motion[video.id]![0]!, time - video.start! + (video.animationElapsed ?? 0)), sampleTracks(before.motion.v![0]!, time - 2));
    assert.deepEqual(sampleTracks(after.motion.p![0]!, time), sampleTracks(before.motion.p![0]!, time));
  }
});

test("split divide o clip, ajusta offset de mídia e mantém o resto da timeline", () => {
  const out = splitClip(SPLIT_SOURCE, { clipId: "v", at: 2.5, newId: "v-2" });
  const composition = loadComposition(out);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  const byId = new Map(composition.clips.map((clip) => [clip.id, clip]));
  const first = byId.get("v")!;
  const second = byId.get("v-2")!;
  assert.equal(first.start, 1);
  assert.equal(first.end, 2.5);
  assert.equal(first.fadeOut, undefined, "primeira metade perde o fade de saída");
  assert.equal(first.fadeIn, 0.5);
  assert.equal(second.start, 2.5);
  assert.equal(second.end, 5);
  assert.equal(second.fadeIn, undefined, "segunda metade perde o fade de entrada");
  assert.equal(second.fadeOut, 0.5);
  // 1,5 s de timeline a 2× = 3 s de fonte já tocados.
  assert.equal(second.offset, 5);
  assert.equal(second.mediaSrc, "assets/v.mp4");
  assert.equal(byId.get("after")!.start, 6, "quem vinha depois do clip continua no mesmo lugar");
  assert.ok(out.includes('data-start="v-2 + 1"'), "referência reescrita para a segunda metade");
});

test("split recusa corte fora do clip e clip inexistente", () => {
  assert.throws(() => splitClip(SPLIT_SOURCE, { clipId: "v", at: 1, newId: "x" }), (error: unknown) => error instanceof EditError && error.code === "E_SPLIT_OUT_OF_RANGE");
  assert.throws(() => splitClip(SPLIT_SOURCE, { clipId: "v", at: 5, newId: "x" }), (error: unknown) => error instanceof EditError && error.code === "E_SPLIT_OUT_OF_RANGE");
  assert.throws(() => splitClip(SPLIT_SOURCE, { clipId: "nada", at: 2, newId: "x" }), (error: unknown) => error instanceof EditError && error.code === "E_CLIP_NOT_FOUND");
  assert.throws(() => splitClip(SPLIT_SOURCE, { clipId: "v", at: 2, newId: "after" }), (error: unknown) => error instanceof EditError && error.code === "E_AMBIGUOUS_CLIP");
});

test("split preserva keyframes visuais e volume nas janelas e após aparo e extensão", () => {
  const source = `<!doctype html><html><body><div data-composition-id="main" data-root="true"><video data-clip-id="v" src="v.mp4" data-start="1" data-duration="4" data-offset="2" data-playback-rate="2" data-keyframes='[{"time":0,"x":0,"volume":0.2},{"time":2,"x":100,"volume":0.8},{"time":6,"x":200,"volume":1}]'></video></div></body></html>`;
  const before = loadComposition(source);
  assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
  const split = splitClip(source, { clipId: "v", at: 3, newId: "v2" });
  const check = (text: string, id: string, times: number[]) => {
    const after = loadComposition(text);
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    const clip = after.clips.find(c => c.id === id)!;
    for (const time of times) {
      assert.deepEqual(sampleTracks(after.motion[id]![0]!, time - clip.start! + (clip.animationElapsed ?? 0)), sampleTracks(before.motion.v![0]!, time - 1));
    }
    assert.deepEqual(clip.keyframes, before.clips[0]!.keyframes);
    assert.equal(clip.volumeElapsed ?? 0, clip.start! - 1);
  };
  check(split, "v", [1.5, 2.9]);
  check(split, "v2", [3.1, 4.5]);
  const trimmed = trimClipStart(split, { clipId: "v2", start: 3.5 });
  check(trimmed, "v2", [3.6, 4.5]);
  const extended = trimClipStart(trimmed, { clipId: "v2", start: 3 });
  check(extended, "v2", [3.1, 4.5]);
});

test("split preserva motion e palavras animadas em descendentes", () => {
  const source = `<main data-composition-id="main" data-duration="6"><div data-clip-id="card" data-start="1" data-duration="4"><span data-enter="subir dur=1" data-exit="apagar dur=0.5" data-keyframes='[{"time":0,"x":0},{"time":4,"x":80}]'>Título</span><p data-split="word" data-enter="surgir dur=0.5">Trabalho mais rápido</p></div></main>`;
  const before = loadComposition(source);
  assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
  const once = splitClip(source, { clipId: "card", at: 2, newId: "card2" });
  const after = loadComposition(splitClip(once, { clipId: "card2", at: 3.5, newId: "card3" }));
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const time of [1.1, 1.9, 2, 2.2, 3.4, 3.5, 4.2, 4.9]) {
    const part = after.clips.find(clip => ["card", "card2", "card3"].includes(clip.id) && clip.start! <= time && time < clip.end!)!;
    const targets = after.motion[part.id]!;
    assert.equal(targets.length, before.motion.card!.length);
    for (let i = 0; i < targets.length; i++) {
      const actual = targets[i]!, original = before.motion.card![i]!;
      const t = time - part.start! + (part.animationElapsed ?? 0);
      assert.deepEqual(sampleTracks(actual, t), sampleTracks(original, time - 1));
      assert.equal(actual.units?.length, original.units?.length);
      for (let j = 0; j < (actual.units?.length ?? 0); j++) {
        assert.deepEqual(sampleTracks({ ...actual, tracks: actual.units![j]! }, t), sampleTracks({ ...original, tracks: original.units![j]! }, time - 1));
      }
    }
  }
});

test("split de motion interno recusa ids e scripts que seriam duplicados", () => {
  for (const child of ['<span id="title" data-enter="surgir">Título</span>', '<span data-clip-id="inner" data-enter="surgir">Título</span>', '<span data-enter="surgir">Título</span><script>window.value=1</script>']) {
    const source = `<main data-composition-id="main" data-duration="4"><div data-clip-id="card" data-start="0" data-duration="4">${child}</div></main>`;
    assert.throws(() => splitClip(source, { clipId: "card", at: 1, newId: "card2" }), (error: unknown) => error instanceof EditError && error.code === "E_SPLIT_UNSUPPORTED");
  }
});

test("split preserva amostras lineares de volume no limite, aparo e extensão", () => {
  const source = `<!doctype html><main data-composition-id="c" data-duration="8"><audio data-clip-id="a" src="a.wav" data-start="1" data-duration="4" data-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
  // Oráculo independente: interpolação linear dos pontos autorais em tempo absoluto.
  const expected = (t: number) => 0.2 + (t - 1) * 0.2;
  const sample = (text: string, id: string, t: number) => {
    const result = loadComposition(text);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const clip = result.clips.find(c => c.id === id)!;
    const points = clip.keyframes!;
    const local = t - clip.start! + (clip.volumeElapsed ?? 0);
    const expression = keyframeExpression(points, clip.end! - clip.start!, clip.volumeElapsed ?? 0).expression;
    assert.ok(expression);
    // Avalia a expressão gerada com operadores independentes do interpolador do produto.
    const evaluate = new Function("t", "lt", "iff", `return ${expression.replace(/\bif\(/g, "iff(")}`);
    assert.ok(local >= 0);
    return evaluate(t - clip.start!, (a: number, b: number) => a < b, (condition: boolean, a: number, b: number) => condition ? a : b) as number;
  };
  const split = splitClip(source, {clipId: "a", at: 3, newId: "b"});
  for (const [id, t] of [["a", 1.5], ["a", 3], ["b", 3], ["b", 4.5]] as const)
    assert.ok(Math.abs(sample(split, id, t) - expected(t)) < 1e-9);
  const trimmed = trimClipStart(split, {clipId: "b", start: 3.5});
  assert.ok(Math.abs(sample(trimmed, "b", 3.75) - expected(3.75)) < 1e-9);
  const extended = trimClipStart(trimmed, {clipId: "b", start: 3});
  assert.ok(Math.abs(sample(extended, "b", 3) - expected(3)) < 1e-9);
});

test("curva longa preserva a janela original após divisão e aparo", () => {
  const points = Array.from({ length: 40 }, (_, i) => ({ time: i / 10, volume: i % 2 ? 1 : 0 }));
  const source = `<main data-composition-id="c" data-duration="8"><audio data-clip-id="a" src="a.wav" data-start="1" data-duration="4" data-offset="1" data-volume-elapsed="0.5" data-volume-keyframes='${JSON.stringify(points)}'></audio></main>`;
  const original = keyframeExpression(points, 4, 0.5);
  assert.ok(original.dropped > 0);
  // Reamostragem independente, aplicada diretamente aos pontos e às bordas da janela.
  const ordered = [{time:0.5, volume:points[5]!.volume}, ...points.filter(p => p.time > 0.5 && p.time < 4.5), {time:4.5, volume:points[39]!.volume}];
  const sampled = Array.from({length:32}, (_, i) => ordered[Math.round(i * (ordered.length - 1) / 31)]!);
  const expected = (time: number) => {
    const x = Math.max(0.5, Math.min(4.5, time + 0.5));
    const next = sampled.findIndex(p => p.time >= x);
    if (next <= 0) return sampled[0]!.volume;
    const left = sampled[next - 1]!, right = sampled[next]!;
    return left.volume + (right.volume - left.volume) * (x - left.time) / (right.time - left.time);
  };
  const evaluate = (expression: string, time: number) => new Function("t", "lt", "iff", "min", "max", `return ${expression.replace(/\bif\(/g, "iff(")}`)(time, (a: number,b: number) => a < b, (c: boolean,a: number,b: number) => c ? a : b, Math.min, Math.max) as number;
  const oldExpression = keyframeExpression(points, 2, 2.5).expression!;
  assert.ok(Array.from({length: 201}, (_, i) => i / 100).some(t => Math.abs(evaluate(oldExpression, t) - expected(t + 2)) > 1e-5), "reamostragem anterior do trecho deve divergir da curva original");
  const split = splitClip(source, { clipId: "a", at: 3, newId: "b" });
  const trimmed = trimClipStart(split, { clipId: "b", start: 3.5 });
  const extended = trimClipStart(trimmed, { clipId: "b", start: 3 });
  for (const [html, id] of [[split, "a"], [split, "b"], [trimmed, "b"], [extended, "b"]] as const) {
    const c = loadComposition(html).clips.find(c => c.id === id)!;
    assert.equal(c.volumeWindowStart, 0.5);
    assert.equal(c.volumeWindowDuration, 4);
    const expression = keyframeExpression(c.keyframes!, c.end! - c.start!, c.volumeElapsed, {start:c.volumeWindowStart!, duration:c.volumeWindowDuration!}).expression!;
    for (let i = 0; i <= 40; i++) {
      const t = (c.end! - c.start!) * i / 40;
      assert.ok(Math.abs(evaluate(expression, t) - expected(t + c.start! - 1)) < 1e-5);
    }
  }
});

test("split preserva a janela do fade em mídia com velocidade alterada", () => {
  for (const at of [1.25, 4.75]) {
    const out = splitClip(SPLIT_SOURCE, { clipId: "v", at, newId: "x" });
    const first = clipOf(out, "v"), second = clipOf(out, "x");
    assert.equal(first.fadeDuration, 4); assert.equal(second.fadeDuration, 4);
    assert.equal(second.fadeElapsed, at - 1); assert.equal(second.offset, 2 + (at - 1) * 2);
  }
  for (const at of [1.5, 4.5]) assert.doesNotThrow(() => splitClip(SPLIT_SOURCE, { clipId: "v", at, newId: "x" }));
});

test("split fracionário preserva a origem da mídia e as fases de volume e motion", () => {
  const cut = 31 * 1001 / 30000;
  const source = `<main data-composition-id="c" data-duration="4" data-fps="30000/1001"><video data-clip-id="v" src="a.mp4" data-start="0" data-duration="3" data-offset="0.4" data-enter="surgir dur=0.5" data-volume-keyframes='[{"time":0,"volume":0},{"time":3,"volume":1}]'></video></main>`;
  const split = splitClip(source, { clipId: "v", at: cut, newId: "b" });
  const second = clipOf(split, "b");
  assert.ok(Math.abs(second.start! - cut) < 1e-11, "posição da divisão");
  assert.ok(Math.abs(second.offset - (0.4 + cut)) < 1e-11, "origem da mídia");
  assert.ok(Math.abs(second.animationElapsed! - cut) < 1e-11, "fase do motion");
  assert.ok(Math.abs(second.volumeElapsed! - cut) < 1e-11, "fase da automação");
});

/* ------------------------- applyTransition (EDT-54) ------------------------- */

function clipOf(source: string, id: string) {
  const composition = loadComposition(source);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  const clip = composition.clips.find((item) => item.id === id);
  assert.ok(clip !== undefined, `clip ${id}`);
  return clip;
}

test("applyTransition em clips encostados grava data-transition e a sobreposição em data-start", () => {
  const out = applyTransition(SOURCE, { clipId: "b", preset: "dissolver", dur: 0.5 });
  assert.match(out, /data-clip-id="b"[^>]*data-start="a - 0\.5"/);
  assert.match(out, /data-transition="dissolver"/);
  assert.ok(out.includes("<!-- comentário que precisa sobreviver -->"));
  const b = clipOf(out, "b");
  assert.equal(b.start, 0.5);
  assert.equal(b.end, 2.5);
  assert.equal(clipOf(out, "a").end, 1, "A não muda");
});

test("outro dur muda só o deslocamento do data-start", () => {
  const first = applyTransition(SOURCE, { clipId: "b", preset: "dissolver", dur: 0.5 });
  const second = applyTransition(first, { clipId: "b", preset: "dissolver", dur: 0.8 });
  assert.equal(second, first.replace('data-start="a - 0.5"', 'data-start="a - 0.8"'));
  assert.ok(Math.abs((clipOf(second, "b").start ?? 0) - 0.2) < 1e-9);
});

test("trocar o preset mantém a sobreposição e aceita parâmetros do preset", () => {
  const first = applyTransition(SOURCE, { clipId: "b", preset: "dissolver", dur: 0.5 });
  const out = applyTransition(first, { clipId: "b", preset: "cortina", dur: 0.5, params: { dir: "left" } });
  assert.match(out, /data-transition="cortina dir=left"/);
  assert.match(out, /data-start="a - 0\.5"/);
  assert.equal(loadComposition(out).ok, true);
});

test("preset null volta a adjacente: data-start pelo fim de A e sem data-transition", () => {
  const first = applyTransition(SOURCE, { clipId: "b", preset: "dissolver", dur: 0.5 });
  const back = applyTransition(first, { clipId: "b", preset: null });
  assert.equal(back, SOURCE);
  assert.equal(applyTransition(SOURCE, { clipId: "b", preset: null }), SOURCE, "sem transição, nada a remover");
});

test("B com vão antes falha com E_TRANSITION_GAP", () => {
  const gap = SOURCE.replace('data-start="a" data-duration="2"', 'data-start="2" data-duration="1.5"');
  assert.throws(
    () => applyTransition(gap, { clipId: "b", preset: "dissolver", dur: 0.5 }),
    (error: unknown) => error instanceof EditError && error.code === "E_TRANSITION_GAP",
  );
  assert.throws(
    () => applyTransition(SOURCE, { clipId: "a", preset: "dissolver", dur: 0.5 }),
    (error: unknown) => error instanceof EditError && error.code === "E_TRANSITION_GAP",
    "o primeiro clip não tem A",
  );
  assert.throws(
    () => applyTransition(SOURCE, { clipId: "nao-existe", preset: "dissolver", dur: 0.5 }),
    (error: unknown) => error instanceof EditError && error.code === "E_CLIP_NOT_FOUND",
  );
});

test("A sem data-clip-id ganha um id explícito no mesmo patch e o resultado carrega", () => {
  // A sem id (o id automático `div#1` não serve em data-start); B começa em tempo absoluto.
  const anonymous = SOURCE.replace('<div data-clip-id="a" data-start="0"', '<div data-start="0"').replace(
    'data-clip-id="b" data-start="a"',
    'data-clip-id="b" data-start="1"',
  );
  const out = applyTransition(anonymous, { clipId: "b", preset: "dissolver", dur: 0.4 });
  const named = /<div data-start="0"[^>]*data-clip-id="([^"]+)"/.exec(out);
  assert.ok(named !== null, "A ganhou data-clip-id");
  assert.match(out, new RegExp(`data-start="${named[1]} - 0\\.4"`));
  assert.ok(Math.abs((clipOf(out, "b").start ?? 0) - 0.6) < 1e-9);
  assert.equal(clipOf(out, named[1]!).end, 1, "A continua onde estava");
});

test("preset que não é de transição e dur inválido falham com E_ATTRIBUTE_INVALID", () => {
  for (const request of [
    { clipId: "b", preset: "subir", dur: 0.5 },
    { clipId: "b", preset: "dissolver", dur: 0 },
    { clipId: "b", preset: "dissolver", dur: -1 },
    { clipId: "b", preset: "dissolver", dur: 0.5, params: { dir: "left=right" } },
  ]) {
    assert.throws(
      () => applyTransition(SOURCE, request),
      (error: unknown) => error instanceof EditError && error.code === "E_ATTRIBUTE_INVALID",
      JSON.stringify(request),
    );
  }
});

// ---- EDT-41: excluir clip sem mover o resto ----

const CHAIN = `<!doctype html>
<html><body>
  <!-- fica -->
  <div data-composition-id="main" data-root="true" data-duration="8">
    <div data-clip-id="a" data-start="0" data-duration="2">a</div>
    <div data-clip-id="b" data-start="a" data-duration="1">b</div>
    <div data-clip-id="c" data-start="b + 0.5" data-duration="1">c</div>
    <div data-clip-id="d" data-start="c" data-duration="1">d</div>
  </div>
</body></html>
`;

function startsOf(source: string): Record<string, number | undefined> {
  const composition = loadComposition(source);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  return Object.fromEntries(composition.clips.map((clip) => [clip.id, clip.start]));
}

/** O arquivo sem a (única) linha que contém `needle`. */
function withoutLine(source: string, needle: string): string {
  const lines = source.split(String.fromCharCode(10));
  const hit = lines.filter((line) => line.includes(needle));
  assert.equal(hit.length, 1, needle);
  return lines.filter((line) => !line.includes(needle)).join(String.fromCharCode(10));
}

function deleteError(source: string, clipId: string): EditError {
  try {
    deleteClip(source, { clipId });
  } catch (error) {
    assert.ok(error instanceof EditError, String(error));
    return error;
  }
  assert.fail("esperava EditError");
}

test("excluir b: quem começava no fim dele ganha início absoluto e nada se move", () => {
  const before = startsOf(CHAIN);
  const out = deleteClip(CHAIN, { clipId: "b" });
  const after = startsOf(out);
  assert.equal(after.b, undefined, "b saiu");
  assert.equal(after.a, before.a);
  assert.equal(after.c, before.c, "c continua no mesmo instante");
  assert.equal(after.d, before.d, "d (encadeado em c) também");
  assert.match(out, /data-clip-id="c" data-start="3.5"/);
  // Fora das linhas tocadas o arquivo é idêntico: só a linha de b sumiu e o data-start de c mudou.
  assert.equal(out, withoutLine(CHAIN, "data-clip-id=\"b\"").replace("data-start=\"b + 0.5\"", "data-start=\"3.5\""));
});

test("excluir sem referenciador só remove a linha, sem deixar vazio", () => {
  const out = deleteClip(CHAIN, { clipId: "d" });
  assert.equal(out, withoutLine(CHAIN, "data-clip-id=\"d\""));
  assert.ok(out.split(String.fromCharCode(10)).every((line) => line.trim() !== "" || line === ""), "sem linha só de espaço");
});

test("excluir o primeiro clip da cadeia dá início absoluto ao seguinte (0 + duração)", () => {
  const before = startsOf(CHAIN);
  const out = deleteClip(CHAIN, { clipId: "a" });
  const after = startsOf(out);
  assert.equal(after.b, before.b);
  assert.equal(after.c, before.c);
});

test("clip com filhos sai inteiro, e o referenciador mantém o início", () => {
  const nested = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="host" data-composition-id="card" data-start="0" data-duration="2">
    <div data-clip-id="inner" data-start="0" data-duration="1">x</div>
  </div>
  <div data-clip-id="after" data-start="host" data-duration="1">y</div>
</div>
`;
  const before = startsOf(nested);
  const out = deleteClip(nested, { clipId: "host" });
  assert.ok(!out.includes("inner") && !out.includes("host"), out);
  assert.equal(startsOf(out).after, before.after);
});

test("referência de fora para um filho do clip excluído é recusada (atravessaria escopos)", () => {
  const nested = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="host" data-composition-id="card" data-start="0" data-duration="2">
    <div data-clip-id="inner" data-start="0" data-duration="1">x</div>
  </div>
  <div data-clip-id="after" data-start="inner" data-duration="1">y</div>
</div>
`;
  const error = deleteError(nested, "host");
  assert.equal(error.code, "E_DELETE_UNSUPPORTED");
  assert.match(error.message, /after/);
});

test("referenciador dentro de sub-composição apontando para clip da raiz é recusado", () => {
  const nested = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="a" data-start="0" data-duration="2">a</div>
  <div data-clip-id="host" data-composition-id="card" data-start="0" data-duration="4">
    <div data-clip-id="inner" data-start="a" data-duration="1">x</div>
  </div>
</div>
`;
  assert.equal(deleteError(nested, "a").code, "E_DELETE_UNSUPPORTED");
});

test("excluir clip de dentro de sub-composição é E_DELETE_UNSUPPORTED com dica", () => {
  const nested = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="host" data-composition-id="card" data-start="0" data-duration="2">
    <div data-clip-id="inner" data-start="0" data-duration="1">x</div>
  </div>
</div>
`;
  const error = deleteError(nested, "inner");
  assert.equal(error.code, "E_DELETE_UNSUPPORTED");
  assert.match(error.message, /sub-composição/);
});

test("referenciador sem data-clip-id é E_DELETE_UNSUPPORTED", () => {
  const anonymous = CHAIN.replace(`<div data-clip-id="c" data-start="b + 0.5"`, `<div data-start="b + 0.5"`);
  const error = deleteError(anonymous, "b");
  assert.equal(error.code, "E_DELETE_UNSUPPORTED");
  assert.match(error.message, /data-clip-id/);
});

test("id inexistente é E_CLIP_NOT_FOUND", () => {
  assert.equal(deleteError(CHAIN, "nope").code, "E_CLIP_NOT_FOUND");
});

test("transição: excluir A tira a transição de B e B não se move; excluir B só remove B", () => {
  const withTransition = CHAIN.replace(
    `<div data-clip-id="c" data-start="b + 0.5"`,
    `<div data-clip-id="c" data-start="b - 0.5" data-transition="dissolver"`,
  );
  const before = startsOf(withTransition);
  const outA = deleteClip(withTransition, { clipId: "b" });
  assert.ok(!/data-transition/.test(outA), "a transição saiu junto com o parceiro");
  const after = startsOf(outA);
  assert.equal(after.c, before.c, "c continua no mesmo instante");
  assert.equal(loadComposition(outA).ok, true);

  const outB = deleteClip(withTransition, { clipId: "c" });
  assert.ok(!outB.includes('data-clip-id="c"'));
  assert.equal(loadComposition(outB).ok, true);
  assert.equal(startsOf(outB).d, before.d, "d referenciava c e ganhou início absoluto igual ao de antes");
});

// ---- EDT-42: aparar pela borda esquerda ----

const TRIM = `<!doctype html>
<html><body>
  <div data-composition-id="main" data-root="true" data-duration="10">
    <video data-clip-id="v" src="assets/v.mp4" data-start="1" data-duration="4" data-offset="0.5" data-playback-rate="2" data-fade-in="0.5"></video>
    <div data-clip-id="after" data-start="v" data-duration="1">fim</div>
    <div data-clip-id="a" data-start="6" data-duration="2">a</div>
    <div data-clip-id="r" data-start="a + 0.5" data-duration="1.5">r</div>
  </div>
</body></html>
`;

function clipsOf(source: string) {
  const composition = loadComposition(source);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  return new Map(composition.clips.map((clip) => [clip.id, clip]));
}

function trimError(source: string, clipId: string, start: number): EditError {
  try {
    trimClipStart(source, { clipId, start });
  } catch (error) {
    assert.ok(error instanceof EditError, String(error));
    return error;
  }
  assert.fail("esperava EditError");
}

test("aparar vídeo: início, duração e offset (× taxa) mudam e o fim fica parado", () => {
  const before = clipsOf(TRIM);
  const out = trimClipStart(TRIM, { clipId: "v", start: 2 });
  const after = clipsOf(out);
  const v = after.get("v")!;
  assert.equal(v.start, 2);
  assert.equal(v.end, before.get("v")!.end, "o fim não se move");
  assert.equal(v.end, 5);
  assert.equal(v.authoredDuration, 3);
  // 1 s de timeline a 2× = 2 s de fonte a mais: 0,5 + 2.
  assert.equal(v.offset, 2.5);
  assert.equal(v.fadeIn, .5, "fade original permanece na janela de áudio ancorada");
  assert.deepEqual([v.fadeElapsed,v.fadeDuration],[1,4]);
  assert.deepEqual(v.videoPhase,{elapsed:1,duration:4});
});

test("aparar não move ninguém: quem começa no fim do clip e quem referencia outro clip ficam onde estavam", () => {
  const before = clipsOf(TRIM);
  const after = clipsOf(trimClipStart(TRIM, { clipId: "v", start: 3 }));
  for (const id of ["after", "a", "r"]) {
    assert.equal(after.get(id)!.start, before.get(id)!.start, id);
    assert.equal(after.get(id)!.end, before.get(id)!.end, id);
  }
  // Cadeia por referência: b termina em 3, c = b + 0,5 e d = c continuam iguais.
  const chainBefore = startsOf(CHAIN);
  const chainAfter = startsOf(trimClipStart(CHAIN, { clipId: "b", start: 2.5 }));
  assert.deepEqual(chainAfter, { ...chainBefore, b: 2.5 });
});

test("aparar clip com início por referência soma o deslocamento ao offset da referência", () => {
  const out = trimClipStart(TRIM, { clipId: "r", start: 9.5 });
  assert.match(out, /data-clip-id="r" data-start="a \+ 1\.5" data-duration="0\.5"/);
  const r = clipsOf(out).get("r")!;
  assert.equal(r.start, 9.5);
  assert.equal(r.end, 10);
  // Voltando o início para antes, o deslocamento diminui e some quando zera.
  const back = trimClipStart(TRIM, { clipId: "r", start: 8 });
  assert.match(back, /data-clip-id="r" data-start="a" data-duration="2"/);
});

test("aparar para a esquerda devolve material à mídia (offset diminui) até a borda da fonte", () => {
  const source = TRIM.replace(`data-offset="0.5"`, `data-offset="1" data-has-audio="false"`).replace(` data-fade-in="0.5"`, "");
  const out = trimClipStart(source, { clipId: "v", start: 0.75 });
  const v = clipsOf(out).get("v")!;
  assert.equal(v.start, 0.75);
  assert.equal(v.end, 5);
  assert.equal(v.offset, 0.5);
  // Limite exato: 1 s de offset a 2× libera 0,5 s de timeline.
  const edge = clipsOf(trimClipStart(source, { clipId: "v", start: 0.5 })).get("v")!;
  assert.equal(edge.offset, 0);
  assert.equal(edge.end, 5);
});

test("aparar além do começo da fonte, abaixo de zero ou sem duração mínima é E_TRIM_OUT_OF_RANGE", () => {
  // offset 0,5 a 2× só libera 0,25 s antes do início atual.
  const early = trimError(TRIM.replace(` data-fade-in="0.5"`, ""), "v", 0.5);
  assert.equal(early.code, "E_TRIM_OUT_OF_RANGE");
  assert.match(early.message, /0\.75/, "diz o início mais cedo possível");
  assert.equal(trimError(TRIM, "a", -1).code, "E_TRIM_OUT_OF_RANGE");
  assert.equal(trimError(TRIM, "v", 5).code, "E_TRIM_OUT_OF_RANGE");
  assert.equal(trimError(TRIM, "v", 4.999).code, "E_TRIM_OUT_OF_RANGE");
  assert.equal(trimError(TRIM, "v", Number.NaN).code, "E_TRIM_OUT_OF_RANGE");
  // O mínimo (1/60 s) ainda passa.
  assert.equal(clipsOf(trimClipStart(TRIM, { clipId: "v", start: 5 - 1 / 60 })).get("v")!.end, 5);
});

test("aparo migra volume legado e preserva a âncora", () => {
  const source = TRIM.replace(`data-fade-in="0.5"`, `data-keyframes='[{"time":0,"volume":1}]'`);
  const out = trimClipStart(source, { clipId: "v", start: 2 });
  assert.match(out, /data-volume-elapsed="1"/);
  assert.match(out, /data-volume-keyframes/);
});

test("aparar clip aninhado, clip com filhos ou clip sem fim resolvido é E_TRIM_UNSUPPORTED", () => {
  const nested = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="host" data-composition-id="card" data-start="0" data-duration="4">
    <div data-clip-id="inner" data-start="0" data-duration="2">x</div>
  </div>
</div>
`;
  assert.equal(trimError(nested, "inner", 1).code, "E_TRIM_UNSUPPORTED");
  assert.equal(trimError(nested, "host", 1).code, "E_TRIM_UNSUPPORTED");
  const open = `<div data-composition-id="main" data-root="true" data-duration="8">
  <video data-clip-id="m" src="assets/m.mp4" data-start="1"></video>
</div>
`;
  const unresolved = trimError(open, "m", 2);
  assert.equal(unresolved.code, "E_TRIM_UNSUPPORTED");
  assert.match(unresolved.message, /data-duration/);
  assert.equal(trimError(TRIM, "nope", 2).code, "E_CLIP_NOT_FOUND");
});

test("aparar clip com motion preserva duração e âncora em cortes sucessivos", () => {
  const source = TRIM.replace(`<div data-clip-id="a" data-start="6"`, `<div data-clip-id="a" data-enter="surgir" data-start="6"`);
  const out = trimClipStart(source, { clipId: "a", start: 7 });
  assert.match(out, /data-animation-elapsed="1"/);
  assert.match(out, /data-animation-duration="2"/);
  assert.equal(clipsOf(out).get("a")!.animationElapsed, 1);
  const again = trimClipStart(out, { clipId: "a", start: 7.5 });
  assert.equal(clipsOf(again).get("a")!.animationElapsed, 1.5);
  assert.equal(trimError(again, "a", 5).code, "E_TRIM_UNSUPPORTED");
  const child = TRIM.replace(`data-duration="2">a</div>`, `data-duration="2"><span data-enter="surgir">a</span></div>`);
  assert.equal(clipsOf(trimClipStart(child, { clipId: "a", start: 7 })).get("a")!.animationElapsed, 1);
});

test("aparo mantém as trilhas e a montagem de motion nos instantes remanescentes", () => {
  const source = `<div data-composition-id="main" data-root="true" data-duration="8"><div data-clip-id="a" data-start="1" data-duration="6" data-enter="surgir dur=2" data-exit="apagar dur=2">x</div></div>`;
  const trimmed = trimClipStart(source, { clipId: "a", start: 2 });
  const before = loadComposition(source), after = loadComposition(trimmed);
  assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const time of [1, 1.5, 3, 5.9]) {
    assert.deepEqual(sampleTracks(before.motion.a![0]!, time), sampleTracks(after.motion.a![0]!, time));
  }
  const spec = (html: string, composition: typeof before) => {
    const encoded = /data-ff-motion="([^"]+)"/.exec(annotateCompiled(html, composition).html)![1]!;
    return JSON.parse(encoded.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  };
  assert.deepEqual(spec(trimmed, after), spec(source, before));
});

test("aparo preserva keyframes em descendente sem reescrever os pontos", () => {
  const source = TRIM.replace(`data-duration="2">a</div>`, `data-duration="2"><span data-keyframes='[{"time":0,"opacity":0},{"time":1,"opacity":1}]'>a</span></div>`);
  const out = trimClipStart(source, { clipId: "a", start: 7 });
  assert.ok(out.includes(`data-keyframes='[{"time":0,"opacity":0},{"time":1,"opacity":1}]'`));
  assert.equal(clipsOf(out).get("a")!.animationElapsed, 1);
});

test("aparar sem mudar nada devolve o arquivo idêntico", () => {
  assert.equal(trimClipStart(TRIM, { clipId: "v", start: 1 }), TRIM);
});

// ---- EDT-75: ids hifenizados (clip-N) nas edições que escrevem referência sem deslocamento ----

test("split de clip-3 com referenciador de deslocamento 0 mantém a composição válida e o referenciador parado", () => {
  const source = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="clip-3" data-start="0" data-duration="4">x</div>
  <div data-clip-id="clip-5" data-start="clip-3" data-duration="1">y</div>
</div>
`;
  const before = startsOf(source);
  assert.equal(before["clip-5"], 4);
  const out = splitClip(source, { clipId: "clip-3", at: 2, newId: "clip-4" });
  assert.match(out, /data-clip-id="clip-5" data-start="clip-4"/);
  const after = startsOf(out);
  assert.equal(after["clip-5"], 4, "o referenciador continua no mesmo instante");
  assert.equal(after["clip-4"], 2);
});

test("aparar clip com data-start=\"clip-1 + 1\" até deslocamento 0 grava clip-1 e o fim fica parado", () => {
  const source = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="clip-1" data-start="0" data-duration="2">a</div>
  <div data-clip-id="clip-2" data-start="clip-1 + 1" data-duration="2">b</div>
</div>
`;
  const out = trimClipStart(source, { clipId: "clip-2", start: 2 });
  assert.match(out, /data-clip-id="clip-2" data-start="clip-1" data-duration="3"/);
  const clip = clipsOf(out).get("clip-2")!;
  assert.equal(clip.start, 2);
  assert.equal(clip.end, 5);
});

// ---- EDT-43: copiar, colar e duplicar ----

const DUP = `<!doctype html>
<html><body>
  <div data-composition-id="main" data-root="true" data-duration="10">
    <div data-clip-id="t" data-start="1" data-duration="2" data-enter="surgir">título</div>
    <div data-clip-id="u" data-start="t" data-duration="1">u</div>
  </div>
</body></html>
`;

function duplicateError(source: string, clipId: string, at: number, newId = "clip-9"): EditError {
  try {
    duplicateClip(source, { clipId, at, newId });
  } catch (error) {
    assert.ok(error instanceof EditError, String(error));
    return error;
  }
  assert.fail("era para falhar");
}

test("duplicar insere a cópia logo depois do original, com início absoluto e sem tocar no resto", () => {
  const { source, warnings } = duplicateClip(DUP, { clipId: "t", at: 3, newId: "clip-9" });
  assert.deepEqual(warnings, []);
  const original = `    <div data-clip-id="t" data-start="1" data-duration="2" data-enter="surgir">título</div>\n`;
  const copy = `    <div data-clip-id="clip-9" data-start="3" data-duration="2" data-enter="surgir">título</div>\n`;
  assert.ok(source.includes(original + copy), source);
  assert.equal(source.replace(copy, ""), DUP, "fora da cópia o arquivo é idêntico");
  const clips = clipsOf(source);
  assert.equal(clips.get("clip-9")!.start, 3);
  assert.equal(clips.get("clip-9")!.end, 5);
  assert.equal(clips.get("t")!.start, 1);
  assert.equal(clips.get("u")!.start, 3, "quem referenciava o original continua onde estava");
});

const GROUP = `<div data-composition-id="main" data-root="true" data-duration="12">
  <div data-clip-id="a" data-start="0" data-duration="1">a</div>
  <div data-clip-id="g" data-composition-id="card" data-start="a" data-duration="4">
    <div data-clip-id="g1" data-start="0" data-duration="1">um</div>
    <div data-clip-id="g2" data-start="g1 + 0.5" data-duration="1">dois</div>
    <div data-clip-id="g3" data-start="a" data-duration="1">fora</div>
  </div>
</div>
`;

test("container: ids internos viram <novo>-<antigo>, referências internas seguem e as externas ficam", () => {
  const { source } = duplicateClip(GROUP, { clipId: "g", at: 6, newId: "clip-9" });
  assert.match(source, /data-clip-id="clip-9" data-composition-id="card" data-start="6" data-duration="4"/);
  assert.match(source, /data-clip-id="clip-9-g1" data-start="0"/);
  assert.match(source, /data-clip-id="clip-9-g2" data-start="clip-9-g1 \+ 0.5"/);
  assert.match(source, /data-clip-id="clip-9-g3" data-start="a"/, "referência para fora da cópia não muda");
  const composition = loadComposition(source);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  const copy = composition.clips.find((clip) => clip.id === "clip-9")!;
  const [g1, g2] = copy.children;
  assert.equal(g1!.id, "clip-9-g1");
  assert.equal(g2!.start, g1!.end! + 0.5, "id hifenizado resolve pelo id exato (EDT-75)");
  assert.equal(composition.clips.find((clip) => clip.id === "g")!.start, 1, "original intacto");
});

test("referência interna sem deslocamento a um irmão com id hifenizado continua resolvendo", () => {
  const source = GROUP.replace('data-start="g1 + 0.5"', 'data-start="g1"');
  const { source: out } = duplicateClip(source, { clipId: "g", at: 6, newId: "clip-9" });
  assert.match(out, /data-clip-id="clip-9-g2" data-start="clip-9-g1"/);
  const composition = loadComposition(out);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  const [g1, g2] = composition.clips.find((clip) => clip.id === "clip-9")!.children;
  assert.equal(g2!.start, g1!.end);
});

test("transição entre dois filhos continua válida na cópia", () => {
  const source = GROUP.replace(
    'data-clip-id="g2" data-start="g1 + 0.5"',
    'data-clip-id="g2" data-start="g1 - 0.4" data-transition="dissolver"',
  );
  assert.equal(loadComposition(source).ok, true, JSON.stringify(loadComposition(source).diagnostics));
  const { source: out, warnings } = duplicateClip(source, { clipId: "g", at: 6, newId: "clip-9" });
  assert.deepEqual(warnings, []);
  assert.match(out, /data-clip-id="clip-9-g2" data-start="clip-9-g1 - 0.4" data-transition="dissolver"/);
  const composition = loadComposition(out);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
});

test("data-transition da raiz não é copiado e vira aviso", () => {
  const source = CHAIN.replace(`data-start="b + 0.5"`, `data-start="b - 0.5" data-transition="dissolver"`);
  const { source: out, warnings } = duplicateClip(source, { clipId: "c", at: 6, newId: "clip-9" });
  assert.deepEqual(warnings, ["transição não copiada"]);
  assert.ok(out.includes(`data-clip-id="clip-9" data-start="6" data-duration="1">c<`), out);
  assert.equal(out.match(/data-transition/g)?.length, 1, "só o original mantém a transição");
  assert.equal(loadComposition(out).ok, true);
  assert.equal(clipsOf(out).get("clip-9")!.start, 6);
});

test("id HTML dentro da cópia vira aviso e continua igual", () => {
  const source = DUP.replace(`data-enter="surgir">título`, `data-enter="surgir"><img id="logo" src="x.png">título`);
  const { source: out, warnings } = duplicateClip(source, { clipId: "t", at: 3, newId: "clip-9" });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /logo/);
  assert.equal(out.match(/id="logo"/g)?.length, 2);
  assert.equal(loadComposition(out).ok, true);
});

test("data-keyframes e movimento vêm junto, com os mesmos pontos", () => {
  const source = DUP.replace(
    `data-enter="surgir">título`,
    `data-enter="surgir" data-volume="0.8" data-keyframes='[{"time":0,"volume":1},{"time":1,"volume":0.2}]'>título`,
  );
  const { source: out } = duplicateClip(source, { clipId: "t", at: 5, newId: "clip-9" });
  const composition = loadComposition(out);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  const original = composition.clips.find((clip) => clip.id === "t")!;
  const copy = composition.clips.find((clip) => clip.id === "clip-9")!;
  assert.deepEqual(copy.keyframes, original.keyframes);
  assert.equal(copy.volume, 0.8);
  assert.ok(out.includes(`data-clip-id="clip-9" data-start="5" data-duration="2" data-enter="surgir"`));
});

test("clip aninhado é E_COPY_UNSUPPORTED; clip inexistente é E_CLIP_NOT_FOUND", () => {
  assert.equal(duplicateError(GROUP, "g1", 6).code, "E_COPY_UNSUPPORTED");
  assert.equal(duplicateError(GROUP, "nada", 6).code, "E_CLIP_NOT_FOUND");
});

test("início negativo ou não finito é E_COPY_OUT_OF_RANGE", () => {
  assert.equal(duplicateError(DUP, "t", -1).code, "E_COPY_OUT_OF_RANGE");
  assert.equal(duplicateError(DUP, "t", Number.NaN).code, "E_COPY_OUT_OF_RANGE");
  assert.equal(duplicateError(DUP, "t", Number.POSITIVE_INFINITY).code, "E_COPY_OUT_OF_RANGE");
});

test("id novo já existente (da raiz ou de um descendente) é E_AMBIGUOUS_CLIP", () => {
  assert.equal(duplicateError(DUP, "t", 3, "u").code, "E_AMBIGUOUS_CLIP");
  const clash = GROUP.replace("</div>\n</div>\n", `</div>\n  <div data-clip-id="clip-9-g1" data-start="0" data-duration="1">z</div>\n</div>\n`);
  assert.equal(duplicateError(clash, "g", 6, "clip-9").code, "E_AMBIGUOUS_CLIP");
});

test("sub-composição por arquivo: a cópia leva a referência, não o outro arquivo", () => {
  const source = `<div data-composition-id="main" data-root="true" data-duration="8">
  <div data-clip-id="sub" data-composition-src="parts/card.html" data-start="0" data-duration="3"></div>
</div>
`;
  const { source: out } = duplicateClip(source, { clipId: "sub", at: 3, newId: "clip-9" });
  assert.equal(out.match(/data-composition-src="parts\/card.html"/g)?.length, 2);
  assert.match(out, /data-clip-id="clip-9" data-composition-src="parts\/card.html" data-start="3" data-duration="3"/);
});

// EDT-84: edição da raiz (duração, largura, altura, fps) preservando o resto do arquivo.
test("editComposition troca data-duration e preserva comentário e formatação", () => {
  const out = editComposition(SOURCE, { duration: 68 });
  assert.ok(out.includes('data-duration="68"'), "duração nova na raiz");
  assert.ok(out.includes("<!-- comentário que precisa sobreviver -->"), "comentário preservado");
  assert.equal(
    out.replace('data-duration="68"', 'data-duration="4"'),
    SOURCE,
    "só o atributo da raiz muda; os clips ficam byte a byte iguais",
  );
  const c = loadComposition(out);
  assert.equal(c.ok, true);
  assert.deepEqual(c.duration, { kind: "authored", seconds: 68 });
});

test("editComposition com duration null REMOVE o atributo e a duração passa a ser derivada", () => {
  const out = editComposition(SOURCE, { duration: null });
  const rootTag = /<div [^>]*data-root="true"[^>]*>/.exec(out)?.[0] ?? "";
  assert.ok(rootTag.length > 0, "raiz ainda existe");
  assert.ok(!rootTag.includes("data-duration"), `data-duration deveria sair da raiz: ${rootTag}`);
  assert.ok(out.includes('data-clip-id="a" data-start="0" data-duration="1"'), "clips intactos");
  const c = loadComposition(out);
  assert.equal(c.ok, true);
  assert.deepEqual(c.duration, { kind: "derived", seconds: 3 });
});

test("editComposition cria largura, altura e fps ausentes e troca os existentes", () => {
  const added = editComposition(SOURCE, { width: 1280, height: 720, fps: "30000/1001" });
  assert.ok(added.includes('data-width="1280"'));
  assert.ok(added.includes('data-height="720"'));
  assert.ok(added.includes('data-fps="30000/1001"'));
  assert.equal(loadComposition(added).ok, true);

  const changed = editComposition(added, { width: 1920, height: 1080, fps: "60" });
  assert.ok(changed.includes('data-width="1920"') && !changed.includes('data-width="1280"'));
  assert.ok(changed.includes('data-height="1080"') && !changed.includes('data-height="720"'));
  assert.ok(changed.includes('data-fps="60"') && !changed.includes("30000/1001"));
  assert.equal(loadComposition(changed).ok, true);
});

test("editComposition recusa patch vazio, número inválido e fps vazio com E_ATTRIBUTE_INVALID", () => {
  const codeOf = (patch: Parameters<typeof editComposition>[1]): string | undefined => {
    try {
      editComposition(SOURCE, patch);
    } catch (error) {
      assert.ok(error instanceof EditError, "erro tipado");
      return error.code;
    }
    return undefined;
  };
  assert.equal(codeOf({}), "E_ATTRIBUTE_INVALID");
  assert.equal(codeOf({ duration: Number.NaN }), "E_ATTRIBUTE_INVALID");
  assert.equal(codeOf({ width: Number.POSITIVE_INFINITY }), "E_ATTRIBUTE_INVALID");
  assert.equal(codeOf({ fps: "" }), "E_ATTRIBUTE_INVALID");
});

test("editComposition sem raiz falha com E_CLIP_NOT_FOUND", () => {
  assert.throws(
    () => editComposition("<!doctype html><html><body><p>nada</p></body></html>", { duration: 3 }),
    (error: unknown) => error instanceof EditError && error.code === "E_CLIP_NOT_FOUND",
  );
});


test("aparo preserva fades de áudio ou recusa trechos sem equivalência", () => {
  const source = TRIM.replace('data-fade-in="0.5"', 'data-fade-in="0.5" data-fade-out="1"');
  for (const start of [1.25, 4.5]) {
    const anchored = clipsOf(trimClipStart(source, { clipId: "v", start })).get("v")!;
    assert.equal(anchored.fadeDuration, 4); assert.equal(anchored.fadeElapsed, start - 1);
    assert.equal(anchored.offset, 0.5 + 2 * (start - 1));
  }
  assert.throws(() => trimClipStart(source, { clipId: "v", start: 0.9 }), (e: unknown) => e instanceof EditError && e.code === "E_TRIM_UNSUPPORTED");
  const clip = clipsOf(trimClipStart(source, { clipId: "v", start: 2 })).get("v")!;
  assert.equal(clip.fadeIn, .5);
  assert.deepEqual([clip.fadeElapsed,clip.fadeDuration],[1,4]);
  assert.equal(clip.fadeOut, 1);
});

test("primeiro aparo dentro de fade cria janela recuperável e recusa casos não comprovados", () => {
  const source = '<main data-composition-id="c" data-duration="5"><audio data-clip-id="a" src="a.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-fade-in="1" data-fade-out="1"></audio></main>';
  for (const start of [0.75, 3.75]) {
    const cut = trimClipStart(source, {clipId:"a", start});
    const clip = clipsOf(cut).get("a")!;
    assert.equal(clip.fadeDuration, 4); assert.equal(clip.fadeElapsed, start - .5);
    assert.equal(clip.fadeIn, 1); assert.equal(clip.fadeOut, 1); assert.equal(clip.offset, start);
    const restored = clipsOf(trimClipStart(cut, {clipId:"a", start:.5})).get("a")!;
    assert.equal(restored.fadeElapsed, 0); assert.equal(restored.offset, .5);
  }
  for (const addition of ['data-audio-role="voice"', 'data-volume-extension-keyframes=\'[{"time":0,"volume":1}]\'']) {
    assert.throws(() => trimClipStart(source.replace('data-start="0.5"', `data-start="0.5" ${addition}`), {clipId:"a", start:.75}), {code:"E_TRIM_UNSUPPORTED"}, addition);
  }
});

test("aparo invertido em fade preserva quadros, offset e retorno da borda", () => {
  const fps={num:30,den:1};
  for(const speed of [`data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}'`]){
    const source=`<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-start="0" data-duration="4" data-offset="0.5" data-playback-reverse="true" ${speed} data-fade-in="1" data-fade-out="1"></video></main>`;
    const cut=trimClipStart(source,{clipId:"v",start:.25});
    const read=(html:string)=>{const c=clipsOf(html).get("v")!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const a=read(source),b=read(cut);
    assert.deepEqual([b.fadeDuration,b.fadeElapsed,b.offset],[4,.25,.5]);
    for(let frame=8;frame<120;frame++){
      const sample=(timing:typeof a)=>{const plan=planVideoFrames(timing,fps,frame,frame+1,0);return plan.reverseWindow!.last-plan.requested[0]!.raw;};
      assert.equal(sample(b),sample(a),`quadro ${frame}, ${speed}`);
    }
    const restored=read(trimClipStart(cut,{clipId:"v",start:0}));
    assert.deepEqual([restored.fadeElapsed,restored.offset],[0,.5]);
  }
  const constant='<main data-composition-id="c" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="4" data-offset="0.5" data-playback-reverse="true" data-playback-rate="1.5" data-fade-in="1"></video></main>';
  assert.deepEqual(clipsOf(trimClipStart(constant,{clipId:"v",start:.25})).get("v")!.videoPhase,{elapsed:.25,duration:4});
  assert.deepEqual(clipsOf(trimClipStart(constant,{clipId:"v",start:.4})).get("v")!.videoPhase,{elapsed:.4,duration:4});
});

test("aparo invertido sem fade preserva fase fracionária e mantém fase alinhada", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-start="0" data-duration="4" data-offset="0.5" data-playback-reverse="true" data-playback-rate="1.5"></video></main>';
  const cut=trimClipStart(source,{clipId:"v",start:.25});
  const read=(html:string)=>{const c=clipsOf(html).get("v")!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const a=read(source),b=read(cut),fps={num:30,den:1};
  assert.deepEqual(b.videoPhase,{elapsed:.25,duration:4});
  assert.equal(b.speedCurve,undefined);
  for(let frame=8;frame<120;frame++){
    const sample=(timing:typeof a)=>{const plan=planVideoFrames(timing,fps,frame,frame+1,0);return plan.reverseWindow!.last-plan.requested[0]!.raw;};
    assert.equal(sample(b),sample(a),`quadro ${frame}`);
  }
  const second=trimClipStart(cut,{clipId:"v",start:.5});
  assert.deepEqual(read(second).videoPhase,{elapsed:.5,duration:4});
  const restored=trimClipStart(second,{clipId:"v",start:0});
  assert.equal(read(restored).videoPhase,undefined);
  assert.doesNotThrow(()=>setPlaybackDirection(restored,"v",false));
  assert.doesNotThrow(()=>splitClip(restored,{clipId:"v",at:1,newId:"v2"}));
  for(let frame=0;frame<120;frame++){
    const sample=(timing:typeof a)=>{const plan=planVideoFrames(timing,fps,frame,frame+1,0);return plan.reverseWindow!.last-plan.requested[0]!.raw;};
    assert.equal(sample(read(restored)),sample(a),`restauração quadro ${frame}`);
  }
  assert.doesNotThrow(()=>splitClip(cut,{clipId:"v",at:1,newId:"v2"}));
  assert.throws(()=>setPlaybackDirection(cut,"v",false),{code:"E_MEDIA_REVERSE_INVALID"});
  assert.throws(()=>setSpeedCurve(cut,"v",[{time:0,rate:1},{time:3.75,rate:2}]),{code:"E_MEDIA_SPEED_CURVE_INVALID"});
  assert.throws(()=>applyStudioClipPatch(cut,{clipId:"v",attributes:{"data-playback-rate":"2"}}),{code:"E_TRIM_UNSUPPORTED"});
  const aligned=trimClipStart(source,{clipId:"v",start:1});
  assert.deepEqual(read(aligned).videoPhase,{elapsed:1,duration:4},"o FPS da fonte pode ser diferente do FPS da composição");
  assert.doesNotThrow(()=>splitClip(aligned,{clipId:"v",at:2,newId:"v2"}));
});

test("fase visual preserva quadros em velocidades e FPS fracionários", () => {
  for(const fps of [{num:24,den:1},{num:30,den:1},{num:24000,den:1001},{num:30000,den:1001}]) for(const rate of [.5,1,1.5,2]) for(const duration of [2,2.03,4.1]) for(const start of [.2,.25,.4]){
    const source=`<main data-composition-id="c" data-fps="${fps.num}/${fps.den}" data-duration="5"><video data-clip-id="v" src="v.mp4" data-duration="${duration}" data-offset=".5" data-playback-reverse="true" data-playback-rate="${rate}"></video></main>`;
    const read=(html:string)=>{const c=clipsOf(html).get("v")!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const original=read(source),cutSource=trimClipStart(source,{clipId:"v",start}),cut=read(cutSource);
    const restored=read(trimClipStart(cutSource,{clipId:"v",start:0}));
    assert.equal(restored.videoPhase,undefined,`fase residual: ${fps.num}/${fps.den}, taxa ${rate}, duração ${duration}, aparo ${start}`);
    for(let frame=0;frame<Math.floor(duration*fps.num/fps.den);frame++){
      const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
      assert.equal(sample(restored),sample(original),`restauração: ${fps.num}/${fps.den}, taxa ${rate}, duração ${duration}, aparo ${start}, quadro ${frame}`);
    }
    for(let frame=Math.ceil(start*fps.num/fps.den);frame<Math.floor(duration*fps.num/fps.den);frame++){
      const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
      assert.equal(sample(cut),sample(original),`${fps.num}/${fps.den}, taxa ${rate}, duração ${duration}, aparo ${start}, quadro ${frame}`);
    }
  }
});

test("vídeo normal preserva a fase visual ao aparar e dividir em velocidades fracionárias", () => {
  for (const fps of [{num:24,den:1},{num:30000,den:1001}]) for (const rate of [.5,1,1.5,2]) for (const start of [.2,.25,.4,.5]) {
    const source=`<main data-composition-id="c" data-fps="${fps.num}/${fps.den}" data-duration="3"><video data-clip-id="v" src="v.mp4" data-duration="3" data-offset=".137" data-playback-rate="${rate}"></video></main>`;
    const read=(html:string,id="v")=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const original=read(source),trimmed=read(trimClipStart(source,{clipId:"v",start})),second=read(splitClip(source,{clipId:"v",at:start,newId:"v2"}),"v2");
    for(let frame=Math.ceil(start*fps.num/fps.den);frame<Math.floor(3*fps.num/fps.den);frame++) {
      const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.seekFrame+p.requested[0]!.raw;};
      assert.equal(sample(trimmed),sample(original),`aparo ${fps.num}/${fps.den} ${rate} ${start} quadro ${frame}`);
      assert.equal(sample(second),sample(original),`divisão ${fps.num}/${fps.den} ${rate} ${start} quadro ${frame}`);
    }
  }
});

test("denoise preserva a fase visual ao aparar e dividir em velocidades fracionárias", () => {
  for (const fps of [{num:24,den:1},{num:30000,den:1001}]) for (const rate of [.5,1,1.5,2]) for (const start of [.2,.25,.4,.5]) {
    const source=`<main data-composition-id="c" data-fps="${fps.num}/${fps.den}" data-duration="3"><video data-clip-id="v" src="v.mp4" data-duration="3" data-offset=".137" data-video-denoise="4" data-playback-rate="${rate}"></video></main>`;
    const read=(html:string,id="v")=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const original=read(source),trimmed=read(trimClipStart(source,{clipId:"v",start})),second=read(splitClip(source,{clipId:"v",at:start,newId:"v2"}),"v2");
    for(let frame=Math.ceil(start*fps.num/fps.den);frame<Math.floor(3*fps.num/fps.den);frame++) {
      const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.seekFrame+p.requested[0]!.raw;};
      assert.equal(sample(trimmed),sample(original),`aparo ${fps.num}/${fps.den} ${rate} ${start} quadro ${frame}`);
      assert.equal(sample(second),sample(original),`divisão ${fps.num}/${fps.den} ${rate} ${start} quadro ${frame}`);
    }
  }
});

test("desligar denoise preserva a fase após aparo e divisão", () => {
  const fps={num:30000,den:1001};
  const source='<main data-composition-id="c" data-fps="30000/1001" data-duration="3"><video data-clip-id="v" src="v.mp4" data-duration="3" data-offset=".137" data-video-denoise="4" data-playback-rate="1.5"></video></main>';
  const read=(html:string,id="v")=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const original=read(source), trimmed=trimClipStart(source,{clipId:"v",start:0.5});
  const disabledTrim=applyStudioClipPatch(trimmed,{clipId:"v",attributes:{"data-video-denoise":"0"}});
  const split=splitClip(source,{clipId:"v",at:0.5,newId:"v2"});
  const disabledSplit=applyStudioClipPatch(split,{clipId:"v2",attributes:{"data-video-denoise":"0"}});
  assert.ok(read(disabledTrim).videoPhase); assert.ok(read(disabledSplit,"v2").videoPhase);
  for(let frame=Math.ceil(.5*fps.num/fps.den);frame<Math.floor(3*fps.num/fps.den);frame++) {
    const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.seekFrame+p.requested[0]!.raw;};
    assert.equal(sample(read(disabledTrim)),sample(original)); assert.equal(sample(read(disabledSplit,"v2")),sample(original));
  }
  const restored=read(trimClipStart(disabledTrim,{clipId:"v",start:0}));
  assert.equal(restored.videoPhase,undefined);
});

test("estabilização preserva a fase visual ao aparar e dividir em velocidades fracionárias", () => {
  for (const fps of [{num:24,den:1},{num:30000,den:1001}]) for (const rate of [.5,1,1.5,2]) for (const start of [.2,.25,.4]) {
    const source=`<main data-composition-id="c" data-fps="${fps.num}/${fps.den}" data-duration="3"><video data-clip-id="v" src="v.mp4" data-duration="3" data-offset=".137" data-video-stabilize="50" data-playback-rate="${rate}"></video></main>`;
    const read=(html:string,id="v")=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const original=read(source),trimmed=read(trimClipStart(source,{clipId:"v",start}));
    const split=splitClip(source,{clipId:"v",at:start,newId:"v2"}),second=read(split,"v2");
    for(let frame=Math.ceil(start*fps.num/fps.den);frame<Math.floor(3*fps.num/fps.den);frame++) {
      const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.seekFrame+p.requested[0]!.raw;};
      assert.equal(sample(trimmed),sample(original),`aparo ${fps.num}/${fps.den} ${rate} ${start} quadro ${frame}`);
      assert.equal(sample(second),sample(original),`divisão ${fps.num}/${fps.den} ${rate} ${start} quadro ${frame}`);
    }
  }
});

test("desligar estabilização mantém fase em aparo, divisão e congelamento", () => {
  const fps={num:30,den:1};
  const source='<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="3" data-offset=".137" data-video-stabilize="50" data-playback-rate="1.5"></video></main>';
  const cut=trimClipStart(source,{clipId:"v",start:.25});
  const disabled=applyStudioClipPatch(cut,{clipId:"v",attributes:{"data-video-stabilize":null}});
  assert.equal(loadComposition(disabled).ok,true);
  const twice=trimClipStart(disabled,{clipId:"v",start:.4});
  const split=splitClip(twice,{clipId:"v",at:1,newId:"v2"});
  const read=(html:string,id="v")=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const original=read(source), second=read(split,"v2");
  const sample=(timing:typeof original,frame:number)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.seekFrame+p.requested[0]!.raw;};
  for(let frame=30;frame<89;frame++) assert.equal(sample(second,frame),sample(original,frame));
  let id=0;const frozen=insertFreezeFrame(disabled,"v",30,15,()=>`hold${++id}`);
  assert.ok(Math.abs(read(frozen.source,frozen.freezeId).offset-sample(original,30)/30)<.000001);
});

test("fase visual só aceita janela válida em vídeo sem congelamento ou curva", () => {
  const base='<main data-composition-id="c" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="3" data-playback-reverse="true" data-video-phase-elapsed="1" data-video-phase-duration="4"></video></main>';
  assert.deepEqual(clipsOf(base).get("v")!.videoPhase,{elapsed:1,duration:4});
  assert.equal(loadComposition(base.replace('data-playback-reverse="true"','')).ok,true);
  for(const source of [base.replace('data-video-phase-elapsed="1"','data-video-phase-elapsed="-1"'),base.replace('data-video-phase-duration="4"','data-video-phase-duration="3"'),base.replace('data-playback-reverse="true"','data-freeze-frame="true"'),base.replace('data-video-phase-duration="4"',''),base.replace('data-playback-reverse="true"',`data-playback-reverse="true" data-speed-curve='{"points":[{"time":0,"rate":1},{"time":4,"rate":1}]}'`)]) {
    assert.equal(loadComposition(source).ok,false,source);
  }
});

test("borda final de vídeo invertido com fase preserva quadros e permite restauração", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="4" data-offset=".5" data-playback-reverse="true" data-playback-rate="1.5"></video></main>';
  const cut=trimClipStart(source,{clipId:"v",start:.25});
  const shortened=applyStudioClipPatch(cut,{clipId:"v",attributes:{"data-duration":"2.5"}});
  const read=(html:string)=>{const c=clipsOf(html).get("v")!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const original=read(source),changed=read(shortened),fps={num:30,den:1};
  assert.equal(changed.offset,2.375);
  for(let frame=8;frame<82;frame++){
    const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
    assert.equal(sample(changed),sample(original),`quadro ${frame}`);
  }
  const restored=applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"3.75"}});
  assert.equal(read(restored).offset,.5);
  assert.throws(()=>applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"4"}}),{code:"E_TRIM_UNSUPPORTED"});
});

test("primeiro aparo final invertido em curva preserva quadros e permite restaurar", () => {
  const source=`<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="4" data-offset=".5" data-playback-reverse="true" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-in="1" data-fade-out="1"></video></main>`;
  const shortened=applyStudioClipPatch(source,{clipId:"v",attributes:{"data-duration":"3.25"}});
  const read=(html:string)=>{const c=clipsOf(html).get("v")!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const before=read(source),after=read(shortened),fps={num:30,den:1};
  assert.deepEqual([after.offset,after.fadeElapsed,after.fadeDuration],[2.234375,0,4]);
  for(let frame=0;frame<97;frame++){
    const sample=(timing:typeof before)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
    assert.equal(sample(after),sample(before),`quadro ${frame}`);
  }
  const restored=read(applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"4"}}));
  assert.deepEqual([restored.end,restored.offset],[4,.5]);
  assert.throws(()=>applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"4.1"}}),{code:"E_TRIM_UNSUPPORTED"});
  const left=trimClipStart(source,{clipId:"v",start:.5});
  const both=applyStudioClipPatch(left,{clipId:"v",attributes:{"data-duration":"2.75"}});
  const leftClip=read(left),bothClip=read(both);
  for(let frame=15;frame<97;frame++){
    const sample=(timing:typeof before)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
    assert.equal(sample(bothClip),sample(leftClip),`duas bordas, quadro ${frame}`);
  }
  const bothRestored=read(applyStudioClipPatch(both,{clipId:"v",attributes:{"data-duration":"3.5"}}));
  assert.deepEqual([bothRestored.end,bothRestored.offset],[leftClip.end,leftClip.offset]);
});

test("primeiro aparo final invertido constante conserva quadros e áudio", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="4" data-offset=".5" data-playback-reverse="true" data-playback-rate="1.5" data-fade-in="1" data-fade-out="1"></video></main>';
  const shortened=applyStudioClipPatch(source,{clipId:"v",attributes:{"data-duration":"3.25"}});
  const read=(html:string)=>{const c=clipsOf(html).get("v")!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const before=read(source),after=read(shortened),fps={num:30,den:1};
  assert.deepEqual([after.offset,after.fadeElapsed,after.fadeDuration,after.videoPhase],[1.625,0,4,{elapsed:0,duration:4}]);
  for(let frame=0;frame<97;frame++){
    const sample=(timing:typeof before)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
    assert.equal(sample(after),sample(before),`quadro ${frame}`);
  }
  const restored=read(applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"4"}}));
  assert.deepEqual([restored.end,restored.offset],[4,.5]);
});

test("borda final de vídeo interpolado mantém a janela original", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-playback-rate="0.5" data-frame-interpolation="medium"></video></main>';
  const trimmed=trimClipStart(source,{clipId:"v",start:.25});
  const shortened=applyStudioClipPatch(trimmed,{clipId:"v",attributes:{"data-duration":"1.25"}});
  const clip=clipsOf(shortened).get("v")!;
  assert.deepEqual([clip.start,clip.end,clip.offset,clip.fadeElapsed,clip.fadeDuration],[.25,1.5,.125,.25,2]);
  const restored=applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"1.75"}});
  assert.equal(clipsOf(restored).get("v")!.end,2);
  assert.throws(()=>applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"1.8"}}),{code:"E_TRIM_UNSUPPORTED"});
});

test("borda final interpolada preserva fades ancorados", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-playback-rate="0.5" data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1"></video></main>';
  const trimmed=trimClipStart(source,{clipId:"v",start:.25});
  const shortened=applyStudioClipPatch(trimmed,{clipId:"v",attributes:{"data-duration":"1.25"}});
  const c=clipsOf(shortened).get("v")!;
  assert.deepEqual([c.fadeIn,c.fadeOut,c.fadeElapsed,c.fadeDuration],[1,1,.25,2]);
  const restored=applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"1.75"}});
  assert.equal(clipsOf(restored).get("v")!.end,2);
});

test("aparo inicial interpolado invertido preserva janela e permite restauração", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-playback-rate="0.5" data-playback-reverse="true" data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1"></video></main>';
  const first=trimClipStart(source,{clipId:"v",start:.25});
  const next=trimClipStart(first,{clipId:"v",start:.5});
  const c=clipsOf(next).get("v")!;
  assert.deepEqual([c.start,c.end,c.offset,c.fadeElapsed,c.fadeDuration,c.videoPhase],[.5,2,0,.5,2,undefined]);
  const restored=clipsOf(trimClipStart(next,{clipId:"v",start:0})).get("v")!;
  assert.deepEqual([restored.start,restored.end,restored.offset,restored.fadeElapsed],[0,2,0,0]);
  const shifted=source.replace('data-duration="2" data-playback-rate','data-start="0.5" data-duration="2" data-playback-rate');
  assert.throws(()=>trimClipStart(shifted,{clipId:"v",start:.25}),{code:"E_TRIM_UNSUPPORTED"});
});

test("borda final interpolada invertida preserva janela e offset", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-playback-rate="0.5" data-playback-reverse="true" data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1"></video></main>';
  const trimmed=trimClipStart(source,{clipId:"v",start:.25});
  const shortened=applyStudioClipPatch(trimmed,{clipId:"v",attributes:{"data-duration":"1.25"}});
  const c=clipsOf(shortened).get("v")!;
  assert.deepEqual([c.start,c.end,c.offset,c.fadeElapsed,c.fadeDuration],[.25,1.5,.25,.25,2]);
  const restored=clipsOf(applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"1.75"}})).get("v")!;
  assert.deepEqual([restored.end,restored.offset],[2,0]);
  assert.throws(()=>applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"1.8"}}),{code:"E_TRIM_UNSUPPORTED"});
});

test("primeiro aparo final interpolado invertido ancora a janela original", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-playback-rate="0.5" data-playback-reverse="true" data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1"></video></main>';
  const shortened=applyStudioClipPatch(source,{clipId:"v",attributes:{"data-duration":"1.5"}});
  const c=clipsOf(shortened).get("v")!;
  assert.deepEqual([c.start,c.end,c.offset,c.fadeElapsed,c.fadeDuration],[0,1.5,.25,0,2]);
  const restored=clipsOf(applyStudioClipPatch(shortened,{clipId:"v",attributes:{"data-duration":"2"}})).get("v")!;
  assert.deepEqual([restored.end,restored.offset],[2,0]);
  assert.throws(()=>applyStudioClipPatch(source,{clipId:"v",attributes:{"data-duration":"1.5","data-offset":"0"}}),{code:"E_TRIM_UNSUPPORTED"});
});

test("divisão interpolada invertida preserva janela nas duas metades", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-playback-rate="0.5" data-playback-reverse="true" data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1"></video></main>';
  for(const initial of [source,trimClipStart(source,{clipId:"v",start:.25})]){
    const divided=splitClip(initial,{clipId:"v",at:.8,newId:"v2"});
    const a=clipsOf(divided).get("v")!,b=clipsOf(divided).get("v2")!;
    assert.deepEqual([a.end,a.offset,a.fadeDuration,b.start,b.offset,b.fadeElapsed,b.fadeDuration],[.8,.6,2,.8,0,.8,2]);
  }
});

test("divisão de vídeo invertido sem fase preserva emendas alinhadas e fracionárias", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="4" data-offset=".5" data-playback-reverse="true" data-playback-rate="1.5"></video></main>';
  const read=(html:string,id:string)=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const original=read(source,"v"),fps={num:30,den:1};
  for(const at of [.25,25/30,1]){
  const result=splitClip(source,{clipId:"v",at,newId:"v2"});
  for(let frame=0;frame<120;frame++){
    const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
    assert.equal(sample(read(result,frame/30<at?"v":"v2")),sample(original),`corte ${at}, quadro ${frame}`);
  }
  if(at===.25) assert.deepEqual([read(result,"v").fadeDuration,read(result,"v2").fadeDuration],[4,4]);
  }
});

test("divisão fracionária conserva fase visual nas duas metades", () => {
  const source='<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="4" data-offset=".5" data-playback-reverse="true" data-playback-rate="1.5"></video></main>';
  const trimmed=trimClipStart(source,{clipId:"v",start:.25});
  const divided=splitClip(trimmed,{clipId:"v",at:1.1,newId:"v2"});
  const read=(html:string,id:string)=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
  const original=read(source,"v"),fps={num:30,den:1};
  for(let frame=8;frame<120;frame++){
    const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
    assert.equal(sample(read(divided,frame<33?"v":"v2")),sample(original),`quadro ${frame}`);
  }
  assert.equal(read(divided,"v").fadeDuration,4);
  assert.equal(read(divided,"v2").fadeDuration,4);
});

test("divisão direta invertida conserva quadros em diferentes taxas e durações", () => {
  for(const fps of [{num:24,den:1},{num:30,den:1},{num:24000,den:1001},{num:30000,den:1001}]) for(const rate of [.5,1,1.5,2]) for(const duration of [2.03,4.1]) for(const at of [.8,1.1,25*fps.den/fps.num]){
    const source=`<main data-composition-id="c" data-fps="${fps.num}/${fps.den}" data-duration="5"><video data-clip-id="v" src="v.mp4" data-duration="${duration}" data-offset=".5" data-playback-reverse="true" data-playback-rate="${rate}"></video></main>`;
    const divided=splitClip(source,{clipId:"v",at,newId:"v2"});
    const read=(html:string,id:string)=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const original=read(source,"v"),second=read(divided,"v2");
    for(let frame=0;frame<Math.floor(duration*fps.num/fps.den);frame++){
      const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
      assert.equal(sample(read(divided,frame*fps.den/fps.num+1e-12<second.start?"v":"v2")),sample(original),`${fps.num}/${fps.den}, ${rate}x, duração ${duration}, corte ${at}, quadro ${frame}`);
    }
  }
});

test("divisão com fase preserva quadros em diferentes taxas e durações", () => {
  for(const fps of [{num:24,den:1},{num:30,den:1},{num:24000,den:1001},{num:30000,den:1001}]) for(const rate of [.5,1,1.5,2]) for(const duration of [2.03,4.1]) for(const splitAt of [.8,1.1]){
    const source=`<main data-composition-id="c" data-fps="${fps.num}/${fps.den}" data-duration="5"><video data-clip-id="v" src="v.mp4" data-duration="${duration}" data-offset=".5" data-playback-reverse="true" data-playback-rate="${rate}"></video></main>`;
    const trimmed=trimClipStart(source,{clipId:"v",start:.23});
    const divided=splitClip(trimmed,{clipId:"v",at:splitAt,newId:"v2"});
    const read=(html:string,id:string)=>{const c=clipsOf(html).get(id)!;return {...c,start:c.start!,duration:c.end!-c.start!};};
    const original=read(source,"v");
    for(let frame=Math.ceil(.23*fps.num/fps.den);frame<Math.floor(duration*fps.num/fps.den);frame++){
      const sample=(timing:typeof original)=>{const p=planVideoFrames(timing,fps,frame,frame+1,0);return p.reverseWindow!.last-p.requested[0]!.raw;};
      assert.equal(sample(read(divided,frame*fps.den/fps.num<splitAt?"v":"v2")),sample(original),`${fps.num}/${fps.den}, ${rate}x, duração ${duration}, corte ${splitAt}, quadro ${frame}`);
    }
  }
});

test("aparo em curva dentro do fade mantém curva, offset e restauração", () => {
  const source = `<main data-composition-id="c" data-duration="5"><audio data-clip-id="a" src="a.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-in="1" data-fade-out="1"></audio></main>`;
  const cut=trimClipStart(source,{clipId:"a",start:.75});
  const c=clipsOf(cut).get("a")!;
  assert.deepEqual([c.fadeDuration,c.fadeElapsed,c.speedCurve?.elapsed,c.offset],[4,.25,.25,.640625]);
  const restored=clipsOf(trimClipStart(cut,{clipId:"a",start:.5})).get("a")!;
  assert.deepEqual([restored.fadeElapsed,restored.speedCurve?.elapsed,restored.offset],[0,0,.5]);
});

test("aparo com motion não é bloqueado por transição entre outros clips", () => {
  const source = `<div data-composition-id="main" data-root="true" data-duration="12"><div data-clip-id="a" data-start="0" data-duration="3"></div><div data-clip-id="b" data-start="a - 0.5" data-duration="3" data-transition="empurrar"></div><div data-clip-id="c" data-start="b + 1" data-duration="3" data-enter="surgir dur=2"></div></div>`;
  const before = loadComposition(source);
  const out = trimClipStart(source, { clipId: "c", start: 7 });
  const after = loadComposition(out);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const id of ["a", "b"]) assert.deepEqual(after.motion[id], before.motion[id]);
  assert.equal(after.clips.find(c => c.id === "b")!.start, before.clips.find(c => c.id === "b")!.start);
  for (const time of [0.5, 1, 2]) assert.deepEqual(sampleTracks(after.motion.c![0]!, time), sampleTracks(before.motion.c![0]!, time));
});

test("aparo dos parceiros preserva janela, mídia e referências", () => {
  const source = `<div data-composition-id="main" data-root="true" data-duration="8"><video data-clip-id="a" src="a.mp4" data-start="0" data-duration="4" data-offset="1"></video><video data-clip-id="b" src="b.mp4" data-start="a - 1" data-duration="3" data-offset="1" data-transition="empurrar"></video><div data-clip-id="c" data-start="b" data-duration="1"></div></div>`;
  const before = loadComposition(source);
  for (const id of ["b"]) {
    const out = trimClipStart(source, { clipId: id, start: 3.5 });
    const after = loadComposition(out);
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    assert.equal(after.clips.find(c => c.id === "b")!.start, 3.5);
    assert.equal(after.clips.find(c => c.id === "b")!.offset, 1.5);
    assert.equal(after.clips.find(c => c.id === "c")!.start, 6);
    for (const partner of ["a", "b"]) {
      const oldClip = before.clips.find(c => c.id === partner)!;
      const newClip = after.clips.find(c => c.id === partner)!;
      for (const t of [3.5, 3.75, 3.99]) {
        assert.deepEqual(sampleTracks(after.motion[partner]![0]!, t - newClip.start!), sampleTracks(before.motion[partner]![0]!, t - oldClip.start!));
      }
    }
    if (id === "b") {
      const reopened = trimClipStart(out, { clipId: "b", start: 3 });
      assert.equal(clipsOf(reopened).get("b")!.offset, 1);
    } else assert.equal(trimError(out, "b", 3).code, "E_TRIM_UNSUPPORTED");
  }
  assert.equal(clipsOf(trimClipStart(source, { clipId: "a", start: 3.5 })).get("b")!.start, 3);
  assert.equal(clipsOf(trimClipStart(source, {clipId: "a", start: 2})).get("b")!.start, 3);
  assert.equal(trimError(source, "b", 4.1).code, "E_TRIM_UNSUPPORTED");
});

test("aparo da saída dentro da transição preserva curvas e posição da entrada", () => {
  for (const preset of ["empurrar", "dissolver", "cortina", "zoom", "iris"]) {
    const source = `<main data-composition-id="main" data-duration="8"><video data-clip-id="a" src="a.mp4" data-start="0" data-duration="4" data-offset="1"></video><div data-clip-id="b" data-start="a - 1" data-duration="3" data-transition="${preset}"></div></main>`;
    const before = loadComposition(source);
    const after = loadComposition(trimClipStart(source, { clipId: "a", start: 3.5 }));
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    assert.equal(after.clips.find(c => c.id === "b")!.start, 3);
    assert.equal(after.clips.find(c => c.id === "a")!.offset, 4.5);
    const trimmed = trimClipStart(source, { clipId: "a", start: 3.5 });
    assert.equal(trimClipStart(trimmed, { clipId: "a", start: 3.5 }), trimmed);
    const trimmedBoth = trimClipStart(trimmed, { clipId: "b", start: 3.25 });
    assert.equal(loadComposition(trimmedBoth).ok, true);
    assert.match(trimmedBoth, /data-transition-partner-trim-offset="0.25"/);
    const extended = trimClipStart(trimmed, { clipId: "a", start: 2.5 });
    assert.equal(loadComposition(extended).ok, true);
    assert.doesNotMatch(extended, /data-transition-partner-trim-offset/);
    assert.equal(loadComposition(trimmed.replace('data-transition-partner-trim-offset="0.5"', 'data-transition-partner-trim-offset="0.4"')).ok, false);
    for (const id of ["a", "b"]) {
      const oldClip = before.clips.find(c => c.id === id)!;
      const newClip = after.clips.find(c => c.id === id)!;
      for (const time of [3.5, 3.75, 3.99]) {
        if (!before.motion[id]) { assert.equal(after.motion[id], undefined); continue; }
        assert.deepEqual(sampleTracks(after.motion[id]![0]!, time - newClip.start! + (newClip.animationElapsed ?? 0)), sampleTracks(before.motion[id]![0]!, time - oldClip.start!), `${preset} ${id} ${time}`);
      }
    }
  }
});

test("duplicar grupo preserva âncora relativa de transição após aparo", () => {
  const source = `<main data-composition-id="main" data-duration="20"><div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="4"></div><div data-clip-id="b" data-ff-link-group="g" data-start="a - 1" data-duration="3" data-transition="empurrar"></div></main>`;
  const trimmed = trimClipStart(source, { clipId: "a", start: 3.5 });
  const copied = duplicateLinkedClips(trimmed, { groupId: "g", newGroupId: "g2", newIds: new Map([["a", "a2"], ["b", "b2"]]) }).source;
  const composition = loadComposition(copied);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  assert.equal(composition.clips.find(c => c.id === "b2")!.transitionPartnerTrimOffset, 0.5);
  assert.equal(composition.clips.find(c => c.id === "a2")!.start! - composition.clips.find(c => c.id === "b2")!.start!, 0.5);
});

test("duplicar grupo em posição explícita mantém transição e respeita duração", () => {
  const source = '<main data-composition-id="main" data-duration="10"><div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="2"></div><div data-clip-id="b" data-ff-link-group="g" data-start="a - 1" data-duration="2" data-transition="empurrar"></div></main>';
  const request = { groupId: "g", newGroupId: "g2", newIds: new Map([["a", "a2"], ["b", "b2"]]) };
  const result = loadComposition(duplicateLinkedClips(source, { ...request, at: 5 }).source);
  const a = result.clips.find(clip => clip.id === "a2")!, b = result.clips.find(clip => clip.id === "b2")!;
  assert.equal(a.start, 5); assert.equal(b.start, 6);
  assert.equal(b.startExpr.kind, "reference");
  if (b.startExpr.kind === "reference") assert.equal(b.startExpr.refId, "a2");
  assert.throws(() => duplicateLinkedClips(source, { ...request, at: -1 }), /não negativo/);
  assert.throws(() => duplicateLinkedClips(source, { ...request, at: 8 }), /duração fixa/);
});

test("divisões após aparo da saída preservam as janelas da transição", () => {
  const source = `<main data-composition-id="main" data-duration="8"><div data-clip-id="a" data-start="0" data-duration="4"></div><div data-clip-id="b" data-start="a - 1" data-duration="3" data-transition="empurrar"></div></main>`;
  const trimmed = trimClipStart(source, { clipId: "a", start: 3.5 });
  const expected = loadComposition(trimmed);
  for (const id of ["a", "b"]) {
    const at = id === "a" ? 3.75 : 3.25;
    const actual = loadComposition(splitClip(trimmed, { clipId: id, at, newId: `${id}2` }));
    assert.equal(actual.ok, true, JSON.stringify(actual.diagnostics));
    for (const time of [3.5, 3.6, 3.8, 3.95]) for (const originalId of ["a", "b"]) {
      const original = expected.clips.find(c => c.id === originalId)!;
      const part = actual.clips.find(c => (c.id === originalId || c.id === `${originalId}2`) && c.start! <= time && time < c.end!)!;
      assert.deepEqual(sampleTracks(actual.motion[part.id]![0]!, time - part.start! + (part.animationElapsed ?? 0)), sampleTracks(expected.motion[originalId]![0]!, time - original.start! + (original.animationElapsed ?? 0)), `${id} ${originalId} ${time}`);
    }
  }
});

test("edição de transição descarta referências de janela anterior", () => {
  const source = applyTransition(SOURCE, { clipId: "b", preset: "empurrar", dur: 0.5 }).replace('data-transition="empurrar"', 'data-transition="empurrar" data-transition-duration="1" data-transition-elapsed="0.25"');
  for (const preset of [null, "dissolver"] as const) {
    const out = applyTransition(source, { clipId: "b", preset, ...(preset ? { dur: 0.5 } : {}) });
    assert.doesNotMatch(out, /data-transition-(duration|elapsed)/);
    assert.equal(loadComposition(out).ok, true);
  }
});

test("aparo preserva todas as transições que referenciam o mesmo vizinho", () => {
  const source = `<div data-composition-id="main" data-root="true" data-duration="8"><div data-clip-id="a" data-start="0" data-duration="4"></div><div data-clip-id="b" data-start="a - 0.5" data-duration="2" data-transition="empurrar"></div><div data-clip-id="c" data-start="a - 1" data-duration="2" data-transition="dissolver"></div></div>`;
  assert.equal(loadComposition(source).ok, true);
  const before = loadComposition(source);
  const after = loadComposition(trimClipStart(source, { clipId: "a", start: 3.25 }));
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const id of ["a", "b", "c"]) {
    const oldClip = before.clips.find(clip => clip.id === id)!;
    const newClip = after.clips.find(clip => clip.id === id)!;
    for (const time of [3.5, 3.75, 3.9]) {
      for (let index = 0; index < (before.motion[id]?.length ?? 0); index++) {
        assert.deepEqual(sampleTracks(after.motion[id]![index]!, time - newClip.start! + (newClip.animationElapsed ?? 0)), sampleTracks(before.motion[id]![index]!, time - oldClip.start!), `${id} ${index} ${time}`);
      }
    }
  }
});

test("aparo preserva transição e automação de volume no mesmo vídeo", () => {
  const source = `<main data-composition-id="c" data-root="true" data-duration="6"><div data-clip-id="a" data-start="0" data-duration="3"></div><video data-clip-id="b" src="a.mp4" data-has-audio="true" data-start="a - 1" data-duration="3" data-transition="dissolver" data-keyframes='[{"time":0,"volume":0},{"time":2,"volume":1}]'></video></main>`;
  const result = loadComposition(trimClipStart(source, { clipId: "b", start: 2.5 }));
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const clip = result.clips.find(item => item.id === "b")!;
  assert.equal(clip.transitionElapsed, 0.5);
  assert.equal(clip.volumeElapsed, 0.5);
  assert.deepEqual(clip.keyframes, [{ time: 0, volume: 0 }, { time: 2, volume: 1 }]);
});

 test("edição recusa mudanças incompatíveis com âncora de fade", () => {
  const source = '<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="x.wav" data-duration="1" data-offset="0" data-fade-in="1" data-fade-elapsed="0" data-fade-duration="2"></audio></main>';
  for (const attributes of [{"data-duration":"3"}, {"data-offset":"1"}, {"data-playback-rate":"2"}] as Array<Record<string, string>>) {
    assert.throws(() => applyStudioClipPatch(source, {clipId:"a", attributes}), /âncora/);
  }
});

test("corte fora do fade não cria âncora desnecessária", () => {
  const source = '<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="x.wav" data-duration="4" data-fade-in="1" data-fade-out="1"></audio></main>';
  const result = splitClip(source, {clipId:'a', at:2, newId:'b'});
  assert.doesNotMatch(result, /data-fade-(elapsed|duration)/);
});

 test("patch recusa âncora de fade incompatível no estado resultante", () => {
  const anchors = {"data-fade-elapsed":"0", "data-fade-duration":"2"};
  for (const extra of [
    `data-volume-keyframes='[{"time":0,"volume":0.5}]'`,
    `data-keyframes='[{"time":0,"volume":0.5}]'`,
    `data-playback-rate="2"`,
    `data-volume-keyframes='[{"time":0,"volume":0.5}]' data-volume-window-start="0" data-volume-window-duration="1" data-volume-extension-keyframes='[{"time":2,"volume":1}]'`,
  ]) {
    const source = `<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="x.wav" data-duration="1" ${extra}></audio></main>`;
    assert.throws(() => applyStudioClipPatch(source, {clipId:"a", attributes:anchors}), /E_TRIM_UNSUPPORTED|âncora/);
  }
  const source = `<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="x.wav" data-duration="1"></audio></main>`;
  assert.throws(() => applyStudioClipPatch(source, {clipId:"a", attributes:{...anchors, "data-volume-keyframes":'[{"time":0,"volume":1}]'}}), /E_TRIM_UNSUPPORTED|âncora/);
  assert.doesNotThrow(() => applyStudioClipPatch(source, {clipId:"a", attributes:anchors}));
});

 test("patch seguro após divisão com fade e automação preserva a âncora", () => {
  const source = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="x.wav" data-duration="4" data-fade-in="2" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
  const divided = splitClip(source, {clipId:"a", at:1, newId:"b"});
  for (const attributes of [{"data-volume":"0.5"}, {"data-start":"1.5"}, {"data-muted":"true"}] as Array<Record<string, string>>) {
    const edited = applyStudioClipPatch(divided, {clipId:"b", attributes});
    assert.equal(loadComposition(edited).ok, true);
  }
  for (const key of ["data-playback-rate", "data-volume-elapsed", "data-volume-window-start", "data-volume-window-duration", "data-volume-extension-keyframes"]) {
    assert.throws(() => applyStudioClipPatch(divided, {clipId:"b", attributes:{[key]:"2"}}), /âncora/);
  }
});

test("aparo de janela de fade dividida preserva relógios e limites", () => {
  const source = `<main data-composition-id="c" data-duration="4" data-fps="30000/1001"><audio data-clip-id="a" data-start="0" data-duration="4" src="a.wav" data-fade-in="2" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
  const split = splitClip(source, {clipId:"a", at:1, newId:"b"});
  const trimmed = trimClipStart(split, {clipId:"b", start:1.5});
  const again = trimClipStart(trimmed, {clipId:"b", start:2});
  const restored = trimClipStart(again, {clipId:"b", start:1});
  const c = clipsOf(restored).get("b")!;
  assert.equal(c.fadeElapsed, 1); assert.equal(c.fadeDuration, 4);
  assert.equal(c.volumeElapsed, 1); assert.equal(c.offset, 1);
  assert.throws(() => trimClipStart(restored, {clipId:"b", start:-0.1}), (e: unknown) => e instanceof EditError && e.code === "E_TRIM_OUT_OF_RANGE");
});

test("aparo de fade ancorado mantém precisão nas bordas e na extensão", () => {
  for (const offset of [0, 0.25]) for (const start of [0.4000004999999999, 0.40000050000000004, 0.4000014999999999, 0.40000150000000004]) {
    const source = `<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="1.00000001" data-offset="${offset}" data-fade-in="1" data-fade-elapsed="0" data-fade-duration="1.00000001"></audio></main>`;
    const trimmed = trimClipStart(source, {clipId:"a", start});
    const parsed = loadComposition(trimmed);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.diagnostics));
    const c = parsed.clips[0]!;
    assert.ok(Math.abs(c.end! - 1.00000001) < 1e-9);
    assert.ok(Math.abs(c.fadeElapsed! - start) < 1e-9);
    assert.ok(Math.abs(c.offset - offset - start) < 1e-9);
    const back = loadComposition(trimClipStart(trimmed, {clipId:"a", start:0.20000050000000004}));
    assert.equal(back.ok, true, JSON.stringify(back.diagnostics));
    assert.ok(Math.abs(back.clips[0]!.end! - 1.00000001) < 1e-9);
    assert.ok(Math.abs(back.clips[0]!.offset - offset - 0.20000050000000004) < 1e-9);
  }
});

 test("fade ancorado recusa extensão real antes da origem com início positivo e referência", () => {
  for (const expression of ["2.3", "base + 0.3"]) for (const offset of [0.3, 1.25]) {
    const source = `<main data-composition-id="c" data-duration="6"><div data-clip-id="base" data-start="1" data-duration="1"></div><audio data-clip-id="a" src="a.wav" data-start="${expression}" data-duration="1" data-offset="${offset}" data-fade-in="0.5" data-fade-elapsed="0.3" data-fade-duration="1.3"></audio></main>`;
    assert.equal(trimError(source, "a", 1.9999999995).code, "E_TRIM_UNSUPPORTED");
    const edge = clipsOf(trimClipStart(source, {clipId:"a", start:2})).get("a")!;
    assert.equal(edge.fadeElapsed, 0);
    assert.ok(Math.abs(edge.offset - (offset - 0.3)) < 1e-12);
    assert.ok(Math.abs(edge.start! - 2) < 1e-12);
  }
});


test("corte vinculado após transição preserva amostras e sincronismo", () => {
  const source = `<main data-composition-id="main" data-duration="10"><video data-clip-id="p" src="p.mp4" data-start="0" data-duration="3"></video><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="p - 1" data-duration="5" data-offset="1" data-transition="empurrar"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="2" data-duration="5" data-offset="1"></audio><div data-clip-id="n" data-start="v + 1" data-duration="1"></div></main>`;
  const before = loadComposition(source);
  assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
  const result = splitLinkedClips(source, {groupId:"g", at:4, newGroupId:"h", newIds:{v:"v2", a:"a2"}});
  const after = loadComposition(result);
  assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  for (const id of ["p", "v"]) for (const t of [2.1, 2.5, 2.9]) {
    const oldClip = before.clips.find(c => c.id === id)!;
    const newClip = after.clips.find(c => c.id === id)!;
    assert.deepEqual(sampleTracks(after.motion[id]![0]!, t - newClip.start! + (newClip.animationElapsed ?? 0)), sampleTracks(before.motion[id]![0]!, t - oldClip.start! + (oldClip.animationElapsed ?? 0)));
  }
  assert.equal(after.clips.find(c => c.id === "n")!.start, before.clips.find(c => c.id === "n")!.start);
  for (const id of ["v2", "a2"]) {
    const clip = after.clips.find(c => c.id === id)!;
    assert.equal(clip.start, 4);
    assert.equal(clip.offset, 3);
  }
});

test("split preserva entrada e saída animadas em ambos os lados", () => {
  const source = `<main data-composition-id="main" data-duration="6"><div data-clip-id="v" data-start="1" data-duration="4" data-enter="surgir dur=1 curve=linear" data-exit="apagar dur=1 curve=linear">Texto</div></main>`;
  const before = loadComposition(source);
  assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
  for (const at of [1.5, 3, 4.5]) {
    const after = loadComposition(splitClip(source, { clipId: "v", at, newId: "v2" }));
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    for (const t of [1.1, 1.4, 1.6, 2.5, 3.5, 4.4, 4.6, 4.9]) {
      const part = after.clips.find(c => (c.id === "v" || c.id === "v2") && c.start! <= t && t < c.end!)!;
      assert.ok(part, `${at}, ${t}`);
      assert.equal(after.motion[part.id]!.length, before.motion.v!.length);
      for (let i = 0; i < before.motion.v!.length; i++) {
        assert.deepEqual(sampleTracks(after.motion[part.id]![i]!, t - part.start! + (part.animationElapsed ?? 0)), sampleTracks(before.motion.v![i]!, t - 1), `${at}, ${t}, ${i}`);
      }
    }
  }
});

test("split preserva ênfase e câmera durante a animação", () => {
  for (const [tag, attrs] of [["div", 'data-emphasis="pulsar amount=1.2 repeat=2"'], ["video", 'src="v.mp4" data-offset="2" data-camera="aproximar amount=1.1"']] as const) {
    const source = `<main data-composition-id="main" data-duration="6"><${tag} data-clip-id="v" data-start="1" data-duration="4" ${attrs}></${tag}></main>`;
    const before = loadComposition(source); assert.equal(before.ok, true, JSON.stringify(before.diagnostics));
    for (const at of [1.5, 3, 4.5]) {
      const after = loadComposition(splitClip(source, { clipId: "v", at, newId: "v2" }));
      assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
      for (const t of [1.1, 1.4, 1.6, 2.5, 3.5, 4.4, 4.6, 4.9]) {
        const part = after.clips.find(c => (c.id === "v" || c.id === "v2") && c.start! <= t && t < c.end!)!;
        assert.equal(after.motion[part.id]!.length, before.motion.v!.length);
        for (let i = 0; i < before.motion.v!.length; i++) assert.deepEqual(sampleTracks(after.motion[part.id]![i]!, t - part.start! + (part.animationElapsed ?? 0)), sampleTracks(before.motion.v![i]!, t - 1), `${tag}, ${at}, ${t}, ${i}`);
        if (tag === "video") assert.ok(Math.abs(part.offset + t - part.start! - (2 + t - 1)) < 1e-9);
      }
    }
  }
});

test("divisão de voz ou música com velocidade alterada mantém a janela e o offset", () => {
  for (const role of ["voice", "music"]) {
    const source = `<main data-composition-id="main" data-duration="6"><audio data-clip-id="a" data-start="0" data-duration="4" data-playback-rate="1.5" data-audio-role="${role}" src="a.wav"></audio></main>`;
    const split = splitClip(source, { clipId: "a", at: 2, newId: "b" });
    const first = clipOf(split, "a"), second = clipOf(split, "b");
    assert.equal(first.fadeDuration, 4); assert.equal(second.fadeDuration, 4);
    assert.equal(second.fadeElapsed, 2); assert.equal(second.offset, 3); assert.equal(second.playbackRate, 1.5);
    const styled = applyStudioClipPatch(split, { clipId: "b", attributes: { style: "opacity:0.8" } });
    assert.equal(clipOf(styled, "b").fadeElapsed, 2);
  }
});

test("corte fracionário com velocidade aceita arredondamento da fonte sem aceitar offset inválido", () => {
  const source = '<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="2" data-playback-rate="1.25" data-audio-role="voice"></audio></main>';
  const split = splitClip(source, { clipId: "a", at: 0.333333, newId: "b" });
  assert.equal(loadComposition(split).ok, true, JSON.stringify(loadComposition(split).diagnostics));
  assert.equal(clipOf(split, "b").offset, 0.41666625);
  const invalid = split.replace('data-offset="0.41666625"', 'data-offset="0.41"');
  assert.notEqual(invalid, split);
  assert.equal(loadComposition(invalid).ok, false);
});

test("edição de volume na metade de música preserva a outra metade e sua janela", () => {
  const source = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="a.wav" data-duration="4" data-audio-role="music" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
  const split = splitClip(source, { clipId: "a", at: 2, newId: "b" });
  const before = loadComposition(split);
  const result = editKeyframes(split, { clipId: "b", op: "add", time: 1, prop: "volume", value: 0.3 });
  const after = loadComposition(result); assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
  const aBefore = before.clips.find(c => c.id === "a")!, aAfter = after.clips.find(c => c.id === "a")!;
  const b = after.clips.find(c => c.id === "b")!;
  assert.deepEqual(aAfter.keyframes, aBefore.keyframes);
  assert.deepEqual(b.keyframes, [{ time: 0, volume: 0.2 }, { time: 3, volume: 0.3 }, { time: 4, volume: 1 }]);
  assert.equal(b.fadeElapsed, 2); assert.equal(b.fadeDuration, 4);
  for (const request of [
    { clipId: "b", op: "edit", time: 2, prop: "volume", value: 0.6 },
    { clipId: "b", op: "move", time: 2, to: 1.5, track: "volume" },
    { clipId: "b", op: "remove", time: 2, prop: "volume" },
  ] as KeyframeRequest[]) {
    const changed = loadComposition(editKeyframes(split, request));
    assert.equal(changed.ok, true, JSON.stringify(changed.diagnostics));
    assert.deepEqual(changed.clips.find(c => c.id === "a")!.keyframes, aBefore.keyframes);
  }
  const noTrack = splitClip(source.replace(` data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'`, ""), { clipId: "a", at: 2, newId: "b" });
  for (const time of [0, 1, 2]) {
    const added = loadComposition(editKeyframes(noTrack, { clipId: "b", op: "add", time, prop: "volume", value: 0.3 }));
    assert.equal(added.ok, true, JSON.stringify(added.diagnostics));
    assert.equal(added.clips.find(c => c.id === "a")!.keyframes, undefined);
    const second = added.clips.find(c => c.id === "b")!;
    assert.equal(second.keyframes?.find(p => p.time === time + 2)?.volume, 0.3);
    assert.equal(second.volumeElapsed, 2); assert.equal(second.volumeWindowStart, 0); assert.equal(second.volumeWindowDuration, 4);
  }
});
