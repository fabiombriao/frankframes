// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-137: papel e EQ após aparo preservam A001 no CEF/Vulkan", {timeout:120000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO,helper=process.env.FF_TEST_CUDA_AUDIO_EQ;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video||!helper) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE, FRANKFRAMES_ACCEPTANCE_VIDEO e FF_TEST_CUDA_AUDIO_EQ");
  const previous=process.env.FRANKFRAMES_AUDIO_EQ_CUDA;process.env.FRANKFRAMES_AUDIO_EQ_CUDA=helper;
  const dir=await tempDir(t,"ff-role-eq-real-gpu-"),entry=join(dir,"index.html"),pair=await resolveFfmpeg();
  await copyFile(video,join(dir,"source.mov"));
  execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=330:sample_rate=48000:duration=2","-y",join(dir,"music.wav")],{windowsHide:true});
  const source='<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1.5" data-audio-normalization="false"><audio data-clip-id="music" src="music.wav" data-duration="1.5" data-audio-role="music"></audio><video data-clip-id="v" src="source.mov" data-start="0" data-duration="1.5" data-offset="0.2" data-playback-rate="1.5" data-fade-in="0.5" style="position:absolute;inset:0;width:320px;height:180px;object-fit:cover"></video></main>';
  await writeFile(entry,source);
  const studio=await startStudio({entry,rememberProject:false,audioCacheDir:join(dir,"audio")});
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const edit=async(path:string,body:object)=>{const response=await post(path,body);assert.equal(response.status,200,await response.clone().text());};
  const render=async(name:string)=>{
    const output=join(dir,name),response=await post("/api/export",{output,preset:"draft",vram:true,strictVram:true,frameRange:{startFrame:18,endFrame:30}});
    assert.equal(response.status,202,await response.clone().text());const deadline=Date.now()+65000;
    for(;;){const {job}=await (await fetch(new URL("/api/export",studio.url))).json() as {job:ExportJob};
      if(job.status==="done"){assert.deepEqual([job.result?.videoRoute,job.result?.frames,job.result?.hasAudio],["cef-vulkan",12,true]);return output;}
      assert.ok(Date.now()<deadline&&(job.status==="queued"||job.status==="running"),JSON.stringify(job));await delay(150);
    }
  };
  try{
    const controls={attributes:{"data-audio-role":"voice","data-volume":"0.5","data-audio-eq":"[3,-2,4]"}};
    await edit("/api/clips/v",controls);await edit("/api/clips/v/trim",{start:.25});const first=await render("before.mp4");
    await edit("/api/undo",{});await edit("/api/undo",{});assert.equal(await readFile(entry,"utf8"),source);
    await edit("/api/clips/v/trim",{start:.25});await edit("/api/clips/v",controls);const edited=await readFile(entry,"utf8");
    const second=await render("after.mp4"),comparison=await compareA001Quality({candidate:second,comparison:first,sceneStarts:[0,6,11]},pair);
    assert.deepEqual(comparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const pcm=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000,windowsHide:true});
    const a=pcm(first),b=pcm(second);assert.ok(a.length>=36000);assert.deepEqual(b,a);
    t.diagnostic(JSON.stringify({scenes:comparison.scenes,readbackBytes:comparison.videoReadbackBytes,audioSamples:a.length/2,audioIdentical:true}));
    await edit("/api/undo",{});await edit("/api/redo",{});assert.equal(await readFile(entry,"utf8"),edited);
    await edit("/api/undo",{});await edit("/api/clips/v",{attributes:{"data-audio-role":"voice","data-volume":"0.5"}});
    const control=pcm(await render("without-eq.mp4"));assert.equal(control.length,a.length);
    let difference=0,level=0;for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=control.readInt16LE(i);difference+=Math.abs(x-y);level+=Math.abs(y);}
    t.diagnostic(JSON.stringify({eqMeanDifference:difference/(a.length/2),controlMeanSignal:level/(a.length/2)}));
    assert.ok(difference>0&&level>0,"o EQ CUDA precisa alterar o áudio audível");
  }finally{
    await studio.close();
    if(previous===undefined)delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA;else process.env.FRANKFRAMES_AUDIO_EQ_CUDA=previous;
  }
});

