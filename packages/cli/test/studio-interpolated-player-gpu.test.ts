// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import type { Browser } from "puppeteer-core";
import { injectEngine, probeVideoWithAudio, resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { streamStudioMedia } from "../src/studio-media-stream.ts";
import { startStudio } from "../src/studio-server.ts";

async function assertGpuBrowser(browser: Browser): Promise<void> {
  const session=await browser.target().createCDPSession();
  try {
    const info=await session.send("SystemInfo.getInfo");
    const status=info.gpu.featureStatus as Record<string,string>;
    assert.ok(info.gpu.devices.some(device=>device.vendorId===0x10de),"Chrome não identificou a GPU NVIDIA");
    assert.equal(status.gpu_compositing,"enabled");assert.equal(status.video_decode,"enabled");
  } finally {await session.detach();}
}

test("EDT-153: player busca proxy AV1 nos dois sentidos e mantém áudio desligado", {timeout:120_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const {ffmpeg}=await resolveFfmpeg(),chrome=await resolveChrome(),dir=await tempDir(t,"ff-player-proxy-");
  const media=join(dir,"media"); await mkdir(join(media,"p"),{recursive:true});
  execFileSync(ffmpeg,["-v","error","-init_hw_device","vulkan=ffgpu:NVIDIA","-filter_hw_device","ffgpu","-f","lavfi","-i","testsrc2=size=256x144:rate=48:duration=1","-vf","format=nv12,hwupload","-c:v","av1_vulkan","-bf","0","-movflags","+faststart","-y",join(media,"p","proxy.mp4")],{windowsHide:true});
  const html='<html><head></head><body><main data-composition-id="c" data-duration="1"><video data-clip-id="v" data-ff-start="0" data-ff-end="1" style="width:256px;height:144px"></video></main></body></html>';
  const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox","--enable-gpu"]});
  try {
    await assertGpuBrowser(browser);
    for(const reverse of [false,true]){
      const manifest={fps:{num:24,den:1},clips:[{clipId:"v",dir:"p",start:0,duration:1,offset:0,playbackRate:.5,frameCount:48,videoProxy:{fps:48,elapsed:.25},...(reverse ? {reversePlayback:true as const} : {})}]};
      const streams=new Set<Promise<void>>();
      const server=createServer((req,res)=>{
        if(req.url==="/__ff_media/p/proxy.mp4") { void streamStudioMedia(req,res,join(media,"p","proxy.mp4"),"video/mp4",streams,true); return; }
        res.writeHead(200,{"Content-Type":"text/html"}).end(injectEngine(html,{manifest,fontsBase:null}));
      });
      await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
      try {
        const page=await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
        await page.waitForFunction("window.__ff && window.__ff.ready");
        for(const time of [.1,.8,.3]){
          const result=await page.evaluate(async time=>{
            const clock=(window as any).__ff; await clock.ready; await clock.seek(time*1000);
            const video=document.querySelector('video[data-ff-media="v"]') as HTMLVideoElement;
            return {time:video.currentTime,duration:video.duration,clock:clock.now(),muted:video.muted,paused:video.paused,ready:video.readyState};
          },time);
          const frame=Math.floor((.25+time)*.5*48+1e-9),expected=((reverse ? 47-frame : frame)+.1)/48;
          assert.ok(Math.abs(result.time-expected)<.001,JSON.stringify({reverse,time,expected,result}));
          assert.equal(result.muted,true); assert.equal(result.paused,true); assert.ok(result.ready>=2);
        }
        await page.close();
      } finally {server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error ? reject(error) : resolve()));}
    }
  } finally {await browser.close();}
});

