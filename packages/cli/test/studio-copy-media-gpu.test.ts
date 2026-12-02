import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renderComposition, resolveFfmpeg, trimClipStart } from "@frankframes/producer";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import { loadComposition } from "@frankframes/contract";
import { audioClipsFor } from "../../producer/src/preview-audio.ts";
import { mixAudio } from "../../producer/src/audio.ts";
import { assetPath } from "@frankframes/engine";

test("EDT-120: snapshot preserva remoção de fundo de vídeo real na GPU", {timeout:180_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  try { await access(assetPath("models","segmentation","selfie_segmenter.tflite")); } catch { return t.skip("modelo local de segmentação indisponível"); }
  const dir=await tempDir(t,"ff-copy-matte-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const source='<main data-composition-id="c" data-width="288" data-height="512" data-fps="30" data-duration="1"><video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" data-video-matte="100" data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>'; await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",0);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace('data-video-matte="100"','data-video-matte="0"')); await render("control.mp4",0);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",15);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=36:64,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:36*64*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.ok(mean(b)<1);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

for(const feature of ["congelamento","máscara"] as const) test(`EDT-120: snapshot preserva ${feature} de vídeo real na GPU`, {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-visual-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const attrs=feature==="congelamento" ? 'data-freeze-frame="true"' : `data-video-overlay='{"rect":[0.2,0.2,0.6,0.6],"opacity":0.7,"mask":{"shape":"ellipse","rect":[0.1,0.1,0.8,0.8],"feather":0.2}}'`;
  const background=feature==="máscara" ? '<video data-clip-id="base" data-start="0" data-duration="1" data-offset="0" data-freeze-frame="true" data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video>' : '';
  const source=`<body style="margin:0"><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1" style="position:relative;width:320px;height:180px;background:#123456">${background}<video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" ${attrs} data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body>`; await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",0);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,feature==="máscara" ? source.replace('"opacity":0.7','"opacity":0.2') : source.replace(` ${attrs}`,'')); await render("control.mp4",0);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",15);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

test("EDT-120: snapshot preserva LUT capturada em vídeo real na GPU", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-lut-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4")); await mkdir(join(dir,"assets"));
  const lut='LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  const changed='LUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n';
  await writeFile(join(dir,"assets","look.cube"),lut);
  const source=`<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" data-video-grade='{"lut":{"src":"assets/look.cube"}}' data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`; await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",0);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(join(dir,"assets","look.cube"),changed); await render("control.mp4",0);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",15);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

test("EDT-120: snapshot preserva correção de cor de vídeo real na GPU", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-grade-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const source=`<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" data-video-grade='{"contrast":0.3,"temperature":0.2}' data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`;
  await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",0);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace('"contrast":0.3','"contrast":0.8')); await render("control.mp4",0);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",15);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

for (const stabilized of [false,true]) test(`EDT-120: snapshot preserva janela interpolada aparada${stabilized ? " estabilizada" : ""} na GPU`, {timeout:180_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-interpolation-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const base=`<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="3"><video data-clip-id="a" data-start="0" data-duration="1" data-offset="1" data-playback-rate="0.5" data-frame-interpolation="fast" ${stabilized ? 'data-video-stabilize="60"' : ''} data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`;
  const source=trimClipStart(base,{clipId:"a",start:.25}); await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",8);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace(' data-frame-interpolation="fast"','')); await render("control.mp4",8);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:1.25}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",38);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

test("EDT-120: snapshot preserva janela de estabilização aparada na GPU", {timeout:180_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-stabilize-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const base='<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="3"><video data-clip-id="a" data-start="0" data-duration="1" data-offset="1" data-video-stabilize="60" data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
  const source=trimClipStart(base,{clipId:"a",start:.25}); await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",8);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace('data-video-stabilize="60"','data-video-stabilize="0"')); await render("control.mp4",8);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:1.25}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",38);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

test("EDT-120: snapshot preserva redução de ruído de vídeo real na GPU", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-denoise-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const source='<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" data-video-denoise="10" data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
  await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",0);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace('data-video-denoise="10"','data-video-denoise="0"')); await render("control.mp4",0);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",15);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

test("EDT-120: snapshot preserva fase de vídeo invertido aparado na GPU", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-reverse-phase-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const base='<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="3"><video data-clip-id="a" data-start="0" data-duration="1" data-offset="1" data-playback-reverse="true" data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
  const source=trimClipStart(base,{clipId:"a",start:.25}); await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",8);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace(' data-playback-reverse="true"',''));
    await render("control.mp4",8);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:1.25}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",38);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0);
  } finally {await studio.close();}
});

test("EDT-120: snapshot preserva vídeo real invertido na GPU", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-reverse-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const source='<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" data-playback-reverse="true" data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
  await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",0);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace(' data-playback-reverse="true"',''));
    await render("control.mp4",0);
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",15);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    let controlDifference=0;
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame),c=sample("control.mp4",frame); const mean=(x:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-x[i]!),0)/a.length;controlDifference+=mean(c);t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean(b),controlDifference:mean(c),readbackBytes:a.length+b.length+c.length}));assert.equal(mean(b),0);}
    assert.ok(controlDifference>0,"o controle deve diferir do vídeo invertido");
  } finally {await studio.close();}
});

