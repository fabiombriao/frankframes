// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { renderComposition as renderInternal } from "../../producer/src/render.ts";
import type { RenderOptions } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import { applyStudioClipPatch, splitClip, trimClipStart } from "../../producer/src/edit.ts";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";

const segment = (id: string, start: number, duration: number, offset: number, rate: number, interpolation = "") =>
  '<video data-clip-id="' + id + '" src="source.mp4" data-start="' + start + '" data-duration="' + duration +
  '" data-offset="' + offset + '" data-playback-rate="' + rate + '" ' + interpolation +
  ' style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video>';
const entryHtml = (a: string, b = "") => '<main data-composition-id="test" data-width="256" data-height="256" data-fps="24" data-duration="3">' + a + b + '</main>';

for(const rate of [.25,.5,.75]) test(`divisão interpolada preserva vídeo real ${rate}x no CEF/Vulkan`, {timeout:180000}, async t => {
  const input=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  await withTempDir("ff-interpolation-real-",async dir=>{
    const entry=join(dir,"index.html"); await copyFile(input,join(dir,"source.mov"));
    const source=`<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-start="0" data-duration="2" data-playback-rate="${rate}" data-frame-interpolation="medium" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`;
    const render=async(name:string,html:string,frameRange={startFrame:18,endFrame:30})=>{
      await writeFile(entry,html);
      const outPath=join(dir,name+".mp4");
      const result=await renderComposition({entry,outPath,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange});
      assert.equal(result.videoRoute,"cef-vulkan"); assert.equal(result.frames,frameRange.endFrame-frameRange.startFrame); return outPath;
    };
    const before=await render("before",source),after=await render("after",splitClip(source,{clipId:"v",at:.8,newId:"v2"}));
    const pair=await resolveFfmpeg(),comparison=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({scenes:comparison.scenes,readback:comparison.videoReadbackBytes}));
    assert.deepEqual(comparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const audio=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
    const a=audio(before),b=audio(after); assert.equal(a.length,b.length);
    let delta=0,level=0;for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=b.readInt16LE(i);delta+=Math.abs(x-y);level+=Math.abs(x);}
    t.diagnostic(JSON.stringify({samples:a.length/2,meanDifference:delta/(a.length/2),meanSignal:level/(a.length/2)}));
    assert.ok(level>0 && delta/level<.10);
    const trimmed=await render("trimmed",trimClipStart(source,{clipId:"v",start:.25}));
    const trimComparison=await compareA001Quality({candidate:trimmed,comparison:before,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({trimScenes:trimComparison.scenes}));
    assert.deepEqual(trimComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const trimAudio=audio(trimmed); assert.equal(trimAudio.length,a.length);
    let trimDelta=0;for(let i=0;i<a.length;i+=2) trimDelta+=Math.abs(a.readInt16LE(i)-trimAudio.readInt16LE(i));
    t.diagnostic(JSON.stringify({trimAudioSamples:a.length/2,meanDifference:trimDelta/(a.length/2),meanSignal:level/(a.length/2)}));
    assert.ok(trimDelta/level<.10);
    const endTrimmed=applyStudioClipPatch(trimClipStart(source,{clipId:"v",start:.25}),{clipId:"v",attributes:{"data-duration":"1.25"}});
    const endOutput=await render("both-edges",endTrimmed);
    const endComparison=await compareA001Quality({candidate:endOutput,comparison:trimmed,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({bothEdgesScenes:endComparison.scenes}));
    assert.deepEqual(endComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const endAudio=audio(endOutput);assert.equal(endAudio.length,trimAudio.length);
    let endDelta=0;for(let i=0;i<a.length;i+=2)endDelta+=Math.abs(endAudio.readInt16LE(i)-trimAudio.readInt16LE(i));
    t.diagnostic(JSON.stringify({bothEdgesSamples:a.length/2,meanDifference:endDelta/(a.length/2),meanSignal:level/(a.length/2)}));
    assert.ok(endDelta/level<.10);
    if(rate===.5){
      const faded=source.replace('data-frame-interpolation="medium"','data-fade-in="1" data-fade-out="1" data-frame-interpolation="medium"');
      const firstTrim=trimClipStart(faded,{clipId:"v",start:.25});
      const lastTrim=applyStudioClipPatch(firstTrim,{clipId:"v",attributes:{"data-duration":"1.25"}});
      const range={startFrame:33,endFrame:44};
      const fadeBefore=await render("fade-before",firstTrim,range),fadeAfter=await render("fade-after",lastTrim,range);
      const fadeComparison=await compareA001Quality({candidate:fadeAfter,comparison:fadeBefore,sceneStarts:[0,5,10]},pair);
      t.diagnostic(JSON.stringify({fadeEdgeScenes:fadeComparison.scenes}));
      assert.deepEqual(fadeComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
      const x=audio(fadeBefore),y=audio(fadeAfter);assert.equal(x.length,y.length);
      let error=0,signal=0;for(let i=0;i<x.length;i+=2){const a=x.readInt16LE(i),b=y.readInt16LE(i);error+=Math.abs(a-b);signal+=Math.abs(a);}
      t.diagnostic(JSON.stringify({fadeEdgeSamples:x.length/2,meanDifference:error/(x.length/2),meanSignal:signal/(x.length/2)}));
      assert.ok(signal>0 && error/signal<.10);
    }
  });
});

test("aparo interpolado invertido preserva vídeo real no CEF/Vulkan", {timeout:180000}, async t=>{
  const input=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  await withTempDir("ff-interpolation-reverse-real-",async dir=>{
    const entry=join(dir,"index.html");await copyFile(input,join(dir,"source.mov"));
    const source='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-duration="2" data-playback-rate="0.5" data-playback-reverse="true" data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
    const render=async(name:string,html:string)=>{await writeFile(entry,html);const outPath=join(dir,name+".mp4");const result=await renderComposition({entry,outPath,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange:{startFrame:18,endFrame:30}});assert.equal(result.videoRoute,"cef-vulkan");assert.equal(result.frames,12);return outPath;};
    const before=await render("before",source),after=await render("after",trimClipStart(source,{clipId:"v",start:.25}));
    const pair=await resolveFfmpeg(),comparison=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({scenes:comparison.scenes,readback:comparison.videoReadbackBytes}));
    assert.deepEqual(comparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const audio=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
    const a=audio(before),b=audio(after);assert.equal(a.length,b.length);let delta=0,level=0;
    for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=b.readInt16LE(i);delta+=Math.abs(x-y);level+=Math.abs(x);}
    t.diagnostic(JSON.stringify({samples:a.length/2,meanDifference:delta/(a.length/2),meanSignal:level/(a.length/2)}));
    assert.ok(level>0 && delta/level<.10);
    const trimmed=trimClipStart(source,{clipId:"v",start:.25});
    const endTrimmed=applyStudioClipPatch(trimmed,{clipId:"v",attributes:{"data-duration":"1.25"}});
    const endOutput=await render("reverse-both-edges",endTrimmed);
    const endComparison=await compareA001Quality({candidate:endOutput,comparison:after,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({reverseBothEdges:endComparison.scenes}));
    assert.deepEqual(endComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const endAudio=audio(endOutput);assert.equal(endAudio.length,b.length);let endDelta=0;
    for(let i=0;i<b.length;i+=2)endDelta+=Math.abs(b.readInt16LE(i)-endAudio.readInt16LE(i));
    t.diagnostic(JSON.stringify({samples:b.length/2,endMeanDifference:endDelta/(b.length/2),meanSignal:level/(b.length/2)}));
    assert.ok(endDelta/level<.10);
    const direct=applyStudioClipPatch(source,{clipId:"v",attributes:{"data-duration":"1.5"}});
    const directOutput=await render("reverse-direct-end",direct);
    const directComparison=await compareA001Quality({candidate:directOutput,comparison:before,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({reverseDirectEnd:directComparison.scenes}));
    assert.deepEqual(directComparison.scenes.map(scene=>scene.minimumFrameDb),["inf","inf","inf"]);
    const directAudio=audio(directOutput);assert.equal(directAudio.length,a.length);let directDelta=0;
    for(let i=0;i<a.length;i+=2)directDelta+=Math.abs(a.readInt16LE(i)-directAudio.readInt16LE(i));
    t.diagnostic(JSON.stringify({samples:a.length/2,directMeanDifference:directDelta/(a.length/2),meanSignal:level/(a.length/2)}));
    assert.ok(directDelta/level<.10);
    const split=splitClip(trimmed,{clipId:"v",at:.8,newId:"v2"});
    const splitOutput=await render("reverse-split",split);
    const splitComparison=await compareA001Quality({candidate:splitOutput,comparison:after,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({reverseSplit:splitComparison.scenes}));
    assert.ok(splitComparison.scenes.every(scene=>scene.minimumFrameDb==="inf" || Number(scene.minimumFrameDb)>=32));
    const splitAudio=audio(splitOutput);assert.equal(splitAudio.length,b.length);let splitDelta=0;
    for(let i=0;i<b.length;i+=2)splitDelta+=Math.abs(b.readInt16LE(i)-splitAudio.readInt16LE(i));
    t.diagnostic(JSON.stringify({samples:b.length/2,splitMeanDifference:splitDelta/(b.length/2),meanSignal:level/(b.length/2)}));
    assert.ok(splitDelta/level<.10);
  });
});

test("qualidade de câmera lenta grava no clip e recusa taxa fora da faixa", async () => {
  for (const value of ["fast", "medium", "slow"]) {
    const draft = loadComposition(entryHtml(segment("a", 0, 2, 0, 0.25, 'data-frame-interpolation="' + value + '"')));
    assert.equal(draft.ok, true);
    assert.equal(draft.clips[0]?.frameInterpolation, value);
  }
  for (const [rate, quality] of [[0.2, "fast"], [1, "slow"], [0.5, "outro"]] as const) {
    assert.ok(loadComposition(entryHtml(segment("a", 0, 2, 0, rate, 'data-frame-interpolation="' + quality + '"'))).diagnostics.some(d => d.code === "E_FRAME_INTERPOLATION_INVALID"));
  }
  await withTempDir("ff-interpolation-edit-", async dir => {
    const entry = join(dir, "index.html");
    const source = entryHtml(segment("a", 0, 2, 0, 0.5));
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    try {
      const url = new URL("/api/clips/a", studio.url);
      const patch = (attributes: Record<string, string | null>) => fetch(url, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes }) });
      assert.equal((await patch({ "data-frame-interpolation": "medium" })).status, 200);
      const enabled = await readFile(entry, "utf8");
      assert.equal(loadComposition(enabled).clips[0]?.frameInterpolation, "medium");
      const trim=await fetch(new URL("/api/clips/a/trim",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({start:.25})});
      assert.equal(trim.status,200);
      const trimmed=await readFile(entry,"utf8");
      assert.equal(loadComposition(trimmed).clips[0]?.fadeElapsed,.25);
      assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
      assert.equal(await readFile(entry,"utf8"),enabled);
      assert.equal((await fetch(new URL("/api/redo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
      assert.equal(await readFile(entry,"utf8"),trimmed);
      const endTrim=await patch({"data-duration":"1.25"}); assert.equal(endTrim.status,200);
      const shortened=await readFile(entry,"utf8");
      assert.equal(loadComposition(shortened).clips[0]?.end,1.5);
      assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
      assert.equal(await readFile(entry,"utf8"),trimmed);
      const trimAgain=await fetch(new URL("/api/clips/a/trim",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({start:.5})});
      assert.equal(trimAgain.status,200);
      const twice=await readFile(entry,"utf8"),twiceClip=loadComposition(twice).clips[0]!;
      assert.deepEqual([twiceClip.start,twiceClip.fadeElapsed,twiceClip.fadeDuration,twiceClip.offset],[.5,.5,2,.25]);
      assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
      assert.equal(await readFile(entry,"utf8"),trimmed);
      assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
      assert.equal(await readFile(entry,"utf8"),enabled);
      const invalid = await patch({ "data-playback-rate": "1" });
      assert.equal(invalid.status, 400);
      assert.equal(await readFile(entry, "utf8"), enabled);
      assert.equal((await patch({ "data-playback-rate": "1", "data-frame-interpolation": null })).status, 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.frameInterpolation, undefined);
    } finally { await studio.close(); }
  });
});

test("Studio apara vídeo interpolado invertido e preserva histórico", async () => {
  await withTempDir("ff-interpolation-reverse-edit-",async dir=>{
    const entry=join(dir,"index.html"),source=entryHtml(segment("a",0,2,0,.5,'data-playback-reverse="true" data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1"'));
    await writeFile(entry,source);const studio=await startStudio({entry});
    const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    try{
      const direct=await post("/api/clips/a",{attributes:{"data-duration":"1.5"}});assert.equal(direct.status,200,await direct.clone().text());
      const directEdited=await readFile(entry,"utf8"),directClip=loadComposition(directEdited).clips[0]!;
      assert.deepEqual([directClip.end,directClip.offset,directClip.fadeElapsed,directClip.fadeDuration],[1.5,.25,0,2]);
      assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),source);
      assert.equal((await post("/api/redo",{})).status,200);assert.equal(await readFile(entry,"utf8"),directEdited);
      assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),source);
      const response=await post("/api/clips/a/trim",{start:.25});assert.equal(response.status,200,await response.clone().text());
      const edited=await readFile(entry,"utf8"),clip=loadComposition(edited).clips[0]!;
      assert.deepEqual([clip.start,clip.end,clip.fadeElapsed,clip.fadeDuration,clip.reversePlayback],[.25,2,.25,2,true]);
      assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),source);
      assert.equal((await post("/api/redo",{})).status,200);assert.equal(await readFile(entry,"utf8"),edited);
      const end=await post("/api/clips/a",{attributes:{"data-duration":"1.25"}});assert.equal(end.status,200,await end.clone().text());
      const shortened=await readFile(entry,"utf8"),endClip=loadComposition(shortened).clips[0]!;
      assert.deepEqual([endClip.end,endClip.offset,endClip.fadeElapsed,endClip.fadeDuration],[1.5,.25,.25,2]);
      assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),edited);
      assert.equal((await post("/api/redo",{})).status,200);assert.equal(await readFile(entry,"utf8"),shortened);
      const split=await post("/api/clips/a/split",{at:.8});assert.equal(split.status,200,await split.clone().text());
      const divided=await readFile(entry,"utf8");assert.equal(loadComposition(divided).clips.length,2);
      assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),shortened);
      assert.equal((await post("/api/redo",{})).status,200);assert.equal(await readFile(entry,"utf8"),divided);
    }finally{await studio.close();}
  });
});