test("EDT-153: Studio apresenta proxy interpolado no player e serve intervalos", {timeout:120_000}, async t => {
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !source) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-studio-interpolated-player-");
  if(process.env.FRANKFRAMES_ACCEPTANCE_ROTATE==="1"){
    const pair=await resolveFfmpeg();
    execFileSync(pair.ffmpeg,["-v","error","-i",source,"-map","0:v:0","-c","copy","-metadata:s:v:0","rotate=90","-y",join(dir,"source.mov")],{windowsHide:true});
    assert.equal(Math.abs((await probeVideoWithAudio(pair.ffprobe,join(dir,"source.mov"))).video.rotation),90);
  } else await copyFile(source,join(dir,"source.mov"));
  const entry=join(dir,"index.html");
  const useLut=process.env.FRANKFRAMES_ACCEPTANCE_LUT==="1";
  if(useLut) await writeFile(join(dir,"look.cube"),"LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n");
  const grade=useLut ? `data-video-grade='{"contrast":0.25,"temperature":0.12,"lut":{"src":"look.cube","strength":0.5}}'` : process.env.FRANKFRAMES_ACCEPTANCE_GRADE==="1" ? `data-video-grade='{"contrast":0.25,"temperature":0.12}'` : "";
  const denoise=process.env.FRANKFRAMES_ACCEPTANCE_DENOISE==="1" ? 'data-video-denoise="10"' : "";
  const withAudio=process.env.FRANKFRAMES_ACCEPTANCE_AUDIO==="1";
  await writeFile(entry,`<html><head><style>html,body{margin:0}main{position:relative;width:640px;height:360px}</style></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="24" data-duration="1" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-start="0" data-duration="1" data-playback-rate="0.5" data-frame-interpolation="medium" ${withAudio ? "" : 'data-has-audio="false"'} ${grade} ${denoise} style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body></html>`);
  const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"proxy"),audioCacheDir:join(dir,"audio")});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu","--autoplay-policy=no-user-gesture-required"]});
  try {
    await assertGpuBrowser(browser);
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);
    const mediaSession=await page.createCDPSession();const mediaProperties:Record<string,string>={};
    mediaSession.on("Media.playerPropertiesChanged",event=>{for(const property of event.properties) mediaProperties[property.name]=property.value;});
    await mediaSession.send("Media.enable");
    await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    await page.waitForFunction("window.__ff && window.__ff.ready");
    const result=await page.evaluate(async()=>{
      const clock=(window as any).__ff;await clock.ready;await clock.seek(500);
      const element=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;
      return {tag:element.tagName,src:element.src,time:element.currentTime,muted:element.muted};
    });
    assert.equal(result.tag,"VIDEO"); assert.equal(result.muted,true); assert.match(result.src,/\/proxy\.mp4$/);
    assert.ok(Math.abs(result.time-(12.1/48))<.001,JSON.stringify(result));
    t.diagnostic(JSON.stringify({browserMediaPropertyKeys:Object.keys(mediaProperties),browserMediaProperties:Object.fromEntries(Object.entries(mediaProperties).filter(([key])=>/decoder|hardware|platform/i.test(key)))}));
    if(process.env.FRANKFRAMES_SEEK_BENCHMARK==="1"){
      const durations:number[]=[];
      for(let i=0;i<30;i++){
        const frame=(i*7)%23,start=performance.now();
        await page.evaluate(async frame=>{const ff=(window as any).__ff;await ff.seek(frame*1000/24);await ff.settle();},frame);
        durations.push(performance.now()-start);
      }
      const sorted=[...durations].sort((a,b)=>a-b);
      t.diagnostic(JSON.stringify({seekCount:durations.length,medianMs:sorted[15],p95Ms:sorted[Math.ceil(sorted.length*.95)-1],maxMs:sorted.at(-1),scope:"fonte curta, sem carga adicional; inclui espera de pintura e automação"}));
      await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.seek(500);await ff.settle();});
    }
    const screenshot=join(dir,"preview.png");
    await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:screenshot});
    const rendered=join(dir,"render.mp4");
    const exportResult=await renderComposition({entry,outPath:rendered,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange:{startFrame:12,endFrame:withAudio ? 18 : 13}});
    assert.equal(exportResult.videoRoute,"cef-vulkan");
    const {ffmpeg}=await resolveFfmpeg();
    const sample=(file:string)=>execFileSync(ffmpeg,["-v","error","-i",file,"-vf","scale=64:36,format=rgb24","-frames:v","1","-f","rawvideo","pipe:1"],{maxBuffer:64*36*3,windowsHide:true});
    const previewPixels=sample(screenshot),renderPixels=sample(rendered);
    assert.equal(previewPixels.length,renderPixels.length);
    const meanDifference=previewPixels.reduce((sum,value,i)=>sum+Math.abs(value-renderPixels[i]!),0)/previewPixels.length;
    t.diagnostic(JSON.stringify({previewVsExportMeanRgbDifference:meanDifference,readbackBytes:previewPixels.length+renderPixels.length}));
    assert.ok(meanDifference<20,`prévia difere da exportação: ${meanDifference}`);
    if(useLut){
      const control=join(dir,"without-lut.html"),controlVideo=join(dir,"without-lut.mp4");
      await writeFile(control,(await readFile(entry,"utf8")).replace(grade,`data-video-grade='{"contrast":0.25,"temperature":0.12}'`));
      const controlRender=await renderComposition({entry:control,outPath:controlVideo,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange:{startFrame:12,endFrame:13}});
      assert.equal(controlRender.videoRoute,"cef-vulkan");
      const controlPixels=sample(controlVideo);
      const effect=renderPixels.reduce((sum,value,i)=>sum+Math.abs(value-controlPixels[i]!),0)/renderPixels.length;
      t.diagnostic(JSON.stringify({lutEffectMeanRgbDifference:effect,controlReadbackBytes:controlPixels.length}));
      assert.ok(effect>3,`controle sem LUT não apresentou diferença suficiente: ${effect}`);
    }
    if(withAudio){
      const audioSrc=await page.evaluate(()=>(window as any).__ffPreviewAudio?.src as string | undefined);
      assert.ok(audioSrc,"mix de áudio não foi preparado");
      const audioResponse=await fetch(new URL(audioSrc,studio.url));assert.equal(audioResponse.status,200);
      const previewAudio=join(dir,"preview.wav");await writeFile(previewAudio,Buffer.from(await audioResponse.arrayBuffer()));
      const pcm=(file:string,start:number)=>execFileSync(ffmpeg,["-v","error","-ss",String(start),"-i",file,"-t","0.25","-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:48000,windowsHide:true});
      const a=pcm(previewAudio,.5),b=pcm(rendered,0);assert.equal(a.length,b.length);let difference=0,signal=0;
      for(let i=0;i<a.length;i+=2){const x=a.readInt16LE(i),y=b.readInt16LE(i);difference+=Math.abs(x-y);signal+=Math.abs(x);}
      t.diagnostic(JSON.stringify({audioSamples:a.length/2,meanDifference:difference/(a.length/2),meanSignal:signal/(a.length/2)}));
      assert.ok(signal>0 && difference/signal<.10,"áudio da prévia diverge da exportação");
      await page.evaluate(()=>{(window as any).__ff.startLive(0);});
      const state=await page.evaluate(async()=>{const ff=(window as any).__ff;await new Promise(resolve=>ff.realSetTimeout(resolve,400));const audio=ff.audioState();const now=ff.now();const video=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;const position=video.currentTime;ff.stopLive();return {audio,now,position};});
      const videoLagMs=Math.abs((state.position-.1/48)/.5*1000-state.now);
      t.diagnostic(JSON.stringify({audioDriftMs:state.audio.driftMs,videoLagMs,checks:state.audio.checks}));
      assert.equal(state.audio.status,"ready");assert.equal(state.audio.playing,true);assert.ok(state.audio.checks>=1);
      assert.ok(videoLagMs<1000/24,`prévia atrasada ${videoLagMs}ms`);
      assert.ok(Math.abs(state.audio.driftMs)<1000/24,`áudio fora de sincronia ${state.audio.driftMs}ms`);
    }
    const response=await fetch(result.src,{headers:{Range:"bytes=0-63"}});
    assert.equal(response.status,206);assert.equal((await response.arrayBuffer()).byteLength,64);
    const trimmed=await fetch(new URL("api/clips/v/trim",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({start:.25})});
    assert.equal(trimmed.status,200,await trimmed.clone().text());
    await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    const trimmedResult=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(500);await ff.settle();const video=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;return {src:video.src,time:video.currentTime};});
    assert.equal(trimmedResult.src,result.src);assert.ok(Math.abs(trimmedResult.time-result.time)<.001);
    const trimmedImage=join(dir,"trimmed.png");await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:trimmedImage});
    const trimmedPixels=sample(trimmedImage),trimError=previewPixels.reduce((sum,value,i)=>sum+Math.abs(value-trimmedPixels[i]!),0)/previewPixels.length;
    t.diagnostic(JSON.stringify({trimmedPreviewMeanDifference:trimError}));assert.ok(trimError<1,`aparo mudou o quadro: ${trimError}`);
    assert.equal((await fetch(new URL("api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
    const {revision}=await (await fetch(new URL("api/composition",studio.url))).json() as {revision:string};
    const reversed=await fetch(new URL("api/clips/v/direction",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({reverse:true,revision})});
    assert.equal(reversed.status,200,await reversed.clone().text());
    await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    const reverseResult=await page.evaluate(async()=>{
      const clock=(window as any).__ff;await clock.ready;await clock.seek(500);
      const video=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;
      return {tag:video.tagName,src:video.src,time:video.currentTime};
    });
    assert.equal(reverseResult.tag,"VIDEO");assert.ok(Math.abs(reverseResult.time-(11.1/48))<.001,JSON.stringify(reverseResult));
    const reverseImage=join(dir,"reverse.png");await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:reverseImage});
    const reverseTrim=await fetch(new URL("api/clips/v/trim",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({start:.25})});
    assert.equal(reverseTrim.status,200,await reverseTrim.clone().text());
    await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    const afterReverseTrim=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(500);await ff.settle();const video=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;return {src:video.src,time:video.currentTime};});
    assert.equal(afterReverseTrim.src,reverseResult.src);assert.ok(Math.abs(afterReverseTrim.time-reverseResult.time)<.001);
    const reverseTrimImage=join(dir,"reverse-trim.png");await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:reverseTrimImage});
    const reversePixels=sample(reverseImage),reverseTrimPixels=sample(reverseTrimImage);
    const reverseTrimError=reversePixels.reduce((sum,value,i)=>sum+Math.abs(value-reverseTrimPixels[i]!),0)/reversePixels.length;
    t.diagnostic(JSON.stringify({reverseTrimPreviewMeanDifference:reverseTrimError}));assert.ok(reverseTrimError<1,`aparo invertido mudou o quadro: ${reverseTrimError}`);
    assert.equal((await fetch(new URL("api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
    let currentProxySrc=reverseResult.src;
    if(useLut){
      await writeFile(join(dir,"look.cube"),"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n");
      await page.goto(new URL("preview",studio.url).href,{timeout:90000});
      const changedLutSrc=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(500);await ff.settle();return (document.querySelector('[data-ff-media="v"]') as HTMLVideoElement).src;});
      assert.notEqual(changedLutSrc,reverseResult.src,"alteração da LUT deve gerar proxy novo");
      currentProxySrc=changedLutSrc;
      const changedImage=join(dir,"changed-lut.png");await (await page.$('video[data-ff-media="v"]'))!.screenshot({path:changedImage});
      const changedPixels=sample(changedImage),change=reversePixels.reduce((sum,value,i)=>sum+Math.abs(value-changedPixels[i]!),0)/reversePixels.length;
      t.diagnostic(JSON.stringify({changedLutMeanRgbDifference:change,readbackBytes:changedPixels.length}));
      assert.ok(change>3,`trocar LUT não alterou a prévia suficientemente: ${change}`);
    }
    await appendFile(join(dir,"source.mov"),Buffer.from("changed"));
    assert.equal((await fetch(currentProxySrc,{headers:{Range:"bytes=0-63"}})).status,409);
    await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    const refreshed=await page.evaluate(async()=>{
      const clock=(window as any).__ff;await clock.ready;await clock.seek(500);
      return (document.querySelector('[data-ff-media="v"]') as HTMLVideoElement).src;
    });
    assert.notEqual(refreshed,currentProxySrc);
    assert.equal((await fetch(refreshed,{headers:{Range:"bytes=0-63"}})).status,206);
    await page.close();
  } finally {await browser.close();await studio.close();}
});