test("EDT-120: snapshot preserva curva de velocidade em vídeo real na GPU", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-curve-gpu-"),entry=join(dir,"index.html"); await copyFile(video,join(dir,"source.mp4"));
  const source=`<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":0.4,"rate":2}]}' data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`;
  await writeFile(entry,source);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const messages:string[]=[];
    const result=await renderComposition({entry,...pair,outPath:join(dir,name),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame,endFrame:startFrame+12},onProgress:(_s,_p,message)=>{if(message)messages.push(message)}});
    assert.equal(result.videoRoute,"cef-vulkan"); assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4",0);
    const copy=await post("api/clipboard/a/copy",{}); const saved=await copy.json() as {mode:string;token:string}; assert.equal(saved.mode,"snapshot");
    await writeFile(entry,source.replace('"rate":0.5','"rate":1'));
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5}); assert.equal(paste.status,200,await paste.text());
    await render("after.mp4",15);
    const sample=(name:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",join(dir,name),"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    for(const frame of [0,3,9]) {const a=sample("before.mp4",frame),b=sample("after.mp4",frame); const mean=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean,readbackBytes:a.length+b.length}));assert.equal(mean,0);}
  } finally {await studio.close();}
});

test("EDT-120: snapshot de vídeo real preserva trecho após editar origem", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1")return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-copy-video-gpu-"),media=join(dir,"source.mp4"),entry=join(dir,"index.html");
  await copyFile(video,media);
  const digest=async()=>{const hash=createHash("sha256");for await(const chunk of createReadStream(media))hash.update(chunk as Buffer);return hash.digest("hex")};const originalHash=await digest();
  await writeFile(entry,`<!doctype html><body style="margin:0"><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><video data-clip-id="a" data-start="0" data-duration="0.4" data-offset="1" data-playback-rate="1.5" data-keyframes='[{"time":0,"opacity":0.7,"volume":0.2},{"time":0.4,"opacity":1,"volume":0.8}]' data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body>`);
  const pair=await resolveFfmpeg(),studio=await startStudio({entry,rememberProject:false});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  try {
    const baseline=await renderComposition({entry,...pair,outPath:join(dir,"before.mp4"),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame:0,endFrame:12}});
    assert.equal(baseline.videoRoute,"cef-vulkan");
    const copy=await post("api/clipboard/a/copy",{});assert.equal(copy.status,200);const saved=await copy.json() as {mode:string;token:string};assert.equal(saved.mode,"snapshot");
    const edit=await post("api/clips/a",{attributes:{"data-offset":"3","data-playback-rate":"2","data-keyframes":JSON.stringify([{time:0,opacity:.9,volume:.6},{time:.4,opacity:1,volume:.9}])}});assert.equal(edit.status,200,await edit.text());
    const paste=await post("api/clipboard/paste",{token:saved.token,at:.5});assert.equal(paste.status,200,await paste.text());
    const messages:string[]=[];const after=await renderComposition({entry,...pair,outPath:join(dir,"after.mp4"),gpu:"hardware",vram:true,strictVram:true,workers:1,preset:"draft",loudness:false,frameRange:{startFrame:15,endFrame:27},onProgress:(_stage,_percent,message)=>{if(message)messages.push(message)}});
    assert.equal(after.videoRoute,"cef-vulkan");assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
    const sample=(file:string,frame:number)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vf",`select='eq(n,${frame})',scale=64:36,format=rgb24`,"-frames:v","1","-f","rawvideo","pipe:1"],{windowsHide:true,maxBuffer:64*36*3});
    for(const frame of [0,3,9]) {const a=sample(join(dir,"before.mp4"),frame),b=sample(join(dir,"after.mp4"),frame);const mean=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;t.diagnostic(JSON.stringify({frame,meanRgbDifference:mean,readbackBytes:a.length+b.length}));assert.ok(mean<8,`quadro ${frame}: ${mean}`);}
    assert.equal(await digest(),originalHash);
  } finally {await studio.close();}
});