test("Studio apara borda de vídeo interpolado com fade e desfaz", async () => {
  await withTempDir("ff-interpolation-fade-edit-",async dir=>{
    const entry=join(dir,"index.html"),source=entryHtml(segment("a",0,2,0,.5,'data-frame-interpolation="medium" data-fade-in="1" data-fade-out="1"'));
    await writeFile(entry,source); const studio=await startStudio({entry});
    const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    try{
      assert.equal((await post("/api/clips/a/trim",{start:.25})).status,200);
      const trimmed=await readFile(entry,"utf8");
      const response=await post("/api/clips/a",{attributes:{"data-duration":"1.25"}});assert.equal(response.status,200,await response.clone().text());
      const edited=await readFile(entry,"utf8"),clip=loadComposition(edited).clips[0]!;
      assert.deepEqual([clip.end,clip.fadeIn,clip.fadeOut,clip.fadeElapsed,clip.fadeDuration],[1.5,1,1,.25,2]);
      assert.equal((await post("/api/undo",{})).status,200);assert.equal(await readFile(entry,"utf8"),trimmed);
      assert.equal((await post("/api/redo",{})).status,200);assert.equal(await readFile(entry,"utf8"),edited);
    }finally{await studio.close();}
  });
});

test("inspetor salva e reabre a qualidade de interpolação do clip de vídeo", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-interpolation-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, entryHtml(segment("a", 0, 2, 0, 0.5), '<div data-clip-id="b" data-start="2" data-duration="1">Texto</div>'));
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.setRequestInterception(true);
      page.on("request", req => {
        if (new URL(req.url()).pathname === "/preview") void req.respond({ status: 200, contentType: "text/html", body: "<!doctype html>" });
        else void req.continue();
      });
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="a"]').click();
      await page.waitForSelector("#fieldInterpolation", { visible: true });
      await page.select("#fieldInterpolation", "slow");
      const saved = page.waitForResponse(res => res.url().endsWith("/api/clips/a") && res.request().method() === "POST");
      await page.locator("#applyButton").click();
      assert.equal((await saved).status(), 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.frameInterpolation, "slow");
      await page.reload();
      await page.locator('.clip-bar[data-clip-id="a"]').click();
      assert.equal(await page.$eval("#fieldInterpolation", input => (input as HTMLSelectElement).value), "slow");
      await page.locator('.clip-bar[data-clip-id="b"]').click();
      await page.waitForSelector("#fieldInterpolation", { hidden: true });
    } finally { await browser.close(); await studio.close(); }
  });
});