test("EDT-153: prévia interpolada preserva sobreposição e máscara", {timeout:120_000}, async t => {
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !source) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-interpolated-overlay-");await copyFile(source,join(dir,"source.mov"));
  const entry=join(dir,"index.html"),overlay=JSON.stringify({rect:[.2,.2,.6,.6],opacity:.7,blur:3,mask:{shape:"ellipse",rect:[.1,.1,.8,.8],feather:.2}});
  const grade=process.env.FRANKFRAMES_ACCEPTANCE_GRADE==="1" ? `data-video-grade='{"contrast":0.25,"temperature":0.12}'` : "";
  await writeFile(entry,`<html><head><style>html,body{margin:0}main{position:relative;width:640px;height:360px;overflow:hidden}</style></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="24" data-duration="1"><video data-clip-id="base" data-track="0" src="source.mov" data-duration="1" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><video data-clip-id="top" data-track="2" src="source.mov" data-duration="1" data-playback-rate="0.5" data-frame-interpolation="medium" data-has-audio="false" ${grade} data-video-overlay='${overlay}' style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body></html>`);
  const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"proxy"),audioCacheDir:join(dir,"audio")});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu"]});
  try {
    await assertGpuBrowser(browser);
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    const top=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(500);await ff.settle();const el=document.querySelector('[data-ff-media="top"]')!;return {tag:el.tagName,mask:getComputedStyle(el).maskImage,opacity:getComputedStyle(el).opacity};});
    assert.equal(top.tag,"VIDEO");assert.match(top.mask,/gradient/);assert.equal(top.opacity,"0.7");
    const screenshot=join(dir,"preview.png");await page.screenshot({path:screenshot,clip:{x:0,y:0,width:640,height:360}});
    await page.$eval('[data-ff-media="top"]',el=>(el as HTMLElement).style.setProperty("mask-image","none","important"));
    const withoutMask=join(dir,"without-mask.png");await page.screenshot({path:withoutMask,clip:{x:0,y:0,width:640,height:360}});
    const rendered=join(dir,"render.mp4"),result=await renderComposition({entry,outPath:rendered,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"draft",workers:1,loudness:false,frameRange:{startFrame:12,endFrame:13}});
    assert.equal(result.videoRoute,"cef-vulkan");
    const {ffmpeg}=await resolveFfmpeg(),sample=(file:string)=>execFileSync(ffmpeg,["-v","error","-i",file,"-vf","scale=64:36,format=rgb24","-frames:v","1","-f","rawvideo","pipe:1"],{maxBuffer:64*36*3,windowsHide:true});
    const a=sample(screenshot),b=sample(rendered);assert.equal(a.length,b.length);
    const error=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
    const unmasked=sample(withoutMask),maskEffect=a.reduce((sum,value,i)=>sum+Math.abs(value-unmasked[i]!),0)/a.length;
    t.diagnostic(JSON.stringify({overlayMeanRgbDifference:error,maskEffect,readbackBytes:a.length+b.length+unmasked.length}));
    assert.ok(error<20,`sobreposição da prévia diverge: ${error}`);
    assert.ok(maskEffect>.1,`controle sem máscara não alterou suficientemente a imagem: ${maskEffect}`);
    await page.close();
  } finally {await browser.close();await studio.close();}
});

