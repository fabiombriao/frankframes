// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { decodeCameraMotion, measureCameraMotion, stabilizeTrajectory } from "../../producer/src/video-stabilization.ts";
import { startStudio } from "../src/studio-server.ts";

const fps = { num: 24, den: 1 };

test("estabilização recusa falha de shader mesmo com pacote aparentemente válido", async () => {
  await withTempDir("ff-stabilize-shader-", async dir => {
    const gpuLog = "Device 0 selected: NVIDIA\nVulkan decoder initialization successful\npixfmt:vulkan\n";
    const packet = Buffer.alloc(16); packet[0] = 8; packet[1] = 8;
    const simulate = (message: string) => async () => ({ stdout: packet, stderr: Buffer.from(gpuLog + message) });
    for (const message of ["shaderc status error: invalid shader", "Failed executing hook"]) {
      await assert.rejects(measureCameraMotion("fake", "source", fps, 0, 2, dir, undefined, simulate(message)), /shader/i);
    }
    assert.deepEqual(await measureCameraMotion("fake", "source", fps, 0, 2, dir, undefined, simulate("shaderc: 0 errors")), [[0, 0], [0, 0]]);
  });
});
const html = (extra = "") => '<main data-composition-id="test" data-width="256" data-height="256" data-fps="24" data-duration="1.25">' +
  '<video data-clip-id="v" src="source.mp4" data-duration="1.25" data-offset="0.125" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" ' + extra + '></video></main>';

test("estabilização preserva panorâmica linear, reinicia por plano e limita o recorte", () => {
  const buffer = Buffer.from([12, 5, 3, 15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 10, 24, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(decodeCameraMotion(buffer, 3), [[0, 0], [4 / 128, -3 / 128], null]);
  assert.throws(() => decodeCameraMotion(buffer, 4), /quantidade/);
  const pan = stabilizeTrajectory([[0, 0], [.01, -.01], [.01, -.01], null, [-.02, .01], [-.02, .01]], 6, 1);
  assert.ok(pan.every(([x, y]) => Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9), JSON.stringify(pan));
  const shake = stabilizeTrajectory([[0, 0], [.06, 0], [-.12, 0], [.06, 0]], 3, 1);
  assert.ok(shake[1]![0] > 0.03 && shake[2]![0] < -0.03);
  assert.ok(shake.every(([x]) => Math.abs(x) <= 0.04));
});

test("Studio salva, reabre e desliga intensidade de estabilização", async () => {
  await withTempDir("ff-stabilization-edit-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, html());
    let studio = await startStudio({ entry });
    try {
      const modify = (value: string) => fetch(new URL("/api/clips/v", studio.url), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-video-stabilize": value } }),
      });
      assert.equal((await modify("75")).status, 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.videoStabilize, 75);
      assert.equal((await modify("101")).status, 400);
      await studio.close();
      studio = await startStudio({ entry });
      const data = await (await fetch(new URL("/api/composition", studio.url))).json();
      assert.equal(data.clips[0].videoStabilize, 75);
      assert.equal((await modify("0")).status, 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.videoStabilize, undefined);
    } finally { await studio.close(); }
  });
});