test("EDT-120: snapshot de imagem preserva pixels e animação no CEF/Vulkan", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU compatível");
  const dir = await tempDir(t, "ff-copy-image-gpu-");
  const pair = await resolveFfmpeg();
  for (const color of ["red", "blue"]) {
    execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=32x32`, "-frames:v", "1", "-threads", "1", "-y", join(dir, `${color}.png`)], { windowsHide: true });
  }
  const entry = join(dir, "index.html");
  const source = `<!doctype html><body style="margin:0;background:#fff"><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><img data-clip-id="a" data-start="0" data-duration="0.4" src="red.png" style="position:absolute;left:40px;top:20px;width:160px;height:120px" data-keyframes='[{"time":0,"opacity":0.5},{"time":0.4,"opacity":1}]'></main></body>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const render = async (name: string, startFrame: number) => {
    const messages: string[] = [];
    const result = await renderComposition({ entry, ...pair, outPath: join(dir, name), gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "draft", loudness: false, frameRange: { startFrame, endFrame: startFrame + 12 }, onProgress: (_s, _p, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan");
    assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4", 0);
    const copy = await post("api/clipboard/a/copy", {});
    const snapshot = await copy.json() as { mode: string; token: string };
    assert.equal(snapshot.mode, "snapshot");
    await writeFile(entry, source.replace('src="red.png"', 'src="blue.png"'));
    const paste = await post("api/clipboard/paste", { token: snapshot.token, at: 0.5 });
    assert.equal(paste.status, 200, await paste.text());
    await render("after.mp4", 15);
    await render("control.mp4", 0);
    const sample = (name: string, frame: number) => execFileSync(pair.ffmpeg, ["-v", "error", "-i", join(dir, name), "-vf", `select='eq(n,${frame})',scale=64:36,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { windowsHide: true, maxBuffer: 64 * 36 * 3 });
    const difference = (a: Buffer, b: Buffer) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
    for (const frame of [0, 3, 9]) {
      const before = sample("before.mp4", frame), after = sample("after.mp4", frame), control = sample("control.mp4", frame);
      const error = difference(before, after), changed = difference(before, control);
      t.diagnostic(JSON.stringify({ frame, meanRgbDifference: error, controlDifference: changed, readbackBytes: before.length + after.length + control.length }));
      assert.ok(error < 8, `quadro ${frame}: ${error}`);
      assert.ok(changed > 5, `controle ${frame}: ${changed}`);
    }
  } finally { await studio.close(); }
});

test("EDT-120: snapshot de vídeo e áudio vinculados preserva exportação", { timeout: 120_000 }, async t => {
  const video = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir = await tempDir(t, "ff-copy-linked-gpu-"), entry = join(dir, "index.html");
  const pair = await resolveFfmpeg();
  await copyFile(video, join(dir, "source.mp4"));
  execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-c:a", "pcm_s16le", "-y", join(dir, "tone.wav")], { windowsHide: true });
  execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=2", "-c:a", "pcm_s16le", "-y", join(dir, "changed.wav")], { windowsHide: true });
  const source = `<!doctype html><body style="margin:0"><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><video data-clip-id="v" data-ff-link-group="g" data-start="0" data-duration="0.4" data-offset="1" data-has-audio="false" src="source.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><audio data-clip-id="a" data-ff-link-group="g" data-start="0.1" data-duration="0.3" src="tone.wav"></audio></main></body>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const render = async (name: string, startFrame: number) => {
    const messages: string[] = [];
    const result = await renderComposition({ entry, ...pair, outPath: join(dir, name), gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "draft", loudness: false, frameRange: { startFrame, endFrame: startFrame + 12 }, onProgress: (_s, _p, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan");
    assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4", 0);
    const copy = await post("api/clipboard/v/copy", {});
    const snapshot = await copy.json() as { mode: string; token: string; count: number };
    assert.equal(snapshot.mode, "snapshot"); assert.equal(snapshot.count, 2);
    await writeFile(entry, source.replace('data-offset="1"', 'data-offset="3"').replace('src="tone.wav"', 'src="changed.wav"'));
    const pasted = await post("api/clipboard/paste", { token: snapshot.token, at: 0.5 });
    assert.equal(pasted.status, 200, await pasted.text());
    await render("after.mp4", 15);
    const sample = (name: string, frame: number) => execFileSync(pair.ffmpeg, ["-v", "error", "-i", join(dir, name), "-vf", `select='eq(n,${frame})',scale=64:36,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { windowsHide: true, maxBuffer: 64 * 36 * 3 });
    for (const frame of [0, 3, 9]) {
      const a = sample("before.mp4", frame), b = sample("after.mp4", frame);
      const mean = a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
      t.diagnostic(JSON.stringify({ frame, meanRgbDifference: mean, readbackBytes: a.length + b.length }));
      assert.ok(mean < 8, `quadro ${frame}: ${mean}`);
    }
    const audio = (name: string) => execFileSync(pair.ffmpeg, ["-v", "error", "-i", join(dir, name), "-map", "0:a:0", "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1"], { windowsHide: true });
    const before = audio("before.mp4"), after = audio("after.mp4");
    assert.equal(after.length, before.length);
    let delta = 0, magnitude = 0;
    for (let i = 0; i < before.length; i += 2) { const a = before.readInt16LE(i), b = after.readInt16LE(i); delta += Math.abs(a - b); magnitude += Math.abs(a); }
    t.diagnostic(JSON.stringify({ samples: before.length / 2, meanDifference: delta / (before.length / 2), meanSignal: magnitude / (before.length / 2) }));
    assert.ok(magnitude > 0 && delta / magnitude < 0.08, "áudio copiado difere excessivamente");
  } finally { await studio.close(); }
});

test("EDT-120: snapshot preserva animação aparada no CEF/Vulkan", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU compatível");
  const dir = await tempDir(t, "ff-copy-motion-gpu-"), entry = join(dir, "index.html");
  const pair = await resolveFfmpeg();
  const source = `<!doctype html><body style="margin:0;background:#fff"><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><div data-clip-id="a" data-start="0" data-duration="0.4" data-enter="surgir dur=0.3" data-exit="apagar dur=0.2" data-animation-elapsed="0.2" data-animation-duration="0.6" data-keyframes='[{"time":0,"x":0},{"time":0.6,"x":80}]' style="position:absolute;left:20px;top:30px;width:130px;height:80px;background:red"></div></main></body>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const render = async (name: string, startFrame: number) => {
    const messages: string[] = [];
    const result = await renderComposition({ entry, ...pair, outPath: join(dir, name), gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "draft", loudness: false, frameRange: { startFrame, endFrame: startFrame + 12 }, onProgress: (_s, _p, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan");
    assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4", 0);
    const copy = await post("api/clipboard/a/copy", {});
    const snapshot = await copy.json() as { mode: string; token: string };
    assert.equal(snapshot.mode, "snapshot");
    await writeFile(entry, source.replace("background:red", "background:blue").replace("surgir dur=0.3", "surgir dur=0.1"));
    const pasted = await post("api/clipboard/paste", { token: snapshot.token, at: 0.5 });
    assert.equal(pasted.status, 200, await pasted.text());
    await render("after.mp4", 15);
    await render("control.mp4", 0);
    const sample = (name: string, frame: number) => execFileSync(pair.ffmpeg, ["-v", "error", "-i", join(dir, name), "-vf", `select='eq(n,${frame})',scale=64:36,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { windowsHide: true, maxBuffer: 64 * 36 * 3 });
    const difference = (a: Buffer, b: Buffer) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
    for (const frame of [0, 3, 9]) {
      const before = sample("before.mp4", frame), after = sample("after.mp4", frame), control = sample("control.mp4", frame);
      const error = difference(before, after), changed = difference(before, control);
      t.diagnostic(JSON.stringify({ frame, meanRgbDifference: error, controlDifference: changed, readbackBytes: before.length + after.length + control.length }));
      assert.ok(error < 8, `quadro ${frame}: ${error}`);
      assert.ok(changed > 3, `controle ${frame}: ${changed}`);
    }
  } finally { await studio.close(); }
});

test("EDT-120: snapshot de grupo preserva transição no CEF/Vulkan", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU compatível");
  const dir = await tempDir(t, "ff-copy-transition-gpu-"), entry = join(dir, "index.html");
  const pair = await resolveFfmpeg();
  const source = '<!doctype html><body style="margin:0"><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="3"><div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="0.8" style="position:absolute;inset:0;background:red"></div><div data-clip-id="b" data-ff-link-group="g" data-start="a - 0.4" data-duration="0.8" data-transition="empurrar" style="position:absolute;inset:0;background:blue"></div></main></body>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const render = async (name: string, startFrame: number) => {
    const messages: string[] = [];
    const result = await renderComposition({ entry, ...pair, outPath: join(dir, name), gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "draft", loudness: false, frameRange: { startFrame, endFrame: startFrame + 36 }, onProgress: (_s, _p, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan");
    assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4", 0);
    const copy = await post("api/clipboard/a/copy", {});
    const snapshot = await copy.json() as { mode: string; token: string };
    assert.equal(snapshot.mode, "snapshot");
    await writeFile(entry, source.replace("background:red", "background:green"));
    const pasted = await post("api/clipboard/paste", { token: snapshot.token, at: 1.5 });
    assert.equal(pasted.status, 200, await pasted.text());
    await render("after.mp4", 45);
    const sample = (name: string, frame: number) => execFileSync(pair.ffmpeg, ["-v", "error", "-i", join(dir, name), "-vf", `select='eq(n,${frame})',scale=64:36,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { windowsHide: true, maxBuffer: 64 * 36 * 3 });
    for (const frame of [3, 12, 15, 18, 21, 24, 33]) {
      const before = sample("before.mp4", frame), after = sample("after.mp4", frame);
      const difference = before.reduce((sum, value, i) => sum + Math.abs(value - after[i]!), 0) / before.length;
      t.diagnostic(JSON.stringify({ frame, meanRgbDifference: difference, readbackBytes: before.length + after.length }));
      assert.ok(difference < 8, `quadro ${frame}: ${difference}`);
    }
  } finally { await studio.close(); }
});

test("EDT-120: snapshot de bloco isola CSS capturado no CEF/Vulkan", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU compatível");
  const dir = await tempDir(t, "ff-copy-block-gpu-"), entry = join(dir, "index.html"), css = join(dir, "card.css");
  const pair = await resolveFfmpeg();
  const source = '<!doctype html><body style="margin:0;background:#fff"><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1"><div data-clip-id="host" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="0.4" style="position:absolute;inset:0"></div></main></body>';
  const block = '<link rel="stylesheet" href="card.css"><main data-composition-id="sub" data-width="320" data-height="180" data-duration="0.4"><div class="card" data-clip-id="inner" data-start="0" data-duration="0.4" data-enter="surgir dur=0.3"></div></main>';
  await writeFile(entry, source); await writeFile(join(dir, "block.html"), block);
  await writeFile(css, '.card{position:absolute;left:20px;top:20px;width:200px;height:120px;background:red}');
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const render = async (name: string, startFrame: number) => {
    const messages: string[] = [];
    const result = await renderComposition({ entry, ...pair, outPath: join(dir, name), gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "draft", loudness: false, frameRange: { startFrame, endFrame: startFrame + 12 }, onProgress: (_s, _p, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan");
    assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)));
  };
  try {
    await render("before.mp4", 0);
    const response = await post("api/clipboard/host/copy", {});
    const snapshot = await response.json() as { mode: string; token: string }; assert.equal(snapshot.mode, "snapshot");
    await writeFile(css, '.card{position:absolute;left:20px;top:20px;width:200px;height:120px;background:blue}');
    const pasted = await post("api/clipboard/paste", { token: snapshot.token, at: 0.5 });
    assert.equal(pasted.status, 200, await pasted.text());
    await render("after.mp4", 15); await render("control.mp4", 0);
    const sample = (name: string, frame: number) => execFileSync(pair.ffmpeg, ["-v", "error", "-i", join(dir, name), "-vf", `select='eq(n,${frame})',scale=64:36,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { windowsHide: true, maxBuffer: 64 * 36 * 3 });
    const diff = (a: Buffer, b: Buffer) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
    for (const frame of [1, 4, 9]) {
      const a = sample("before.mp4", frame), b = sample("after.mp4", frame), c = sample("control.mp4", frame);
      const error = diff(a, b), changed = diff(a, c);
      t.diagnostic(JSON.stringify({ frame, meanRgbDifference: error, controlDifference: changed, readbackBytes: a.length + b.length + c.length }));
      assert.ok(error < 8, `quadro ${frame}: ${error}`); assert.ok(changed > 3, `controle ${frame}: ${changed}`);
    }
  } finally { await studio.close(); }
});

test("EDT-120: snapshot preserva áudio processado por EQ CUDA", { timeout: 120_000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FF_TEST_CUDA_AUDIO_EQ e FRANKFRAMES_GPU_ACCEPTANCE");
  const dir = await tempDir(t, "ff-copy-eq-gpu-"), entry = join(dir, "index.html");
  const pair = await resolveFfmpeg();
  execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=100:sample_rate=48000:duration=1", "-ac", "2", "-c:a", "pcm_s16le", "-y", join(dir, "source.wav")], { windowsHide: true });
  const source = `<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="1.5"><audio data-clip-id="a" data-start="0" data-duration="0.4" data-audio-eq='[6,0,-3]' src="source.wav"></audio></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const mix = async (html: string, name: string, start: number) => {
    const composition = loadComposition(html);
    const clips = audioClipsFor({ composition, entryDir: dir, seconds: 1.5 });
    const outPath = join(dir, name);
    await mixAudio({ ...pair, clips, cudaEqHelper: helper, totalSeconds: 0.4, startSeconds: start, fullSeconds: 1.5, outPath, format: "wav", loudness: false });
    return readFile(outPath);
  };
  try {
    const before = await mix(source, "before.wav", 0);
    const copied = await post("api/clipboard/a/copy", {});
    const snapshot = await copied.json() as { mode: string; token: string }; assert.equal(snapshot.mode, "snapshot");
    await writeFile(entry, source.replace("[6,0,-3]", "[0,0,0]"));
    const pasted = await post("api/clipboard/paste", { token: snapshot.token, at: 0.5 }); assert.equal(pasted.status, 200, await pasted.text());
    const after = await mix(await readFile(entry, "utf8"), "after.wav", 0.5);
    const control = await mix(source.replace("[6,0,-3]", "[0,0,0]"), "control.wav", 0);
    assert.deepEqual(after, before); assert.notDeepEqual(after, control);
    t.diagnostic(`WAVs idênticos com EQ CUDA; ${before.length} bytes lidos por arquivo`);
  } finally { await studio.close(); }
});