test("EDT-153: prévia interpolada reduz ruído e desfaz a alteração", {timeout:120_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const dir=await tempDir(t,"ff-interpolated-denoise-"),{ffmpeg}=await resolveFfmpeg(),source=join(dir,"source.mp4");
  execFileSync(ffmpeg,["-v","error","-init_hw_device","vulkan=ffgpu:NVIDIA","-filter_hw_device","ffgpu","-f","lavfi","-i","color=c=gray:s=256x256:r=24:d=2,noise=alls=50:allf=t+u:all_seed=21","-vf","format=nv12,hwupload","-an","-c:v","av1_vulkan","-b:v","4M","-y",source],{windowsHide:true});
  const entry=join(dir,"index.html");
  await writeFile(entry,'<html><head><style>html,body{margin:0}main{position:relative;width:256px;height:256px}</style></head><body><main data-composition-id="c" data-width="256" data-height="256" data-fps="24" data-duration="1"><video data-clip-id="v" src="source.mp4" data-duration="1" data-playback-rate="0.5" data-frame-interpolation="medium" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body></html>');
  const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"proxy"),audioCacheDir:join(dir,"audio")});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu"]});
  try{
    await assertGpuBrowser(browser);
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);
    const snapshot=async(name:string)=>{
      await page.goto(new URL("preview",studio.url).href,{timeout:90000});
      const src=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(250);await ff.settle();return (document.querySelector('[data-ff-media="v"]') as HTMLVideoElement).src;});
      const path=join(dir,name+".png");await page.screenshot({path,clip:{x:16,y:16,width:32,height:32}});
      const values=execFileSync(ffmpeg,["-v","error","-i",path,"-pix_fmt","gray","-f","rawvideo","pipe:1"],{maxBuffer:1024,windowsHide:true});
      const mean=values.reduce((sum,value)=>sum+value,0)/values.length;
      const deviation=Math.sqrt(values.reduce((sum,value)=>sum+(value-mean)**2,0)/values.length);
      return {src,deviation};
    };
    const before=await snapshot("before");
    const edit=await fetch(new URL("api/clips/v",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({attributes:{"data-video-denoise":"10"}})});
    assert.equal(edit.status,200,await edit.clone().text());
    const after=await snapshot("after");assert.notEqual(after.src,before.src);
    t.diagnostic(JSON.stringify({before:before.deviation,after:after.deviation,readbackBytes:2048}));
    assert.ok(after.deviation<before.deviation*.85,"o filtro deve reduzir o ruído na prévia");
    assert.equal((await fetch(new URL("api/undo",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,200);
    const restored=await snapshot("restored");assert.equal(restored.src,before.src);
    assert.ok(Math.abs(restored.deviation-before.deviation)<.01);
    await page.close();
  } finally {await browser.close();await studio.close();}
});