for(const mode of ["interpolada","normal","normal com offset","normal FPS fracionário","normal 0,5x","normal 1,5x","interpolada invertida","normal invertida"] as const) test(`EDT-152: prévia ${mode} estabilizada acompanha exportação`, { timeout: 180_000 }, async t => {
  const interpolated=mode==="interpolada" || mode==="interpolada invertida";
  const reverse=mode.endsWith("invertida");
  const frameRate=mode==="normal FPS fracionário" ? 30000/1001 : 24;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-stabilization-preview-", async dir => {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir,"source.mp4"), entry = join(dir,"index.html"), output = join(dir,"render.mp4");
    const hw=["-init_hw_device","vulkan=vk:NVIDIA","-filter_hw_device","vk"];
    const dx="if(eq(mod(N,4),1),6,if(eq(mod(N,4),2),-4,if(eq(mod(N,4),3),4,0)))";
    const x="floor((X-("+dx+"))/8)", y="floor(Y/8)";
    const luma="64+mod(abs(sin("+x+"*12.9898+"+y+"*78.233))*43758.5453,1)*120";
    execFileSync(ffmpeg,["-v","error",...hw,"-f","lavfi","-i","color=s=256x256:r=24:d=2.5,geq=lum='"+luma+"':cb=128:cr=128","-vf","format=nv12,hwupload","-an","-c:v","av1_vulkan","-b:v","4M",source],{stdio:"pipe"});
    const speed=interpolated ? 'data-playback-rate="0.5" data-frame-interpolation="medium"' : mode === "normal 0,5x" ? 'data-playback-rate="0.5"' : mode === "normal 1,5x" ? 'data-playback-rate="1.5"' : '';
    const composition=html(`${speed} ${reverse ? 'data-playback-reverse="true"' : ''} data-video-stabilize="100"`).replace('data-offset="0.125"',`data-offset="${mode !== "interpolada" && mode !== "normal" ? "0.137" : "0"}"`).replace('data-fps="24"',`data-fps="${mode === "normal FPS fracionário" ? "30000/1001" : "24"}"`);
    await writeFile(entry,'<style>html,body{margin:0}main{position:relative;width:256px;height:256px}</style>'+composition);
    const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"cache")});
    const chrome=await resolveChrome();
    const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox","--enable-gpu"],defaultViewport:{width:256,height:256}});
    try {
      const page=await browser.newPage(); page.setDefaultTimeout(60_000);const response=await page.goto(new URL("preview",studio.url).href,{timeout:90000});
      assert.equal(response?.status(),200,await page.evaluate(()=>document.body.innerText));
      await page.waitForFunction("window.__ff && window.__ff.ready");
      const tag=await page.evaluate(async frameRate=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(12*1000/frameRate);await ff.settle();return document.querySelector('[data-ff-media="v"]')?.tagName;},frameRate);
      assert.equal(tag,"VIDEO","prévia deve usar o proxy interpolado estabilizado");
      const originalProxy=await page.$eval('video[data-ff-media="v"]',el=>(el as HTMLVideoElement).src);
      const probe=await promisify(execFile)(ffprobe,["-v","error","-select_streams","v:0","-show_entries","stream=avg_frame_rate","-of","json",originalProxy],{encoding:"utf8",windowsHide:true,timeout:10000});
      const proxyRate=JSON.parse(probe.stdout).streams[0].avg_frame_rate;
      assert.equal(proxyRate,mode==="normal FPS fracionário" ? "30000/1001" : interpolated ? "48/1" : "24/1");
      await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
      const image=join(dir,"preview.png");await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:image});
      const result=await renderComposition({entry,outPath:output,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"high",targetVideoBitrate:4_000_000,workers:1,loudness:false});
      assert.equal(result.videoRoute,"cef-vulkan");
      const partialVideo=join(dir,"partial.mp4");
      const partial=await renderComposition({entry,outPath:partialVideo,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"high",targetVideoBitrate:4_000_000,workers:1,loudness:false,frameRange:{startFrame:12,endFrame:13}});
      assert.equal(partial.videoRoute,"cef-vulkan");
      const control=join(dir,"off.html"),controlVideo=join(dir,"off.mp4");
      await writeFile(control,(await readFile(entry,"utf8")).replace('data-video-stabilize="100"','data-video-stabilize="0"'));
      const controlResult=await renderComposition({entry:control,outPath:controlVideo,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"high",targetVideoBitrate:4_000_000,workers:1,loudness:false});
      assert.equal(controlResult.videoRoute,"cef-vulkan");
      const sample=(file:string,seek=file.endsWith(".mp4") ? 12/frameRate-.0001 : undefined)=>execFileSync(ffmpeg,["-v","error",...(seek === undefined ? [] : ["-ss",String(seek)]),"-i",file,"-vf","scale=64:64,format=rgb24","-frames:v","1","-f","rawvideo","pipe:1"],{maxBuffer:64*64*3,windowsHide:true});
      const preview=sample(image),rendered=sample(output),off=sample(controlVideo);
      const partialPixels=sample(partialVideo,0),partialDifference=rendered.reduce((sum,value,i)=>sum+Math.abs(value-partialPixels[i]!),0)/rendered.length;
      t.diagnostic(JSON.stringify({partialVsFullMeanRgb:partialDifference,partialReadbackBytes:partialPixels.length}));
      assert.ok(partialDifference<5,`exportação de um quadro perdeu a estabilização: ${partialDifference}`);
      const renderEffect=rendered.reduce((sum,value,i)=>sum+Math.abs(value-off[i]!),0)/rendered.length;
      const previewEffect=preview.reduce((sum,value,i)=>sum+Math.abs(value-off[i]!),0)/preview.length;
      t.diagnostic(JSON.stringify({renderEffectMeanRgb:renderEffect,previewVsOffMeanRgb:previewEffect}));
      assert.ok(renderEffect>8 && previewEffect>8,"a estabilização deve alterar o quadro na prévia e na exportação");
      const mean=preview.reduce((sum,value,i)=>sum+Math.abs(value-rendered[i]!),0)/preview.length;
      t.diagnostic(JSON.stringify({previewVsRenderMeanRgb:mean,readbackBytes:preview.length+rendered.length}));
      assert.ok(mean<15,`prévia diverge da estabilização exportada: ${mean}`);
      for(const frame of [0,6,8,18,Math.ceil(1.25*frameRate-1e-9)-1]){
        await page.evaluate(async (frame,frameRate)=>{const ff=(window as any).__ff;await ff.seek(frame*1000/frameRate);await ff.settle();},frame,frameRate);
        const frameImage=join(dir,`preview-${frame}.png`);await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:frameImage});
        const actual=sample(frameImage),expected=sample(output,Math.max(0,frame/frameRate-.0001));
        const difference=actual.reduce((sum,value,i)=>sum+Math.abs(value-expected[i]!),0)/actual.length;
        t.diagnostic(JSON.stringify({frame,previewVsRenderMeanRgb:difference,readbackBytes:actual.length+expected.length}));
        assert.ok(difference<15,`prévia diverge no quadro ${frame}: ${difference}`);
      }
      const disable=await fetch(new URL("/api/clips/v",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({attributes:{"data-video-stabilize":"0"}})});
      assert.equal(disable.status,200,await disable.clone().text());
      await page.goto(new URL("preview",studio.url).href,{timeout:90000});
      const disabledProxy=await page.evaluate(async frameRate=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(12*1000/frameRate);await ff.settle();const media=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement | HTMLImageElement;return {src:media.src,tag:media.tagName};},frameRate);
      assert.equal(disabledProxy.tag,interpolated ? "VIDEO" : "IMG");
      assert.notEqual(disabledProxy.src,originalProxy);
      await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
      const disabledImage=join(dir,"disabled.png");await (await page.$('[data-ff-media="v"]'))!.screenshot({path:disabledImage});
      const disabled=sample(disabledImage),disabledDifference=disabled.reduce((sum,value,i)=>sum+Math.abs(value-off[i]!),0)/disabled.length;
      t.diagnostic(JSON.stringify({disabledPreviewVsRenderMeanRgb:disabledDifference,disabledReadbackBytes:disabled.length}));
      assert.ok(disabledDifference<15,`desligar estabilização não restaurou o quadro: ${disabledDifference}`);
      assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
      await page.goto(new URL("preview",studio.url).href,{timeout:90000});
      const restored=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;return (document.querySelector('[data-ff-media="v"]') as HTMLVideoElement).src;});
      assert.equal(restored,originalProxy);
      if(interpolated || mode === "normal"){
        const checkFrame=interpolated ? 18 : 8;
        const trim=await fetch(new URL("/api/clips/v/trim",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({start:.25})});
        assert.equal(trim.status,200,await trim.clone().text());
        const trimmedVideo=join(dir,"trimmed.mp4");
        const trimmed=await renderComposition({entry,outPath:trimmedVideo,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"high",targetVideoBitrate:4_000_000,workers:1,loudness:false,frameRange:{startFrame:checkFrame,endFrame:checkFrame+1}});
        assert.equal(trimmed.videoRoute,"cef-vulkan");
        const before=sample(output,checkFrame/frameRate-.0001),after=sample(trimmedVideo,0);
        const difference=before.reduce((sum,value,i)=>sum+Math.abs(value-after[i]!),0)/before.length;
        t.diagnostic(JSON.stringify({trimmedRenderMeanRgbDifference:difference,trimReadbackBytes:before.length+after.length}));
        assert.ok(difference<5,`aparo alterou a estabilização no trecho preservado: ${difference}`);
        await page.goto(new URL("preview",studio.url).href,{timeout:90000});
        const trimmedProxy=await page.evaluate(async (frame,frameRate)=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(frame*1000/frameRate);await ff.settle();const media=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;return {tag:media.tagName,src:media.src};},checkFrame,frameRate);
        assert.equal(trimmedProxy.tag,"VIDEO","aparo deve preservar a prévia estabilizada");
        assert.equal(trimmedProxy.src,originalProxy,"aparo deve reutilizar a janela original do proxy");
        await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
        const trimmedImage=join(dir,"trimmed-preview.png");await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:trimmedImage});
        const trimmedPreview=sample(trimmedImage),beforePreview=sample(join(dir,`preview-${checkFrame}.png`));
        const previewDifference=beforePreview.reduce((sum,value,i)=>sum+Math.abs(value-trimmedPreview[i]!),0)/beforePreview.length;
        t.diagnostic(JSON.stringify({trimmedPreviewMeanRgbDifference:previewDifference,trimPreviewReadbackBytes:beforePreview.length+trimmedPreview.length}));
        assert.ok(previewDifference<1,`aparo alterou a prévia estabilizada: ${previewDifference}`);
        if(mode === "normal"){
          const endTrim=await fetch(new URL("/api/clips/v",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({attributes:{"data-duration":"0.75"}})});
          assert.equal(endTrim.status,200,await endTrim.clone().text());
          await page.goto(new URL("preview",studio.url).href,{timeout:90000});
          const endProxy=await page.evaluate(async frameRate=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(8*1000/frameRate);await ff.settle();return (document.querySelector('[data-ff-media="v"]') as HTMLVideoElement).src;},frameRate);
          assert.equal(endProxy,originalProxy);
          const saved=await readFile(entry,"utf8");
          const tooLong=await fetch(new URL("/api/clips/v",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({attributes:{"data-duration":"1.01"}})});
          assert.equal(tooLong.status,400);assert.equal(await readFile(entry,"utf8"),saved);
          const restore=await fetch(new URL("/api/clips/v",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({attributes:{"data-duration":"1"}})});
          assert.equal(restore.status,200,await restore.clone().text());
          assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
          assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
        }
      }
      if(mode === "normal"){
        assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
        const split=await fetch(new URL("/api/clips/v/split",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({at:.5})});
        assert.equal(split.status,200,await split.clone().text());
        const composition=await (await fetch(new URL("/api/composition",studio.url))).json() as {clips:Array<{id:string;tag:string}>};
        const videos=composition.clips.filter(clip=>clip.tag==="video");assert.equal(videos.length,2);
        await page.goto(new URL("preview",studio.url).href,{timeout:90000});
        await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
        for(const [frame,clipId] of [[8,videos[0]!.id],[18,videos[1]!.id]] as const){
          const result=await page.evaluate(async (frame,rate,id)=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(frame*1000/rate);await ff.settle();const media=document.querySelector(`[data-ff-media="${id}"]`) as HTMLVideoElement;return {tag:media.tagName,src:media.src};},frame,frameRate,clipId);
          assert.equal(result.tag,"VIDEO");assert.equal(result.src,originalProxy,"divisão deve manter a janela original");
          const img=join(dir,`split-${frame}.png`);await (await page.$(`video[data-ff-media="${clipId}"]`))!.screenshot({path:img});
          const before=sample(join(dir,`preview-${frame}.png`)),after=sample(img);
          const difference=before.reduce((sum,value,i)=>sum+Math.abs(value-after[i]!),0)/before.length;
          t.diagnostic(JSON.stringify({splitFrame:frame,splitPreviewMeanRgbDifference:difference,splitReadbackBytes:before.length+after.length}));
          assert.ok(difference<1,`divisão alterou a prévia no quadro ${frame}: ${difference}`);
        }
        const splitVideo=join(dir,"split.mp4");
        const splitRender=await renderComposition({entry,outPath:splitVideo,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"high",targetVideoBitrate:4_000_000,workers:1,loudness:false,frameRange:{startFrame:8,endFrame:19}});
        assert.equal(splitRender.videoRoute,"cef-vulkan");
        for(const frame of [8,18]){
          const before=sample(output,frame/frameRate-.0001),after=sample(splitVideo,Math.max(0,(frame-8)/frameRate-.0001));
          const difference=before.reduce((sum,value,i)=>sum+Math.abs(value-after[i]!),0)/before.length;
          t.diagnostic(JSON.stringify({splitFrame:frame,splitRenderMeanRgbDifference:difference,splitRenderReadbackBytes:before.length+after.length}));
          assert.ok(difference<5,`divisão alterou o render no quadro ${frame}: ${difference}`);
        }
        assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
        const firstEndTrim=await fetch(new URL("/api/clips/v",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({attributes:{"data-duration":"0.75"}})});
        assert.equal(firstEndTrim.status,200,await firstEndTrim.clone().text());
        await page.goto(new URL("preview",studio.url).href,{timeout:90000});
        const firstEndProxy=await page.evaluate(async frameRate=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(12*1000/frameRate);await ff.settle();return (document.querySelector('[data-ff-media="v"]') as HTMLVideoElement).src;},frameRate);
        assert.equal(firstEndProxy,originalProxy,"primeiro aparo final deve preservar a janela de estabilização");
      }
    } finally {await browser.close();await studio.close();}
  });
});

