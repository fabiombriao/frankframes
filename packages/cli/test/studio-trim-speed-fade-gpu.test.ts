// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { resolveFfmpeg } from "@frankframes/producer";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

for (const reverse of [false,true]) test(`EDT-121: aparo com curva e fade preserva vídeo real ${reverse ? "invertido" : "normal"} no CEF/Vulkan`, {timeout:180000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-trim-curve-gpu-");
  const media=join(dir,"source.mov"),entry=join(dir,"index.html"); await copyFile(video,media);
  const hash=async()=>createHash("sha256").update(await readFile(media)).digest("hex"); const beforeHash=await hash();
  const source=`<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-start="0" data-duration="2" ${reverse ? 'data-playback-reverse="true"' : ''} data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":2,"rate":2}]}' data-fade-in="1" data-fade-out="0.5" style="position:absolute;inset:0;width:640px;height:360px;object-fit:cover"></video></main>`;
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
  try{
    const before=await render("before.mp4");
    const result=await post("/api/clips/v/trim",{start:.25}); assert.equal(result.status,200,await result.clone().text());
    const edited=await readFile(entry,"utf8"),clip=loadComposition(edited).clips.find(item=>item.id==="v")!;
    assert.deepEqual([clip.start,clip.end,clip.fadeElapsed,clip.fadeDuration,clip.speedCurve?.elapsed],[.25,2,.25,2,.25]);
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
    assert.equal(await hash(),beforeHash);
    assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post("/api/redo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
  }finally{await studio.close();}
});
