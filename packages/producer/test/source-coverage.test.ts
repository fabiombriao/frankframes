// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { prepare } from "../src/render.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { probeVideoWithAudio } from "@frankframes/engine";
import { probeAudioDuration } from "@frankframes/engine";
import { execFileSync } from "node:child_process";

test("preparo avisa áudio isolado curto inclusive na janela ancorada", async t => {
  const dir=await tempDir(t,"ff-audio-coverage-"),entry=join(dir,"index.html");
  const html='<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="1" data-offset="1" data-fade-elapsed="0.5" data-fade-duration="2.5"></audio></main>';
  await writeFile(entry,html);
  let calls=0;const early:string[]=[];
  const result=await prepare({entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeAudioDuration:async()=>{calls++;return 2.8;},onWarning:w=>early.push(w)});
  assert.equal(calls,1);assert.ok(early.some(w=>w.includes('áudio')&&w.includes('3')&&w.includes('2.8')),JSON.stringify(early));
  assert.deepEqual(result.warnings,early);
});

test("sonda real mede áudio compartilhado uma vez e avisa faixa curta", async t => {
  const dir=await tempDir(t,"ff-audio-coverage-real-"),entry=join(dir,"index.html"),pair=await resolveFfmpeg();
  execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=1","-y",join(dir,"a.wav")],{windowsHide:true});
  await writeFile(entry,'<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="2"></audio><audio data-clip-id="b" src="a.wav" data-duration="1"></audio></main>');
  let calls=0;const result=await prepare({entry,...pair,layered:true,probeAudioDuration:async(ffprobe,file,signal)=>{calls++;return probeAudioDuration(ffprobe,file,signal);}});
  assert.equal(calls,1);assert.equal(result.warnings.length,1);assert.match(result.warnings[0]!,/"a".*áudio até 2 s.*faixa tem 1 s/);
});

test("áudio com duração autoral e sonda indisponível informa incerteza", async t => {
  const dir=await tempDir(t,"ff-audio-coverage-unknown-"),entry=join(dir,"index.html");
  await writeFile(entry,'<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="1"></audio></main>');
  const result=await prepare({entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeAudioDuration:async()=>{throw new Error("falha simulada");}});
  assert.ok(result.warnings.some(w=>w.includes('Não foi possível medir')&&w.includes('"a"')));
});

test("preparo avisa quando janela de vídeo ou áudio embutido excede fonte", async t => {
  const dir=await tempDir(t,"ff-source-coverage-"),entry=join(dir,"index.html");
  const html='<main data-composition-id="c" data-width="160" data-height="90" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-playback-rate="1.5" data-playback-reverse="true"></video></main>';
  await writeFile(entry,html);
  const probe=async(_ffprobe:string,_file:string,_signal?:AbortSignal)=>({video:{duration:2.8,width:160,height:90,displayWidth:160,displayHeight:90,rotation:0,mirrored:false},hasAudio:true,audioDuration:2.7});
  const early:string[]=[];
  const prepared=await prepare({entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeVideoWithAudio:probe,onWarning:warning=>early.push(warning)});
  assert.ok(prepared.warnings.some(w=>w.includes('v')&&w.includes('vídeo')&&w.includes('2.8')),JSON.stringify(prepared.warnings));
  assert.ok(prepared.warnings.some(w=>w.includes('v')&&w.includes('áudio')&&w.includes('2.7')),JSON.stringify(prepared.warnings));
  assert.deepEqual(early,prepared.warnings);
  const enough=async()=>({video:{duration:3,width:160,height:90,displayWidth:160,displayHeight:90,rotation:0,mirrored:false},hasAudio:true,audioDuration:3});
  const exact=await prepare({entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeVideoWithAudio:enough});
  assert.deepEqual(exact.warnings,[]);
  await writeFile(entry,html.replace('data-playback-reverse="true"','data-has-audio="false" data-playback-reverse="true"'));
  const silent=await prepare({entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeVideoWithAudio:probe});
  assert.equal(silent.warnings.length,1);assert.ok(silent.warnings[0]!.includes('vídeo'));
});