test("EDT-152: prévia estabilizada com vídeo real", { timeout: 180_000 }, async t => {
  const input=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  await withTempDir("ff-stabilization-real-preview-",async dir=>{
    const {ffmpeg}=await resolveFfmpeg(),entry=join(dir,"index.html"),output=join(dir,"out.mp4");
    await copyFile(input,join(dir,"source.mov"));
    const combined=process.env.FRANKFRAMES_STABILIZE_COMBINED === "1" ? `${process.env.FRANKFRAMES_STABILIZE_DENOISE === "0" ? "" : 'data-video-denoise="4"'} data-video-grade='{"contrast":0.15,"temperature":0.12}'` : "";
    const speed=process.env.FRANKFRAMES_STABILIZE_NORMAL === "1" ? `data-offset="${process.env.FRANKFRAMES_STABILIZE_OFFSET ?? "0"}" data-playback-rate="${process.env.FRANKFRAMES_STABILIZE_RATE ?? "1"}"` : `data-offset="0.5" data-playback-rate="0.5" data-frame-interpolation="medium"`;
    const reverse=process.env.FRANKFRAMES_STABILIZE_REVERSE === "1" ? 'data-playback-reverse="true"' : "";
    const voice=process.env.FRANKFRAMES_STABILIZE_VOICE === "1";
    if(voice) execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=330:sample_rate=48000:duration=2","-y",join(dir,"music.wav")],{windowsHide:true});
    const music=voice ? '<audio data-clip-id="music" src="music.wav" data-duration="1" data-audio-role="music"></audio>' : "";
    const frameRate=process.env.FRANKFRAMES_STABILIZE_NTSC === "1" ? 30000/1001 : 24;
    const fpsText=process.env.FRANKFRAMES_STABILIZE_NTSC === "1" ? "30000/1001" : "24";
    await writeFile(entry,`<style>html,body{margin:0}main{position:relative;width:640px;height:360px}</style><main data-composition-id="c" data-width="640" data-height="360" data-fps="${fpsText}" data-duration="1" data-audio-normalization="false">${music}<video data-clip-id="v" src="source.mov" ${speed} ${reverse} ${voice ? 'data-audio-role="voice"' : ""} data-duration="1" data-video-stabilize="60" ${combined} style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`);
    const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"cache")});
    const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu"],defaultViewport:{width:640,height:360}});
    try {
      const page=await browser.newPage(),response=await page.goto(new URL("preview",studio.url).href,{timeout:90000});
      assert.equal(response?.status(),200,await page.evaluate(()=>document.body.innerText));
      await page.waitForFunction("window.__ff && window.__ff.ready");
      await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
      assert.equal(await page.$eval('[data-ff-media="v"]',el=>el.tagName),"VIDEO");
      const originalProxy=await page.$eval('video[data-ff-media="v"]',el=>(el as HTMLVideoElement).src);
      const result=await renderComposition({entry,outPath:output,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false});
      assert.equal(result.videoRoute,"cef-vulkan");
      const sample=(file:string,seek?:number)=>execFileSync(ffmpeg,["-v","error",...(seek===undefined?[]:["-ss",String(seek)]),"-i",file,"-vf","scale=64:36,format=rgb24","-frames:v","1","-f","rawvideo","pipe:1"],{maxBuffer:64*36*3,windowsHide:true});
      for(const frame of [0,6,12,18,Math.ceil(frameRate-1e-9)-1]){
        await page.evaluate(async (frame,frameRate)=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(frame*1000/frameRate);await ff.settle();},frame,frameRate);
        const png=join(dir,`preview-${frame}.png`);await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:png});
        const a=sample(png),b=sample(output,Math.max(0,frame/frameRate-.0001));
        const mean=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
        t.diagnostic(JSON.stringify({frame,previewVsRenderMeanRgb:mean,readbackBytes:a.length+b.length}));
        assert.ok(mean<15,`quadro real ${frame} diverge: ${mean}`);
      }
      const audioSrc=await page.evaluate(()=>(window as any).__ffPreviewAudio?.src as string | undefined);
      assert.ok(audioSrc,"o mix de prévia deve estar disponível");
      const audioResponse=await fetch(new URL(audioSrc,studio.url));assert.equal(audioResponse.status,200);
      const previewAudio=join(dir,"preview.wav");await writeFile(previewAudio,Buffer.from(await audioResponse.arrayBuffer()));
      const pcm=(file:string,start=0.5)=>execFileSync(ffmpeg,["-v","error","-ss",String(start),"-i",file,"-t","0.25","-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:48000,windowsHide:true});
      const a=pcm(previewAudio),b=pcm(output);assert.equal(a.length,b.length);
      let delta=0,signal=0;for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=b.readInt16LE(i);delta+=Math.abs(x-y);signal+=Math.abs(x);}
      t.diagnostic(JSON.stringify({audioSamples:a.length/2,meanDifference:delta/(a.length/2),meanSignal:signal/(a.length/2)}));
      assert.ok(signal>0 && delta/signal<.1,"áudio da prévia e da exportação divergiu");
      if(process.env.FRANKFRAMES_STABILIZE_TRIM_CHECK === "1"){
        const trim=await fetch(new URL("/api/clips/v/trim",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({start:.25})});
        assert.equal(trim.status,200,await trim.clone().text());
        await page.goto(new URL("preview",studio.url).href,{timeout:90000});
        const trimmedProxy=await page.evaluate(async frameRate=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(18*1000/frameRate);await ff.settle();const media=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;return {tag:media.tagName,src:media.src};},frameRate);
        assert.equal(trimmedProxy.tag,"VIDEO");assert.equal(trimmedProxy.src,originalProxy);
        await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
        const trimmedImage=join(dir,"trimmed.png");await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:trimmedImage});
        const before=sample(join(dir,"preview-18.png")),after=sample(trimmedImage);
        const difference=before.reduce((sum,value,i)=>sum+Math.abs(value-after[i]!),0)/before.length;
        t.diagnostic(JSON.stringify({trimmedPreviewMeanRgbDifference:difference,trimReadbackBytes:before.length+after.length}));
        assert.ok(difference<1,`aparo alterou a prévia real: ${difference}`);
        const partial=join(dir,"trimmed.mp4"),range=await renderComposition({entry,outPath:partial,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange:{startFrame:18,endFrame:18+Math.ceil(.25*frameRate)}});
        assert.equal(range.videoRoute,"cef-vulkan");
        const originalFrame=sample(output,18/frameRate-.0001),trimmedFrame=sample(partial,0);
        const renderDifference=originalFrame.reduce((sum,value,i)=>sum+Math.abs(value-trimmedFrame[i]!),0)/originalFrame.length;
        t.diagnostic(JSON.stringify({trimmedRenderMeanRgbDifference:renderDifference,trimRenderReadbackBytes:originalFrame.length+trimmedFrame.length}));
        assert.ok(renderDifference<5,`aparo alterou o render real: ${renderDifference}`);
        const trimmedAudioSrc=await page.evaluate(()=>(window as any).__ffPreviewAudio?.src as string | undefined);assert.ok(trimmedAudioSrc);
        const trimmedAudioResponse=await fetch(new URL(trimmedAudioSrc,studio.url));assert.equal(trimmedAudioResponse.status,200);
        const trimmedWav=join(dir,'trimmed-preview.wav');await writeFile(trimmedWav,Buffer.from(await trimmedAudioResponse.arrayBuffer()));
        const beforePcm=pcm(previewAudio,18/frameRate),afterPcm=pcm(trimmedWav,18/frameRate);assert.equal(beforePcm.length,afterPcm.length);
        let pcmDiff=0,pcmLevel=0;for(let i=0;i<beforePcm.length;i+=2){const x=beforePcm.readInt16LE(i),y=afterPcm.readInt16LE(i);pcmDiff+=Math.abs(x-y);pcmLevel+=Math.abs(x);}
        t.diagnostic(JSON.stringify({trimPreviewPcmSamples:beforePcm.length/2,meanDifference:pcmDiff/(beforePcm.length/2),meanSignal:pcmLevel/(beforePcm.length/2)}));
        assert.ok(pcmLevel>0 && pcmDiff/pcmLevel<.01,'aparo alterou o PCM preservado da prévia');
        const audioAt=(file:string,start:number)=>execFileSync(ffmpeg,["-v","error",...(start>0 ? ["-ss",String(start)] : []),"-i",file,"-t","0.25","-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:48000,windowsHide:true});
        const originalAudio=audioAt(output,18/frameRate),trimmedAudio=audioAt(partial,0);assert.equal(originalAudio.length,trimmedAudio.length);
        const prefix=[];for(let begin=0;begin<4096;begin+=512){let d=0,s=0;for(let i=begin;i<begin+512;i++){const x=originalAudio.readInt16LE(i*2),y=trimmedAudio.readInt16LE(i*2);d+=Math.abs(x-y);s+=Math.abs(x);}prefix.push({begin,difference:d/512,signal:s/512});}t.diagnostic(JSON.stringify({aacPrefix:prefix}));
        const blocks=[];for(let begin=0;begin<originalAudio.length/2;begin+=3000){let full=0,partial=0,between=0,signal=0;const end=Math.min(begin+3000,originalAudio.length/2);for(let i=begin;i<end;i++){const x=beforePcm.readInt16LE(i*2),y=originalAudio.readInt16LE(i*2),z=trimmedAudio.readInt16LE(i*2);full+=Math.abs(x-y);partial+=Math.abs(x-z);between+=Math.abs(y-z);signal+=Math.abs(x);}blocks.push({begin,count:end-begin,full:full/(end-begin),partial:partial/(end-begin),between:between/(end-begin),signal:signal/(end-begin)});}t.diagnostic(JSON.stringify({aacBlocks:blocks}));
        let diff=0,level=0;for(let i=0;i<originalAudio.length;i+=2){const x=originalAudio.readInt16LE(i),y=trimmedAudio.readInt16LE(i);diff+=Math.abs(x-y);level+=Math.abs(x);}
        t.diagnostic(JSON.stringify({trimAudioSamples:originalAudio.length/2,meanDifference:diff/(originalAudio.length/2),meanSignal:level/(originalAudio.length/2)}));
        assert.ok(prefix[0]!.signal>0 && prefix[0]!.difference/prefix[0]!.signal<.1,"início AAC do trecho divergiu do master");
        assert.ok(level>0 && diff/level<.1,"aparo alterou o áudio preservado");
        if(process.env.FRANKFRAMES_STABILIZE_SLIP_CHECK === "1"){
          const {revision}=await (await fetch(new URL('/api/composition',studio.url))).json() as {revision:string};
          const slip=await fetch(new URL('/api/clips/adjust-timeline',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({clipId:'v',mode:'slip',frames:3,revision})});
          assert.equal(slip.status,200,await slip.clone().text());
          await page.goto(new URL('preview',studio.url).href,{timeout:90000});
          const tag=await page.evaluate(async rate=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(18*1000/rate);await ff.settle();return document.querySelector('[data-ff-media="v"]')?.tagName;},frameRate);
          assert.equal(tag,'VIDEO');await page.addStyleTag({content:'[data-ff-ui]{visibility:hidden!important}'});
          const png=join(dir,'slip-preview.png');await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:png});
          const video=join(dir,'slip.mp4');const rendered=await renderComposition({entry,outPath:video,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false,frameRange:{startFrame:18,endFrame:19}});
          assert.equal(rendered.videoRoute,'cef-vulkan');
          const a=sample(png),b=sample(video,0),mean=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
          t.diagnostic(JSON.stringify({slipPreviewVsRenderMeanRgb:mean,readbackBytes:a.length+b.length}));
          assert.ok(mean<15,`prévia após slip divergiu do render: ${mean}`);
          assert.equal((await fetch(new URL('/api/undo',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,200);
        }
        if(process.env.FRANKFRAMES_STABILIZE_DISABLE_AFTER_TRIM === "1"){
          const disable=await fetch(new URL("/api/clips/v",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({attributes:{"data-video-stabilize":"0"}})});
          assert.equal(disable.status,200,await disable.clone().text());
          await page.goto(new URL("preview",studio.url).href,{timeout:90000});
          const tag=await page.evaluate(async frameRate=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(18*1000/frameRate);await ff.settle();return document.querySelector('[data-ff-media="v"]')?.tagName;},frameRate);
          assert.equal(tag,"IMG");
          await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
          const image=join(dir,"trimmed-off.png");await (await page.$('[data-ff-media="v"]'))!.screenshot({path:image});
          const offOutput=join(dir,"trimmed-off.mp4");
          const offResult=await renderComposition({entry,outPath:offOutput,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange:{startFrame:18,endFrame:19}});
          assert.equal(offResult.videoRoute,"cef-vulkan");
          const a=sample(image),b=sample(offOutput,0),offDifference=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
          t.diagnostic(JSON.stringify({disabledAfterTrimPreviewVsRenderMeanRgb:offDifference,readbackBytes:a.length+b.length}));
          assert.ok(offDifference<15,`prévia e render divergem após desligar a estabilização: ${offDifference}`);
          assert.equal((await fetch(new URL("/api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
        }
      }
      if(process.env.FRANKFRAMES_STABILIZE_SPLIT_CHECK === "1"){
        const split=await fetch(new URL("/api/clips/v/split",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({at:.5})});
        assert.equal(split.status,200,await split.clone().text());
        const composition=await (await fetch(new URL("/api/composition",studio.url))).json() as {clips:Array<{id:string;tag:string}>};
        const videos=composition.clips.filter(clip=>clip.tag==="video");assert.equal(videos.length,2);
        await page.goto(new URL("preview",studio.url).href,{timeout:90000});await page.addStyleTag({content:"[data-ff-ui]{visibility:hidden!important}"});
        for(const [frame,id] of [[6,videos[0]!.id],[18,videos[1]!.id]] as const){
          const state=await page.evaluate(async (frame,rate,id)=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(frame*1000/rate);await ff.settle();const media=document.querySelector(`[data-ff-media="${id}"]`) as HTMLVideoElement;return {tag:media.tagName,src:media.src};},frame,frameRate,id);
          assert.equal(state.tag,"VIDEO");assert.equal(state.src,originalProxy);
          const png=join(dir,`split-${frame}.png`);await (await page.$(`video[data-ff-media="${id}"]`))!.screenshot({path:png});
          const before=sample(join(dir,`preview-${frame}.png`)),after=sample(png),difference=before.reduce((sum,value,i)=>sum+Math.abs(value-after[i]!),0)/before.length;
          t.diagnostic(JSON.stringify({splitFrame:frame,splitPreviewMeanRgbDifference:difference,splitReadbackBytes:before.length+after.length}));
          assert.ok(difference<1,`divisão alterou prévia real ${frame}: ${difference}`);
        }
        const splitVideo=join(dir,"split.mp4"),range=await renderComposition({entry,outPath:splitVideo,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange:{startFrame:6,endFrame:24}});
        assert.equal(range.videoRoute,"cef-vulkan");
        for(const frame of [6,18]){
          const before=sample(output,Math.max(0,frame/frameRate-.0001)),after=sample(splitVideo,Math.max(0,(frame-6)/frameRate-.0001));
          const difference=before.reduce((sum,value,i)=>sum+Math.abs(value-after[i]!),0)/before.length;
          t.diagnostic(JSON.stringify({splitFrame:frame,splitRenderMeanRgbDifference:difference,splitRenderReadbackBytes:before.length+after.length}));
          assert.ok(difference<5,`divisão alterou render real ${frame}: ${difference}`);
        }
        const splitPcm=(file:string,start:number)=>execFileSync(ffmpeg,["-v","error","-ss",String(start),"-i",file,"-t","0.5","-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:96000,windowsHide:true});
        const before=splitPcm(output,6/frameRate),after=splitPcm(splitVideo,0);assert.equal(before.length,after.length);
        let diff=0,level=0;for(let i=0;i<before.length;i+=2){const x=before.readInt16LE(i),y=after.readInt16LE(i);diff+=Math.abs(x-y);level+=Math.abs(x);}
        t.diagnostic(JSON.stringify({splitAudioSamples:before.length/2,meanDifference:diff/(before.length/2),meanSignal:level/(before.length/2)}));
        assert.ok(level>0 && diff/level<.1,"divisão alterou o áudio preservado");
      }
    } finally {await browser.close();await studio.close();}
  });
});