test("EDT-153: prévia interpolada acompanha quadros do render em movimento", {timeout:180_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const dir=await tempDir(t,"ff-interpolated-motion-"),{ffmpeg}=await resolveFfmpeg(),source=join(dir,"source.mp4");
  const luma="if(between(Y,80,140),if(between(X,25+9*N,65+9*N),222,if(between(X,200-6*N,240-6*N),140,32)),32)";
  execFileSync(ffmpeg,["-v","error","-init_hw_device","vulkan=ffgpu:NVIDIA","-filter_hw_device","ffgpu","-f","lavfi","-i",`color=s=256x256:r=24:d=2,geq=lum='${luma}':cb=128:cr=128`,"-vf","format=nv12,hwupload","-an","-c:v","av1_vulkan","-b:v","4M","-y",source],{windowsHide:true});
  const entry=join(dir,"index.html");
  const reverse=process.env.FRANKFRAMES_ACCEPTANCE_REVERSE==="1" ? 'data-playback-reverse="true"' : "";
  await writeFile(entry,`<html><head><style>html,body{margin:0}main{position:relative;width:256px;height:256px}</style></head><body><main data-composition-id="c" data-width="256" data-height="256" data-fps="24" data-duration="1"><video data-clip-id="v" src="source.mp4" data-duration="1" data-playback-rate="0.5" data-frame-interpolation="medium" data-has-audio="false" ${reverse} style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body></html>`);
  const rendered=join(dir,"render.mp4"),result=await renderComposition({entry,outPath:rendered,gpu:"hardware",vram:true,strictVram:true,codec:"av1",preset:"high",workers:1,loudness:false});
  assert.equal(result.videoRoute,"cef-vulkan");assert.equal(result.frames,24);
  const hw=["-init_hw_device","vulkan=ffgpu:NVIDIA","-filter_hw_device","ffgpu","-hwaccel","vulkan","-hwaccel_device","ffgpu","-hwaccel_output_format","vulkan"];
  const raw=execFileSync(ffmpeg,["-v","error",...hw,"-i",rendered,"-vf","scale_vulkan=w=64:h=64,hwdownload,format=nv12","-frames:v","24","-f","rawvideo","pipe:1"],{maxBuffer:24*6144,windowsHide:true});
  assert.equal(raw.length,24*6144);
  const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"proxy"),audioCacheDir:join(dir,"audio")});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu"]});
  try{
    await assertGpuBrowser(browser);
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    const errors:number[]=[],nearest:number[]=[];
    const reference=(frame:number)=>raw.subarray(frame*6144,frame*6144+4096);
    const difference=(a:Buffer,b:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
    for(const frame of [3,6,9,12,15,18]){
      await page.evaluate(async frame=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(frame*1000/24);await ff.settle();},frame);
      const shot=join(dir,`frame-${frame}.png`);await page.screenshot({path:shot,clip:{x:0,y:0,width:256,height:256}});
      const pixels=execFileSync(ffmpeg,["-v","error","-i",shot,"-vf","scale=64:64,format=gray","-frames:v","1","-f","rawvideo","pipe:1"],{maxBuffer:4096,windowsHide:true});
      for(let i=0;i<pixels.length;i++) pixels[i]=Math.round(16+pixels[i]!*219/255);
      const choices=[frame-1,frame,frame+1].map(index=>({index,error:difference(pixels,reference(index))})).sort((a,b)=>a.error-b.error);
      errors.push(difference(pixels,reference(frame)));nearest.push(choices[0]!.index-frame);
    }
    t.diagnostic(JSON.stringify({meanLumaDifferences:errors,nearestOffsets:nearest,renderReadbackBytes:raw.length,previewReadbackBytes:6*4096}));
    assert.ok(errors.every(error=>error<12),"a prévia deve manter a aparência dos quadros exportados");
    assert.ok(nearest.every(offset=>offset===0),"cada quadro deve corresponder ao mesmo instante da exportação");
    await page.close();
  } finally {await browser.close();await studio.close();}
});