test("preparo considera janela original de efeitos e áudio embutido", async t => {
  const dir=await tempDir(t,"ff-video-window-coverage-"),entry=join(dir,"index.html");
  const probe=async()=>({video:{duration:2.8,width:160,height:90,displayWidth:160,displayHeight:90,rotation:0,mirrored:false},hasAudio:true,audioDuration:2.8});
  for(const effect of ['data-video-stabilize="50"','data-frame-interpolation="medium"']){
    const interpolated=effect.includes("interpolation");
    await writeFile(entry,`<main data-composition-id="c" data-width="160" data-height="90" data-fps="30" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="1" data-offset="${interpolated?2:1}" data-playback-rate="${interpolated?.5:1}" data-fade-elapsed="0.5" data-fade-duration="2.5" ${effect}></video></main>`);
    const result=await prepare({entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeVideoWithAudio:probe});
    assert.equal(result.warnings.length,2,`${effect} ${JSON.stringify(result.warnings)}`);
    assert.ok(result.warnings.every(w=>w.includes('até 3 s')&&w.includes('2.8 s')));
  }
});

test("capa ignora avisos de áudio isolado e embutido, mas mantém os de vídeo", async t => {
  const dir=await tempDir(t,"ff-cover-coverage-"),entry=join(dir,"index.html");
  await writeFile(entry,'<main data-composition-id="c" data-width="160" data-height="90" data-fps="30" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="2"></audio><video data-clip-id="v" src="v.mp4" data-duration="2"></video></main>');
  const options={entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeAudioDuration:async()=>1,probeVideoWithAudio:async()=>({video:{duration:1,width:160,height:90,displayWidth:160,displayHeight:90,rotation:0,mirrored:false},hasAudio:true,audioDuration:1})};
  const all=await prepare(options);
  assert.equal(all.warnings.filter(w=>w.includes("áudio")).length,2);
  const cover=await prepare({...options,coverageOmitAudio:true});
  assert.equal(cover.warnings.length,1);assert.ok(cover.warnings[0]!.includes("vídeo"));
});

test("cobertura visual respeita seleção parcial e direção do vídeo", async t => {
  const dir=await tempDir(t,"ff-partial-coverage-"),entry=join(dir,"index.html");
  const probe=async()=>({video:{duration:1,width:160,height:90,displayWidth:160,displayHeight:90,rotation:0,mirrored:false},hasAudio:false});
  for(const reverse of [false,true]){
    await writeFile(entry,`<main data-composition-id="c" data-width="160" data-height="90" data-fps="30" data-duration="4"><video data-clip-id="v" src="v.mp4" data-duration="4" data-has-audio="false" ${reverse?'data-playback-reverse="true"':''}></video></main>`);
    const valid=reverse?{startFrame:90,endFrame:120}:{startFrame:0,endFrame:30};
    const invalid=reverse?{startFrame:0,endFrame:30}:{startFrame:90,endFrame:120};
    const options={entry,ffmpeg:"unused",ffprobe:"unused",layered:true,probeVideoWithAudio:probe};
    assert.deepEqual((await prepare({...options,coverageFrameRange:valid})).warnings,[]);
    assert.ok((await prepare({...options,coverageFrameRange:invalid})).warnings.some(w=>w.includes('vídeo')));
  }
});

test("cobertura rejeita intervalo fora da composição", async t => {
  const dir=await tempDir(t,"ff-coverage-range-"),entry=join(dir,"index.html");
  await writeFile(entry,'<main data-composition-id="c" data-width="160" data-height="90" data-fps="30" data-duration="1"></main>');
  const options={entry,ffmpeg:"unused",ffprobe:"unused",layered:true};
  await assert.rejects(prepare({...options,coverageFrameRange:{startFrame:-1,endFrame:1}}),{code:"E_FRAME_RANGE"});
  await assert.rejects(prepare({...options,coverageFrameRange:{startFrame:0,endFrame:31}}),{code:"E_FRAME_RANGE"});
});

test("preparo detecta fonte A001 curta com ffprobe real", async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(!video)return t.skip("defina FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-coverage-real-"),entry=join(dir,"index.html"),pair=await resolveFfmpeg();
  await writeFile(entry,'<main data-composition-id="c" data-width="160" data-height="90" data-fps="30" data-duration="2"><video data-clip-id="v" src="source.mov" data-duration="2" data-playback-rate="1.5" data-playback-reverse="true"></video></main>');
  const early:string[]=[];
  const result=await prepare({entry,...pair,layered:true,probeVideoWithAudio:async(ffprobe,_file,signal)=>probeVideoWithAudio(ffprobe,video,signal),onWarning:w=>early.push(w)});
  assert.ok(early.some(w=>w.includes("vídeo")&&w.includes("2.812")),JSON.stringify(early));
  assert.ok(early.some(w=>w.includes("áudio")&&w.includes("2.812")),JSON.stringify(early));
  assert.deepEqual(early,result.warnings);
});