test("EDT-137: papel após aparo mantém mixagem com A001 no CEF/Vulkan", {timeout:120000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-role-real-gpu-"),entry=join(dir,"index.html"),pair=await resolveFfmpeg();
  await copyFile(video,join(dir,"source.mov"));
  execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=330:sample_rate=48000:duration=3","-y",join(dir,"music.wav")],{windowsHide:true});
  const source='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2" data-audio-normalization="false"><audio data-clip-id="music" src="music.wav" data-duration="2" data-audio-role="music"></audio><video data-clip-id="v" src="source.mov" data-start="0" data-duration="2" data-offset="1" data-playback-rate="1.5" style="position:absolute;inset:0;width:640px;height:360px;object-fit:cover"></video></main>';
  await writeFile(entry,source);
  const studio=await startStudio({entry,rememberProject:false,audioCacheDir:join(dir,"audio")});
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const edit=async(path:string,body:object)=>{const result=await post(path,body);assert.equal(result.status,200,await result.clone().text());};
  const render=async(name:string)=>{
    const output=join(dir,name),response=await post("/api/export",{output,preset:"draft",vram:true,strictVram:true,frameRange:{startFrame:18,endFrame:30}});
    assert.equal(response.status,202,await response.clone().text()); const deadline=Date.now()+65000;
    for(;;){const {job}=await (await fetch(new URL("/api/export",studio.url))).json() as {job:ExportJob};
      if(job.status==="done"){assert.deepEqual([job.result?.videoRoute,job.result?.frames,job.result?.hasAudio],["cef-vulkan",12,true]);return output;}
      assert.ok(Date.now()<deadline&&(job.status==="queued"||job.status==="running"),JSON.stringify(job)); await delay(150);
    }
  };
  try {
    const role={attributes:{"data-audio-role":"voice","data-volume":"0.5"}};
    await edit("/api/clips/v",role); await edit("/api/clips/v/trim",{start:.25});
    const first=await render("role-first.mp4");
    await edit("/api/undo",{}); await edit("/api/undo",{}); assert.equal(await readFile(entry,"utf8"),source);
    await edit("/api/clips/v/trim",{start:.25}); await edit("/api/clips/v",role);
    const edited=await readFile(entry,"utf8"),second=await render("role-after.mp4");
    const comparison=await compareA001Quality({candidate:second,comparison:first,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({scenes:comparison.scenes,readbackBytes:comparison.videoReadbackBytes}));
    assert.deepEqual(comparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const pcm=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000,windowsHide:true});
    const a=pcm(first),b=pcm(second); assert.ok(a.length>=36000); assert.deepEqual(b,a);
    t.diagnostic(JSON.stringify({audioSamples:a.length/2,audioIdentical:true}));
    await edit("/api/undo",{});
    await edit("/api/redo",{}); assert.equal(await readFile(entry,"utf8"),edited);
    await edit("/api/undo",{});
    // Preserva o mesmo ganho da voz, mas remove seu papel para isolar o ducking.
    await edit("/api/clips/v",{attributes:{"data-volume":"0.5"}});
    const noRole=pcm(await render("without-ducking.mp4")); assert.equal(noRole.length,a.length);
    let difference=0,level=0; for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=noRole.readInt16LE(i);difference+=Math.abs(x-y);level+=Math.abs(y);}
    t.diagnostic(JSON.stringify({duckingMeanDifference:difference/(a.length/2),referenceMeanSignal:level/(a.length/2)}));
    assert.ok(difference>0 && level>0,"a voz precisa alterar a mixagem da música");
  } finally { await studio.close(); }
});

