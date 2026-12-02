// FrankFrames — proprietário. Ver LICENSE na raiz.
// Benchmark opt-in do EDT-133; não altera a rota de produção.
import { createHash } from "node:crypto";
import { copyFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import puppeteer from "puppeteer-core";
import { assetPath, resolveChrome } from "@frankframes/engine";
import { analyzeFaces, serveVisionAnalysis } from "../../packages/producer/src/face-analysis.ts";
import type { FaceAnalysis } from "../../packages/producer/src/face-analysis.ts";
import { BrowserDecoderEvidence } from "../../packages/producer/src/browser-decoder-evidence.ts";
import { withVideoGpuSlot } from "../../packages/producer/src/gpu-slot.ts";
import { withTempDir } from "../test-support/temp.ts";

const [fileArg, startArg = "1", durationArg = "60"] = process.argv.slice(2);
const start = Number(startArg), duration = Number(durationArg);
if (!fileArg || !Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0)
  throw new Error("uso: node scripts/bench/face-seek-vs-sequential.ts <vídeo> [início] [duração]");
const file = resolve(fileArg);
const model = await readFile(assetPath("models", "face", "blaze_face_full_range.tflite"));
if (createHash("sha256").update(model).digest("hex") !== "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b")
  throw new Error("modelo facial ausente ou com hash diferente");
const chrome = await resolveChrome();
if (!chrome.pinned) throw new Error("o benchmark exige o Chrome pinado");

async function seekRun(): Promise<{ seconds: number; detectionSeconds: number; analysis: FaceAnalysis }> {
  const started = performance.now();
  const html = '<!doctype html><script type="module">import {FaceDetector,FilesetResolver} from "/vision.mjs";window.ffFace={FaceDetector,FilesetResolver}</script>';
  const server = await serveVisionAnalysis(file, model, html);
  try {
    const browser = await puppeteer.launch({executablePath:chrome.path,headless:"shell",args:["--disable-software-rasterizer","--disable-background-networking",...(process.platform === "win32" ? ["--use-angle=d3d11"] : ["--enable-gpu"])]});
    try {
      const page=await browser.newPage(), session=await page.createCDPSession(), players=new Map<string,BrowserDecoderEvidence>();
      session.on("Media.playerPropertiesChanged",event=>{let player=players.get(event.playerId);if(!player){player=new BrowserDecoderEvidence(event.playerId);players.set(event.playerId,player);}player.observe(event);});
      await session.send("Media.enable");
      await page.goto(server.url); await page.waitForFunction("window.ffFace !== undefined");
      const adapter = await page.evaluate(async()=>{
        const gl=document.createElement("canvas").getContext("webgl2"),debug=gl?.getExtension("WEBGL_debug_renderer_info");
        const name=debug?String(gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL)):"";
        if(!name || /swiftshader|llvmpipe|software|basic render/i.test(name))throw new Error("WebGL sem GPU de hardware");
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
        const video=document.createElement("video");video.muted=true;video.preload="auto";video.id="ff-bench-video";document.body.append(video);
        const loaded=new Promise<void>((done,reject)=>{video.onloadeddata=()=>done();video.onerror=()=>reject(new Error("vídeo indisponível"));});
        video.src="/video";await loaded;return name;
      });
      let decoder="";
      for(let i=0;i<40;i++) {
        const observed=[...players.values()].map(player=>player.result());
        if(observed.some(item=>item.state==="software"))throw new Error("decoder software detectado; benchmark interrompido");
        const gpu=observed.filter(item=>item.state==="hardware" && item.decoder);
        if(gpu.length===1){decoder=gpu[0]!.decoder!;break;}
        await new Promise(done=>setTimeout(done,50));
      }
      if(!decoder)throw new Error("decoder de hardware não comprovado; benchmark interrompido");
      const detectionStarted=performance.now();
      const analysis=await page.evaluate(async(startTime,seconds,renderer,decoderName)=>{
        const video=document.getElementById("ff-bench-video") as HTMLVideoElement;
        if(startTime+seconds>video.duration+0.001)throw new Error("trecho excede duração da fonte");
        const api=(window as unknown as {ffFace:Pick<typeof import("@mediapipe/tasks-vision"),"FaceDetector"|"FilesetResolver">}).ffFace;
        const detector=await api.FaceDetector.createFromOptions(await api.FilesetResolver.forVisionTasks("/wasm"),{baseOptions:{delegate:"GPU",modelAssetPath:"/model"},runningMode:"VIDEO",minDetectionConfidence:0.45,minSuppressionThreshold:0.3});
        try {
          const samples=[];
          for(let i=0;i*0.25<seconds;i++) {
            const time=i*0.25,target=startTime+time;
            if(Math.abs(video.currentTime-target)>0.0001){
              const seek=new Promise<void>((done,reject)=>{const timer=setTimeout(()=>reject(new Error("seek excedeu prazo")),20000);video.addEventListener("seeked",()=>{clearTimeout(timer);done();},{once:true});});
              video.currentTime=target;await seek;
            }
            const detections=detector.detectForVideo(video,i*250).detections;
            const faces=detections.flatMap(({boundingBox:box,categories})=>box?[{x:box.originX/video.videoWidth,y:box.originY/video.videoHeight,width:box.width/video.videoWidth,height:box.height/video.videoHeight,score:categories[0]?.score??0}]:[]);
            samples.push({time,faces});
          }
          return {aspect:video.videoWidth/video.videoHeight,duration:seconds,adapter:renderer,videoDecoder:decoderName,samples};
        } finally {detector.close();}
      },start,duration,adapter,decoder);
      if([...players.values()].some(player=>player.result().state==="software"))throw new Error("decoder mudou para software durante a análise");
      return {seconds:(performance.now()-started)/1000,detectionSeconds:(performance.now()-detectionStarted)/1000,analysis};
    } finally { await browser.close(); }
  } finally { await server.close(); }
}