test("estabilização reduz tremor no MP4, reinicia no corte e preserva a fase da seleção", { timeout: 180_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em uma GPU NVIDIA");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-stabilization-gpu-", async dir => {
    const entry = join(dir, "index.html");
    const source = join(dir, "source.mp4");
    const hw = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
    const dx = "if(eq(mod(N,4),1),6,if(eq(mod(N,4),2),-4,if(eq(mod(N,4),3),4,0)))";
    const dy = "if(eq(mod(N,4),1),-4,if(eq(mod(N,4),3),2,0))";
    const x = "floor((X-(" + dx + "))/8)", y = "floor((Y-(" + dy + "))/8)";
    const textured = "64+mod(abs(sin(" + x + "*12.9898+" + y + "*78.233+if(gte(N,16),43.1,0)))*43758.5453,1)*120";
    const luma = "if(between(Y,112,137)*between(X,25+4*N,60+4*N),225," + textured + ")";
    execFileSync(ffmpeg, ["-v", "error", ...hw, "-f", "lavfi", "-i", "color=s=256x256:r=24:d=1.5,geq=lum='" + luma + "':cb=128:cr=128",
      "-vf", "format=nv12,hwupload", "-an", "-c:v", "av1_vulkan", "-b:v", "4M", source], { stdio: "pipe" });
    const native = await measureCameraMotion(ffmpeg, source, fps, 0, 30, dir);
    assert.deepEqual(native.slice(1, 5).map(change => change?.map(value => value * 128)), [[3, -2], [-5, 2], [4, 1], [-2, -1]]);
    assert.equal(native[16], null, "troca de plano deve interromper a trajetória");
    const render = async (name: string, strength: number, frameRange?: { startFrame: number; endFrame: number }) => {
      const outPath = join(dir, name + ".mp4");
      await writeFile(entry, html('data-video-stabilize="' + strength + '"'));
      const messages: string[] = [];
      const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "high",
        targetVideoBitrate: 4_000_000, workers: 1, onProgress: (_, __, message) => { if (message) messages.push(message); }, ...(frameRange ? { frameRange } : {}) });
      assert.equal(result.videoRoute, "cef-vulkan");
      assert.equal(result.frames, frameRange ? frameRange.endFrame - frameRange.startFrame : 30);
      assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join("\n"));
      return outPath;
    };
    const off = await render("original", 0);
    const on = await render("estabilizado", 100);
    const tremor = async (file: string) => {
      const motion = await measureCameraMotion(ffmpeg, file, fps, 0, 30, dir);
      const changes = motion.filter((change): change is NonNullable<typeof change> => change !== null);
      assert.ok(changes.length >= 26, JSON.stringify(motion));
      return changes.reduce((sum, [x, y]) => sum + Math.hypot(x, y) * 128, 0) / changes.length;
    };
    const before = await tremor(off), after = await tremor(on);
    t.diagnostic("média de deslocamento entre quadros na imagem de análise: " + before.toFixed(2) + " px → " + after.toFixed(2) + " px");
    assert.ok(after < before * 0.6, "estabilização deve reduzir o deslocamento médio em pelo menos 40%");

    const selected = await render("trecho", 100, { startFrame: 10, endFrame: 18 });
    const sample = (file: string, frame: number) => execFileSync(ffmpeg, ["-v", "error", ...hw,
      "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", String(Math.max(0, frame / 24 - 0.0001)), "-i", file,
      "-map", "0:v:0", "-vf", "scale_vulkan=w=16:h=16,hwdownload,format=nv12", "-frames:v", "1", "-f", "rawvideo", "-"], { maxBuffer: 512 });
    for (const frame of [0, 3, 7]) {
      const full = sample(on, 10 + frame), part = sample(selected, frame);
      assert.equal(full.length, 384); assert.equal(part.length, 384);
      assert.ok(full.reduce((sum, value, i) => sum + Math.abs(value - part[i]!), 0) / full.length < 3, "seleção moveu a fase do quadro " + frame);
    }
  });
});