test("EDT-121: extensão inicial preserva vídeo real e fala no CEF/Vulkan", {timeout:120000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-extend-video-gpu-"),entry=join(dir,"index.html");
  await copyFile(video,join(dir,"source.mov"));
  const positive = process.env.FRANKFRAMES_AUDIO_PHASE_TRIM === "1";
  const source=`<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-start="${positive ? 0 : .5}" data-duration="${positive ? 2 : 1.5}" data-offset="1" data-playback-rate="${positive ? 1.5 : 1}" style="position:absolute;inset:0;width:640px;height:360px;object-fit:cover"></video></main>`;
  await writeFile(entry,source);
  const studio=await startStudio({entry,rememberProject:false,audioCacheDir:join(dir,"audio")});
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string)=>{
    const output=join(dir,name),response=await post("/api/export",{output,preset:"draft",vram:true,strictVram:true,frameRange:{startFrame:18,endFrame:30}});
    assert.equal(response.status,202,await response.clone().text()); const deadline=Date.now()+65000;
    for(;;){const {job}=await (await fetch(new URL("/api/export",studio.url))).json() as {job:ExportJob};
      if(job.status==="done"){assert.deepEqual([job.result?.videoRoute,job.result?.frames,job.result?.hasAudio],["cef-vulkan",12,true]);return output;}
      assert.ok(Date.now()<deadline&&(job.status==="queued"||job.status==="running"),JSON.stringify(job)); await delay(150);
    }
  };
  try {
    const before=await render("before.mp4"), response=await post("/api/clips/v/trim",{start:.25});
    assert.equal(response.status,200,await response.clone().text());
    const edited=await readFile(entry,"utf8"), clip=loadComposition(edited).clips[0]!;
    assert.deepEqual(clip.videoPhase,positive ? {elapsed:.25,duration:2} : {elapsed:-.25,duration:1.5});
    const after=await render("after.mp4"), pair=await resolveFfmpeg();
    const compared=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({scenes:compared.scenes,readbackBytes:compared.videoReadbackBytes}));
    assert.ok(compared.scenes.every(scene=>scene.minimumFrameDb==="inf" || Number(scene.minimumFrameDb)>=32));
    const pcm=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
    const a=pcm(before),b=pcm(after);assert.equal(a.length,b.length);let difference=0,level=0;
    for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=b.readInt16LE(i);difference+=Math.abs(x-y);level+=Math.abs(x);}
    t.diagnostic(JSON.stringify({samples:a.length/2,meanDifference:difference/(a.length/2),meanSignal:level/(a.length/2)}));
    assert.ok(level>0 && difference/level<.1);
    assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post("/api/redo",{})).status,200);assert.equal(await readFile(entry,"utf8"),edited);
  } finally { await studio.close(); }
});

test("EDT-121: divisão fracionária preserva vídeo real com motion e automação no CEF/Vulkan", {timeout:120000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-split-fractional-gpu-");
  const entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mov"));
  const source=`<main data-composition-id="c" data-width="640" data-height="360" data-fps="30000/1001" data-duration="3" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-start="0" data-duration="2" data-offset="0.4" data-enter="surgir dur=0.5" data-volume-keyframes='[{"time":0,"volume":0.5},{"time":2,"volume":0.9}]' style="position:absolute;inset:0;width:640px;height:360px;object-fit:cover"></video></main>`;
  await writeFile(entry,source);
  const studio=await startStudio({entry,rememberProject:false,audioCacheDir:join(dir,"audio")});
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string)=>{
    const output=join(dir,name), response=await post("/api/export",{output,preset:"draft",vram:true,strictVram:true,frameRange:{startFrame:26,endFrame:38}});
    assert.equal(response.status,202,await response.clone().text()); const deadline=Date.now()+65000;
    for(;;){const {job}=await (await fetch(new URL("/api/export",studio.url))).json() as {job:ExportJob};
      if(job.status==="done"){assert.deepEqual([job.result?.videoRoute,job.result?.frames,job.result?.hasAudio],["cef-vulkan",12,true]);return output;}
      assert.ok(Date.now()<deadline&&(job.status==="queued"||job.status==="running"),JSON.stringify(job)); await delay(150);
    }
  };
  try {
    const before=await render("before.mp4");
    const response=await post("/api/clips/v/split",{at:31*1001/30000}); assert.equal(response.status,200,await response.clone().text());
    const after=await render("after.mp4"), pair=await resolveFfmpeg();
    const comparison=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0,5,6,11]},pair);
    t.diagnostic(JSON.stringify({scenes:comparison.scenes,readback:comparison.videoReadbackBytes}));
    assert.deepEqual(comparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf","inf"]);
    const pcm=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
    const a=pcm(before),b=pcm(after); assert.equal(a.length,b.length); let difference=0,signal=0;
    for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=b.readInt16LE(i);difference+=Math.abs(x-y);signal+=Math.abs(x);}
    t.diagnostic(JSON.stringify({samples:a.length/2,meanDifference:difference/(a.length/2),meanSignal:signal/(a.length/2)}));
    assert.ok(signal>0); assert.deepEqual(b,a,"áudio decodificado deve ser idêntico após a divisão");
    assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
  } finally { await studio.close(); }
});