await withVideoGpuSlot(() => withTempDir("ff-face-seek-bench-",async dir=>{
  const actual = await realpath(dir), parent = await realpath(tmpdir()), within = relative(parent, actual);
  if (!within || isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`)) throw new Error("diretório temporário fora da pasta esperada");
  const runs=[];
  for(let i=0;i<2;i++) {
    const seek=await seekRun(), copy=join(dir,`source-${i}.mp4`); await copyFile(file,copy);
    const started=performance.now(), analysis=await analyzeFaces(copy,start,duration), seconds=(performance.now()-started)/1000;
    let countMismatch=0, pairs=0, centerDistance=0;
    for(let n=0;n<analysis.samples.length;n++) {
      const a=[...seek.analysis.samples[n]!.faces].sort((x,y)=>x.x-y.x),b=[...analysis.samples[n]!.faces].sort((x,y)=>x.x-y.x);
      if(a.length!==b.length)countMismatch++;
      for(let j=0;j<Math.min(a.length,b.length);j++){centerDistance+=Math.hypot(a[j]!.x+a[j]!.width/2-b[j]!.x-b[j]!.width/2,a[j]!.y+a[j]!.height/2-b[j]!.y-b[j]!.height/2);pairs++;}
    }
    runs.push({seekSeconds:seek.seconds,seekDetectionSeconds:seek.detectionSeconds,sequentialSeconds:seconds,seekDecoder:seek.analysis.videoDecoder,sequentialDecoder:analysis.videoDecoder,adapter:analysis.adapter,samples:analysis.samples.length,seekDetections:seek.analysis.samples.reduce((n,s)=>n+s.faces.length,0),sequentialDetections:analysis.samples.reduce((n,s)=>n+s.faces.length,0),countMismatch,meanCenterDistance:pairs?centerDistance/pairs:null});
  }
  process.stdout.write(JSON.stringify({input:file,start,duration,model:"BlazeFace full range",runs},null,2)+"\n");
}));