test("fluxo óptico CEF/Vulkan cria quadros em câmera lenta e conserva a emenda e o áudio", { timeout: 180_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em uma GPU com fluxo óptico Vulkan");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  await withTempDir("ff-interpolation-gpu-", async dir => {
    const entry = join(dir, "index.html");
    const video = join(dir, "source.mp4");
    const hw = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
    const luma = "if(between(Y,80,140),if(between(X,25+6*N,65+6*N),222,if(between(X,200-4*N,240-4*N),140,32)),32)";
    execFileSync(ffmpeg, ["-v", "error", ...hw, "-f", "lavfi", "-i", "color=s=256x256:r=24:d=2.2,geq=lum='" + luma + "':cb=128:cr=128",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.2", "-map", "0:v", "-map", "1:a",
      "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-c:a", "aac", video], { stdio: "pipe" });
    const render = async (name: string, interpolation: string, profile: Pick<RenderOptions, "frameRange" | "outputFps"> = {}) => {
      const outPath = join(dir, name + ".mp4");
      await writeFile(entry, entryHtml(segment("slow", 0, 2, 0, 0.5, interpolation), segment("normal", 2, 1, 1, 1)));
      const capture: string[] = [];
      const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "draft",
        workers: 1, loudness: false, onProgress: (_, __, message) => { if (message) capture.push(message); }, ...profile });
      assert.equal(result.videoRoute, "cef-vulkan");
      t.diagnostic(name + ": " + capture.filter(line => /callback|software|Vram|Vulkan/.test(line)).at(-2));
      return { outPath, result };
    };
    const unfiltered = await render("repetido", "");
    const filtered = await render("interpolado", 'data-frame-interpolation="medium"');
    for (const { outPath, result } of [unfiltered, filtered]) {
      assert.equal(result.frames, 72);
      const info = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,duration,avg_frame_rate", "-of", "json", outPath], { encoding: "utf8" }));
      assert.equal(info.streams[0].avg_frame_rate, "24/1");
      for (const stream of info.streams) assert.ok(Math.abs(Number(stream.duration) - 3) < 1 / 24, JSON.stringify(stream));
    }
    const audioHash = (outPath: string) => execFileSync(ffmpeg, ["-v", "error", "-i", outPath, "-map", "0:a:0", "-c:a", "copy", "-f", "md5", "-"], { encoding: "utf8" });
    assert.equal(audioHash(unfiltered.outPath), audioHash(filtered.outPath), "a faixa AAC e sua janela precisam permanecer idênticas");

    const sample = (outPath: string, frame: number, count = 3) => execFileSync(ffmpeg, ["-v", "error", ...hw,
      "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", String(frame / 24 - 0.0001), "-i", outPath,
      "-map", "0:v:0", "-vf", "scale_vulkan=w=64:h=64,hwdownload,format=nv12", "-frames:v", String(count), "-f", "rawvideo", "-"], { maxBuffer: count * 6144 });
    const difference = (a: Buffer, b: Buffer) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
    const a = sample(unfiltered.outPath, 14), b = sample(filtered.outPath, 14);
    const lumas = (buf: Buffer, i: number) => buf.subarray(i * 6144, i * 6144 + 4096);
    const originalChange = difference(lumas(a, 0), lumas(a, 1));
    const interpolatedChange = difference(lumas(b, 0), lumas(b, 1));
    const nextChange = difference(lumas(b, 1), lumas(b, 2));
    t.diagnostic("diferença média de luma nas transições: repetido=" + originalChange + " interpolado=" + interpolatedChange + " seguinte=" + nextChange);
    assert.ok(interpolatedChange > originalChange + 0.1 && nextChange > 0.1, "o quadro intermediário deve ter movimento em ambas as transições");
    const normalA = sample(unfiltered.outPath, 48);
    const normalB = sample(filtered.outPath, 48);
    for (let i = 0; i < 3; i++) assert.ok(difference(lumas(normalB, i), lumas(normalA, i)) < 1.5, "interpolação vazou para o trecho normal");
    const crossing = sample(filtered.outPath, 33, 6);
    t.diagnostic("variação média de luma no cruzamento: " + Array.from({ length: 5 }, (_, i) => difference(lumas(crossing, i), lumas(crossing, i + 1)).toFixed(3)).join(", "));
    assert.ok(Array.from({ length: 5 }, (_, i) => difference(lumas(crossing, i), lumas(crossing, i + 1))).every(delta => delta < 8), "cruzamento com salto grosseiro entre quadros");
    const interpolatedSource=entryHtml(segment("slow",0,2,0,.5,'data-frame-interpolation="medium"'),segment("normal",2,1,1,1));
    await writeFile(entry,splitClip(interpolatedSource,{clipId:"slow",at:.75,newId:"slow2"}));
    const splitPath=join(dir,"interpolado-dividido.mp4");
    const splitResult=await renderComposition({entry,outPath:splitPath,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false});
    assert.equal(splitResult.videoRoute,"cef-vulkan");
    const refSplit=sample(filtered.outPath,16,6),actualSplit=sample(splitPath,16,6);
    const errors=Array.from({length:6},(_,i)=>difference(lumas(refSplit,i),lumas(actualSplit,i)));
    t.diagnostic("diferença de luma na divisão interpolada: "+errors.map(v=>v.toFixed(3)).join(", "));
    const nearest=Array.from({length:6},(_,i)=>Array.from({length:6},(_,j)=>({frame:j+16,error:difference(lumas(refSplit,j),lumas(actualSplit,i))})).sort((x,y)=>x.error-y.error)[0]!);
    t.diagnostic("quadro de referência mais próximo: "+JSON.stringify(nearest));
    assert.ok(nearest.every((item,i)=>item.frame===i+16),"cada quadro deve corresponder ao instante original");
    assert.ok(errors.every(value=>value<2),"a divisão deve manter os quadros interpolados próximos da emenda");
    const reverseSource=entryHtml(segment("slow",0,2,0,.5,'data-frame-interpolation="medium" data-playback-reverse="true"'),segment("normal",2,1,1,1));
    const reverseRender=async(name:string,html:string)=>{await writeFile(entry,html);const outPath=join(dir,name+".mp4");const result=await renderComposition({entry,outPath,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false});assert.equal(result.videoRoute,"cef-vulkan");return outPath;};
    const reverseOriginal=await reverseRender("reverse-original",reverseSource);
    const reverseSplit=await reverseRender("reverse-split",splitClip(reverseSource,{clipId:"slow",at:.75,newId:"slow2"}));
    const reverseRef=sample(reverseOriginal,16,6),reverseActual=sample(reverseSplit,16,6);
    const reverseNearest=Array.from({length:6},(_,i)=>Array.from({length:6},(_,j)=>({frame:j+16,error:difference(lumas(reverseRef,j),lumas(reverseActual,i))})).sort((x,y)=>x.error-y.error)[0]!);
    t.diagnostic("referências próximas na divisão invertida: "+JSON.stringify(reverseNearest));
    assert.ok(reverseNearest.every((item,i)=>item.frame===i+16),"a divisão invertida não deve repetir nem deslocar quadros");
    const selected = await render("emenda-a-30fps", 'data-frame-interpolation="fast"', {
      frameRange: { startFrame: 47, endFrame: 59 }, outputFps: { num: 30, den: 1 },
    });
    assert.equal(selected.result.frames, 15);
    assert.equal(selected.result.durationSeconds, 0.5);
    assert.deepEqual(selected.result.outputFps, { num: 30, den: 1 });
    const clock = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,start_time,duration,avg_frame_rate", "-of", "json", selected.outPath], { encoding: "utf8" }));
    assert.equal(clock.streams[0].avg_frame_rate, "30/1");
    for (const stream of clock.streams) {
      assert.ok(Math.abs(Number(stream.duration) - 0.5) < 1 / 30, JSON.stringify(stream));
      assert.ok(Math.abs(Number(stream.start_time)) < 1 / 30, JSON.stringify(stream));
    }
    await assert.rejects(renderInternal({ entry, ffmpeg, ffprobe, outPath: join(dir, "sem-interpolacao.mp4"), codec: "h264", gpu: "software" }),
      /câmera lenta interpolada exige exportação AV1 com CEF\/Vulkan/);
  });
});