for (const scenario of ["normal", "invertido", "invertido automatizado", "invertido voz automatizada", "invertido constante", "invertido constante sem fade", "invertido constante alinhado sem fade"]) test(`EDT-121: aparo preserva vídeo real ${scenario} no CEF/Vulkan`, {timeout:180000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-trim-curve-gpu-");
  const media=join(dir,"source.mov"),entry=join(dir,"index.html"); await copyFile(video,media);
  const hash=async()=>createHash("sha256").update(await readFile(media)).digest("hex"); const beforeHash=await hash();
  const constant = scenario.startsWith("invertido constante");
  const noFade = scenario.endsWith("sem fade");
  const aligned = scenario.includes("alinhado");
  const speed = constant ? 'data-playback-rate="1.5"' : `data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":2,"rate":2}]}'`;
  const automation=scenario.includes("automatizad") ? `data-volume-keyframes='[{"time":0,"volume":0.3},{"time":1,"volume":0.9},{"time":2,"volume":0.4}]' ${scenario.includes("voz") ? 'data-audio-role="voice"' : ''}` : "";
  const source=`<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-start="0" data-duration="2" ${scenario !== "normal" ? 'data-playback-reverse="true"' : ''} ${speed} ${automation} ${noFade ? '' : 'data-fade-in="1" data-fade-out="0.5"'} style="position:absolute;inset:0;width:640px;height:360px;object-fit:cover"></video></main>`;
  await writeFile(entry,source);
  const studio=await startStudio({entry,rememberProject:false,audioCacheDir:join(dir,"audio")});
  const browser=scenario === "invertido constante" ? await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox"]}) : undefined;
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string)=>{
    const output=join(dir,name),response=await post("/api/export",{output,preset:"draft",vram:true,strictVram:true,frameRange:{startFrame:18,endFrame:30}});
    assert.equal(response.status,202,await response.clone().text()); const deadline=Date.now()+65000;
    for(;;){const {job}=await (await fetch(new URL("/api/export",studio.url))).json() as {job:ExportJob};
      if(job.status==="done"){
        assert.deepEqual([job.result?.videoRoute,job.result?.frames,job.result?.hasAudio],["cef-vulkan",12,true]);
        if(process.env.FRANKFRAMES_EXPECT_SOURCE_WARNING==="1") {
          if(name==="before.mp4") assert.ok(job.warnings.some(w=>w.includes('solicita vídeo')&&w.includes('2.812')),JSON.stringify(job.warnings));
          assert.ok(job.warnings.some(w=>w.includes('solicita áudio')&&w.includes('2.812')),JSON.stringify(job.warnings));
        }
        return output;
      }
      assert.ok(Date.now()<deadline&&(job.status==="queued"||job.status==="running"),JSON.stringify(job)); await delay(150);
    }
  };
  try{
    const page=browser ? await browser.newPage() : undefined;
    const preview=async()=>{
      assert.ok(page); await page.goto(studio.url);
      const frame=await (await page.waitForSelector("#player"))!.contentFrame(); assert.ok(frame);
      await frame.waitForFunction("typeof window.__ff?.seek === 'function'");
      await frame.evaluate(async()=>{const clock=(window as any).__ff;await clock.ready;clock.stopLive();await clock.seek(600);await clock.settle();});
      const image=await frame.waitForSelector('img[data-ff-media="v"]'); assert.ok(image);
      return Buffer.from(await image.screenshot());
    };
    const previewBefore=page ? await preview() : undefined;
    const before=await render("before.mp4");
    if(scenario === "invertido constante" || scenario === "invertido" || scenario.includes("automatizad")){
      const direct=await post("/api/clips/v",{attributes:{"data-duration":"1.5"}});assert.equal(direct.status,200,await direct.clone().text());
      const shortened=await render("direct-end.mp4"),ffmpegPair=await resolveFfmpeg();
      const comparison=await compareA001Quality({candidate:shortened,comparison:before,sceneStarts:[0,6,11]},ffmpegPair);
      t.diagnostic(JSON.stringify({directEndScenes:comparison.scenes,readback:comparison.videoReadbackBytes}));
      assert.deepEqual(comparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
      const pcm=(file:string)=>execFileSync(ffmpegPair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
      const a=pcm(before),b=pcm(shortened);assert.equal(a.length,b.length);let delta=0,level=0;
      for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=b.readInt16LE(i);delta+=Math.abs(x-y);level+=Math.abs(x);}
      t.diagnostic(JSON.stringify({directEndSamples:a.length/2,meanDifference:delta/(a.length/2),meanSignal:level/(a.length/2)}));
      assert.ok(level>0 && delta/level<.10);
      assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),source);
    }
    if(scenario === "invertido constante sem fade"){
      const split=await post("/api/clips/v/split",{at:25/30}); assert.equal(split.status,200,await split.clone().text());
      const direct=await render("direct-split.mp4"),ffmpegPair=await resolveFfmpeg();
      const comparison=await compareA001Quality({candidate:direct,comparison:before,sceneStarts:[0,7,11]},ffmpegPair);
      t.diagnostic(JSON.stringify({directSplitScenes:comparison.scenes}));
      assert.ok(comparison.scenes.every(scene=>scene.minimumFrameDb==="inf" || Number(scene.minimumFrameDb)>=32));
      const decodeAudio=(file:string)=>execFileSync(ffmpegPair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
      const reference=decodeAudio(before),candidate=decodeAudio(direct); assert.equal(reference.length,candidate.length);
      let total=0,level=0; for(let i=0;i<reference.length;i+=2){const x=reference.readInt16LE(i),y=candidate.readInt16LE(i);total+=Math.abs(x-y);level+=Math.abs(x);}
      t.diagnostic(JSON.stringify({directSplitAudioSamples:reference.length/2,meanDifference:total/(reference.length/2),meanSignal:level/(reference.length/2)}));
      assert.ok(level>0 && total/level<.10);
      assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    }
    const result=await post("/api/clips/v/trim",{start:aligned ? .4 : .25}); assert.equal(result.status,200,await result.clone().text());
    const edited=await readFile(entry,"utf8"),clip=loadComposition(edited).clips.find(item=>item.id==="v")!;
    if(aligned) assert.deepEqual([clip.start,clip.end,clip.videoPhase],[.4,2,{elapsed:.4,duration:2}]);
    else assert.deepEqual([clip.start,clip.end,clip.fadeElapsed,clip.fadeDuration,clip.speedCurve?.elapsed ?? clip.videoPhase?.elapsed],[.25,2,.25,2,.25]);
    if (page) assert.deepEqual(await preview(),previewBefore);
    const after=await render("after.mp4");
    const pair=await resolveFfmpeg();
    const compared=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({frames:compared.frames,scenes:compared.scenes,audio:compared.audio,readback:compared.videoReadbackBytes}));
    assert.equal(compared.frames,12); assert.deepEqual(compared.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const decode=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
    const a=decode(before),b=decode(after); assert.equal(a.length,b.length);
    const count=a.length/2; let difference=0,signal=0;
    for(let i=0;i<count;i++){const x=a.readInt16LE(i*2),y=b.readInt16LE(i*2);difference+=Math.abs(x-y);signal+=Math.abs(x);}
    t.diagnostic(JSON.stringify({samples:count,meanDifference:difference/count,meanSignal:signal/count}));
    assert.ok(count>=18000 && signal/count>20,"áudio insuficiente ou silencioso");
    assert.ok(difference/signal<.10,`diferença relativa do AAC: ${difference/signal}`);
    if(aligned){
      const split=await post("/api/clips/v/split",{at:.8}); assert.equal(split.status,200,await split.clone().text());
      const splitOutput=await render("aligned-split.mp4");
      const comparison=await compareA001Quality({candidate:splitOutput,comparison:after,sceneStarts:[0,6,11]},pair);
      t.diagnostic(JSON.stringify({alignedSplitScenes:comparison.scenes}));
      assert.ok(comparison.scenes.every(scene=>scene.minimumFrameDb==="inf" || Number(scene.minimumFrameDb)>=32));
      const splitAudio=decode(splitOutput); assert.equal(splitAudio.length,b.length);
      let splitDifference=0; for(let i=0;i<count;i++) splitDifference+=Math.abs(splitAudio.readInt16LE(i*2)-b.readInt16LE(i*2));
      t.diagnostic(JSON.stringify({splitAudioSamples:count,meanDifference:splitDifference/count,meanSignal:signal/count}));
      assert.ok(splitDifference/signal<.10);
      assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    }
    if((noFade && !aligned) || scenario === "invertido" || scenario.includes("automatizad")){
      const endTrim=await post("/api/clips/v",{attributes:{"data-duration":"1.25"}}); assert.equal(endTrim.status,200,await endTrim.clone().text());
      const endOutput=await render("end-trim.mp4");
      const endComparison=await compareA001Quality({candidate:endOutput,comparison:after,sceneStarts:[0,6,11]},pair);
      t.diagnostic(JSON.stringify({endScenes:endComparison.scenes}));
      assert.deepEqual(endComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
      const endAudio=decode(endOutput); assert.equal(endAudio.length,b.length);
      let endDifference=0; for(let i=0;i<count;i++) endDifference+=Math.abs(endAudio.readInt16LE(i*2)-b.readInt16LE(i*2));
      t.diagnostic(JSON.stringify({endAudioSamples:count,meanDifference:endDifference/count,meanSignal:signal/count}));
      assert.ok(endDifference/signal<.10);
      assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    }
    assert.equal(await hash(),beforeHash);
    assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post("/api/redo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    if(scenario === "invertido voz automatizada"){
      const restore=await post("/api/clips/v/trim",{start:0}); assert.equal(restore.status,200,await restore.clone().text());
      const restoredOutput=await render("voice-restored.mp4");
      const restoredComparison=await compareA001Quality({candidate:restoredOutput,comparison:before,sceneStarts:[0,6,11]},pair);
      assert.deepEqual(restoredComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
      const restoredAudio=decode(restoredOutput); assert.equal(restoredAudio.length,a.length);
      let restoredDifference=0;
      for(let i=0;i<count;i++) restoredDifference+=Math.abs(a.readInt16LE(i*2)-restoredAudio.readInt16LE(i*2));
      t.diagnostic(JSON.stringify({voiceRestoredSamples:count,meanDifference:restoredDifference/count,meanSignal:signal/count}));
      assert.ok(restoredDifference/signal<.10);
      assert.equal(await hash(),beforeHash);
      assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    }
    if(scenario === "invertido constante"){
      const restore=await post("/api/clips/v/trim",{start:0}); assert.equal(restore.status,200,await restore.clone().text());
      const restored=await readFile(entry,"utf8");
      assert.equal(loadComposition(restored).clips.find(item=>item.id==="v")!.videoPhase,undefined);
      assert.deepEqual(await preview(),previewBefore);
      const restoredOutput=await render("restored.mp4");
      const restoredComparison=await compareA001Quality({candidate:restoredOutput,comparison:before,sceneStarts:[0,6,11]},pair);
      assert.deepEqual(restoredComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
      const restoredAudio=decode(restoredOutput); assert.equal(restoredAudio.length,a.length);
      let restoredDifference=0;
      for(let i=0;i<count;i++) restoredDifference+=Math.abs(a.readInt16LE(i*2)-restoredAudio.readInt16LE(i*2));
      t.diagnostic(JSON.stringify({restoredAudioSamples:count,meanDifference:restoredDifference/count,meanSignal:signal/count}));
      assert.ok(restoredDifference/signal<.10,`diferença relativa do AAC restaurado: ${restoredDifference/signal}`);
      assert.equal(await hash(),beforeHash);
      assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
      const split=await post("/api/clips/v/split",{at:.8}); assert.equal(split.status,200,await split.clone().text());
      const splitOutput=await render("fractional-split.mp4");
      const splitComparison=await compareA001Quality({candidate:splitOutput,comparison:after,sceneStarts:[0,6,11]},pair);
      t.diagnostic(JSON.stringify({fractionalSplitScenes:splitComparison.scenes}));
      assert.ok(splitComparison.scenes.every(scene=>scene.minimumFrameDb==="inf" || Number(scene.minimumFrameDb)>=32));
      const splitAudio=decode(splitOutput); assert.equal(splitAudio.length,b.length);
      let splitDifference=0; for(let i=0;i<count;i++) splitDifference+=Math.abs(splitAudio.readInt16LE(i*2)-b.readInt16LE(i*2));
      t.diagnostic(JSON.stringify({fractionalSplitAudioSamples:count,meanDifference:splitDifference/count,meanSignal:signal/count}));
      assert.ok(splitDifference/signal<.10);
      assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    }
  }finally{await browser?.close();await studio.close();}
});
