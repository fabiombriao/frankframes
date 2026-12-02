// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { editMulticam, renderComposition, renderPreviewAudio, resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { syncMulticamAudio } from "../src/studio-multicam.ts";
import { startStudio } from "../src/studio-server.ts";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { planVideoFrames } from "../../producer/src/video-timing.ts";

const fps = 30;
const rate = 16_000;
const mainClip = '<video data-clip-id="cam" src="assets/main.mp4" data-start="0" data-duration="8" data-offset="0.5" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video>';
const authored = '<main data-composition-id="podcast" data-width="256" data-height="256" data-fps="30" data-duration="8">' + mainClip + '</main>';

function voiceLikePcm(delay = 0, gain = 1, quiet = false): Buffer {
  const duration = 9.5;
  const samples = Math.round((duration + delay) * rate);
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(samples * 2, 40);
  let seed = 41;
  let envelope = 0;
  for (let i = 0; i < duration * rate && !quiet; i++) {
    if (i % 640 === 0) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      envelope = ((seed / 2 ** 32) ** 1.7) * 22_000;
    }
    const sample = Math.round(envelope * gain * Math.sin(i * 2 * Math.PI * 212 / rate));
    data.writeInt16LE(sample, 44 + (Math.round(delay * rate) + i) * 2);
  }
  return data;
}

test("sincronismo de áudio encontra os dois sinais do deslocamento e recusa silêncio", async () => {
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-multicam-audio-", async dir => {
    const a = join(dir, "a.wav"), b = join(dir, "b.wav"), silent = join(dir, "silence.wav");
    await Promise.all([writeFile(a, voiceLikePcm()), writeFile(b, voiceLikePcm(0.73, 0.45)), writeFile(silent, voiceLikePcm(0, 1, true))]);
    const signal = new AbortController().signal;
    for (const [main, other, shift] of [[a, b, 0.73], [b, a, -0.73]] as const) {
      const alignment = await syncMulticamAudio(ffmpeg, main, other, 0.5, 8, signal);
      assert.ok(alignment && Math.abs(alignment.shift - shift) <= 0.01, JSON.stringify(alignment));
    }
    assert.equal(await syncMulticamAudio(ffmpeg, a, silent, 0.5, 8, signal), null);
  });
});

test("multicâmera preserva quadros temporais e fala de A001 nas trocas", {timeout:180_000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video)return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const pair=await resolveFfmpeg();
  await withTempDir("ff-multicam-moving-gpu-",async dir=>{
    const entry=join(dir,"index.html"),main=join(dir,"main.mov"),alt=join(dir,"alt.mov");
    await copyFile(video,main);await copyFile(video,alt);
    const source='<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="2" data-audio-normalization="false"><video data-clip-id="cam" src="main.mov" data-start="0" data-duration="2" data-offset="0.1" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
    await writeFile(entry,source);const studio=await startStudio({entry,rememberProject:false});
    try{
      const before=join(dir,"before.mp4"),after=join(dir,"after.mp4");
      const render=(outPath:string)=>renderComposition({entry,outPath,codec:"av1",preset:"draft",gpu:"hardware",vram:true,strictVram:true,workers:1,loudness:false});
      assert.equal((await render(before)).videoRoute,"cef-vulkan");
      const revision=((await (await fetch(new URL("/api/composition",studio.url))).json()) as {revision:string}).revision;
      const response=await fetch(new URL("/api/multicam/apply",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({clipId:"cam",alternate:"alt.mov",revision,shift:0,frames:[15,30,45],startWithAlternate:false})});
      assert.equal(response.status,200,await response.clone().text());
      const original=loadComposition(source).clips[0]!,segments=loadComposition(await readFile(entry,"utf8")).clips.filter(clip=>clip.tag==="video"),fps={num:30,den:1};
      const frameAt=(clip:typeof original,n:number)=>{const plan=planVideoFrames({...clip,start:clip.start!,duration:clip.end!-clip.start!},fps,n,n+1,0);return plan.seekFrame+plan.requested[0]!.raw;};
      for(let n=0;n<60;n++){
        const segment=segments.find(clip=>clip.start!<=n/30+1e-8&&clip.end!>n/30+1e-8);assert.ok(segment,`quadro ${n}`);
        assert.equal(frameAt(segment,n),frameAt(original,n),`fonte no quadro ${n}`);
      }
      assert.equal((await render(after)).videoRoute,"cef-vulkan");
      const comparison=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0,14,15,29,30,44,45,59]},pair);
      assert.ok(comparison.scenes.every(scene=>scene.minimumFrameDb==="inf"||Number(scene.minimumFrameDb)>=35),JSON.stringify(comparison.scenes));
      const difference=(candidateFrame:number,referenceFrame:number)=>{
        const graph=`[0:v]trim=start_frame=${candidateFrame}:end_frame=${candidateFrame+1},setpts=PTS-STARTPTS[a];[1:v]trim=start_frame=${referenceFrame}:end_frame=${referenceFrame+1},setpts=PTS-STARTPTS[b];[a][b]blend_vulkan=all_mode=difference,libplacebo=w=16:h=16:format=rgba,hwdownload,format=rgba[out]`;
        const bytes=execFileSync(pair.ffmpeg,["-v","error","-xerror","-init_hw_device","vulkan=vk:NVIDIA","-filter_hw_device","vk","-hwaccel","vulkan","-hwaccel_device","vk","-hwaccel_output_format","vulkan","-i",after,"-hwaccel","vulkan","-hwaccel_device","vk","-hwaccel_output_format","vulkan","-i",before,"-filter_complex",graph,"-map","[out]","-frames:v","1","-f","rawvideo","pipe:1"],{maxBuffer:4096,windowsHide:true});
        assert.equal(bytes.length,1024);let total=0;for(let i=0;i<bytes.length;i+=4)total+=bytes[i]!+bytes[i+1]!+bytes[i+2]!;return total;
      };
      for(const frame of [20,35,50]){
        const values=[difference(frame,frame-1),difference(frame,frame),difference(frame,frame+1)];
        t.diagnostic(JSON.stringify({frame,neighborDifference:values,readbackBytes:3072}));
        assert.ok(values[1]!<=Math.min(values[0]!,values[2]!),`possível deslocamento no quadro ${frame}: ${values}`);
      }
      const pcm=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000,windowsHide:true});
      const a=pcm(before),b=pcm(after);assert.ok(a.length>100000);assert.deepEqual(b,a);
      t.diagnostic(JSON.stringify({scenes:comparison.scenes,readbackBytes:comparison.videoReadbackBytes,audioSamples:a.length/2,audioIdentical:true}));
    } finally {await studio.close();}
  });
});

test("multicâmera preserva quadros de fonte temporal com FPS diferente", {timeout:180_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1")return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para usar CEF/Vulkan");
  const {ffmpeg}=await resolveFfmpeg();
  await withTempDir("ff-multicam-signal-gpu-",async dir=>{
    const colors=["230,25,25","25,230,25","25,25,230","230,230,25","230,25,230","25,230,230","25,25,25"];
    const keys=Array.from({length:60},(_,i)=>`${i*100/60}%{background:rgb(${colors[i%colors.length]})}`).join("");
    const signal=join(dir,"signal.html"),signalVideo=join(dir,"signal.mp4"),main=join(dir,"main.mp4"),alt=join(dir,"alt.mp4"),delayed=join(dir,"delayed.mp4"),voice=join(dir,"voice.wav");
    await writeFile(signal,`<style>html,body{margin:0}@keyframes signal{${keys}}.signal{position:absolute;inset:0;animation:signal 2.5s steps(1,end) infinite}</style><main data-composition-id="signal" data-width="256" data-height="256" data-fps="24" data-duration="2.5"><div class="signal" data-clip-id="signal" data-duration="2.5"></div></main>`);
    const gpu={gpu:"hardware" as const,vram:true,strictVram:true,codec:"av1" as const,preset:"draft" as const,workers:1,loudness:false as const};
    assert.equal((await renderComposition({entry:signal,outPath:signalVideo,...gpu})).videoRoute,"cef-vulkan");
    await writeFile(voice,voiceLikePcm());
    execFileSync(ffmpeg,["-v","error","-i",signalVideo,"-i",voice,"-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-shortest",main],{windowsHide:true});
    await copyFile(main,alt);
    const source='<main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="1" data-audio-normalization="false"><video data-clip-id="cam" src="main.mp4" data-start="0" data-duration="1" data-offset="0.137" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
    const montage=editMulticam(source,{clipId:"cam",audioId:"sound",alternate:{src:"alt.mp4",duration:2.5,shift:0},startWithAlternate:false,cuts:[{time:1/30,id:"c1"},{time:10/30,id:"c2"},{time:20/30,id:"c3"}]});
    const render=async(name:string,markup:string)=>{const entry=join(dir,name+".html"),outPath=join(dir,name+".mp4");await writeFile(entry,markup);const result=await renderComposition({entry,outPath,...gpu});assert.equal(result.videoRoute,"cef-vulkan");return outPath;};
    const before=await render("before",source),after=await render("after",montage);
    const trace=(file:string)=>{const bytes=execFileSync(ffmpeg,["-v","error","-init_hw_device","vulkan=vk:NVIDIA","-filter_hw_device","vk","-hwaccel","vulkan","-hwaccel_device","vk","-hwaccel_output_format","vulkan","-i",file,"-vf","scale_vulkan=w=2:h=2,hwdownload,format=nv12","-frames:v","30","-f","rawvideo","pipe:1"],{maxBuffer:1024,windowsHide:true});assert.equal(bytes.length,180);return Array.from({length:30},(_,i)=>bytes[i*6]!);};
    const a=trace(before),b=trace(after);assert.ok(new Set(a).size>4,"a fonte precisa mudar ao longo do tempo");
    assert.ok(a.every((value,i)=>Math.abs(value-b[i]!)<8),`mudança inesperada de quadro: ${JSON.stringify({a,b})}`);
    execFileSync(ffmpeg,["-v","error","-xerror","-init_hw_device","vulkan=vk:NVIDIA","-filter_hw_device","vk","-hwaccel","vulkan","-hwaccel_device","vk","-hwaccel_output_format","vulkan","-i",signalVideo,"-i",voice,"-filter_complex","[0:v]tpad=start=12:start_mode=clone[v];[1:a]adelay=500:all=1[a]","-map","[v]","-map","[a]","-c:v","av1_vulkan","-bf","0","-c:a","aac","-shortest",delayed],{windowsHide:true});
    const alignment=await syncMulticamAudio(ffmpeg,main,delayed,0,2.5,new AbortController().signal);
    assert.ok(alignment&&Math.abs(alignment.shift-0.5)<=0.02,JSON.stringify(alignment));
    t.diagnostic(`Atraso sugerido pelo áudio: ${alignment.shift} s; confiança ${alignment.score}.`);
    const delayedMontage=editMulticam(source,{clipId:"cam",audioId:"sound",alternate:{src:"delayed.mp4",duration:3,shift:alignment.shift},startWithAlternate:false,cuts:[{time:1/30,id:"c1"},{time:10/30,id:"c2"},{time:20/30,id:"c3"}]});
    const shifted=trace(await render("shifted",delayedMontage));
    assert.ok(a.every((value,i)=>Math.abs(value-shifted[i]!)<8),`atraso compensado alterou quadros: ${JSON.stringify({a,shifted})}`);
    const wrongMontage=editMulticam(source,{clipId:"cam",audioId:"sound",alternate:{src:"delayed.mp4",duration:3,shift:0.5+1/24},startWithAlternate:false,cuts:[{time:1/30,id:"c1"},{time:10/30,id:"c2"},{time:20/30,id:"c3"}]});
    const wrong=trace(await render("wrong",wrongMontage));
    assert.ok(a.some((value,i)=>Math.abs(value-wrong[i]!)>=8),"o controle com atraso errado deve revelar dessincronização");
    const reverseSource=source.replace('data-offset="0.137"','data-offset="0.137" data-playback-rate="1.5" data-playback-reverse="true"');
    const reverseMontage=editMulticam(reverseSource,{clipId:"cam",audioId:"sound",alternate:{src:"delayed.mp4",duration:3,shift:alignment.shift},startWithAlternate:false,cuts:[{time:1/30,id:"c1"},{time:10/30,id:"c2"},{time:20/30,id:"c3"}]});
    const reverseBeforeFile=await render("reverse-before",reverseSource),reverseAfterFile=await render("reverse-after",reverseMontage);
    const reverseBefore=trace(reverseBeforeFile),reverseAfter=trace(reverseAfterFile);
    assert.ok(reverseBefore.every((value,i)=>Math.abs(value-reverseAfter[i]!)<8),`reversão ou velocidade alterou quadros: ${JSON.stringify({reverseBefore,reverseAfter})}`);
    const pcm=(file:string)=>execFileSync(ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:1_000_000,windowsHide:true});
    const audioBefore=pcm(reverseBeforeFile),audioAfter=pcm(reverseAfterFile);assert.ok(audioBefore.length>=90000&&audioBefore.some(byte=>byte!==0));assert.deepEqual(audioAfter,audioBefore);
    for(const reverse of [false,true]){
      const curve=`data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":1,"rate":1.5}]}'`;
      const curveSource=source.replace('data-offset="0.137"',`data-offset="0.137" ${curve} ${reverse?'data-playback-reverse="true"':''}`);
      const curveMontage=editMulticam(curveSource,{clipId:"cam",audioId:"sound",alternate:{src:"delayed.mp4",duration:3,shift:alignment.shift},startWithAlternate:false,cuts:[{time:1/30,id:"c1"},{time:10/30,id:"c2"},{time:20/30,id:"c3"}]});
      const one=await render(`curve-${reverse}-before`,curveSource),two=await render(`curve-${reverse}-after`,curveMontage);
      const visualBefore=trace(one),visualAfter=trace(two);
      assert.ok(visualBefore.every((value,i)=>Math.abs(value-visualAfter[i]!)<8),`curva reverse=${reverse}: ${JSON.stringify({visualBefore,visualAfter})}`);
      const audio=pcm(one);assert.ok(audio.length>=90000&&audio.some(byte=>byte!==0));assert.deepEqual(pcm(two),audio,`áudio curva reverse=${reverse}`);
    }
    t.diagnostic("300 quadros comparados por luminância reduzida; 1800 bytes lidos ao host.");
  });
});

test("montagem multicâmera exporta trocas no quadro e preserva a fala em CEF/Vulkan", { timeout: 180_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para rodar em GPU NVIDIA");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-multicam-gpu-", async dir => {
    const entry = join(dir, "index.html");
    const assets = join(dir, "assets");
    await mkdir(assets);
    await writeFile(entry, authored);
    const device = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
    const alternateFile = join(dir, "alternate.mp4");
    for (const [name, color, delay, gain] of [["main", "red", 0, 1], ["alternate", "blue", 0.73, 0.45]] as const) {
      const pcm = join(dir, name + ".wav");
      await writeFile(pcm, voiceLikePcm(delay, gain));
      execFileSync(ffmpeg, ["-v", "error", ...device, "-f", "lavfi", "-i", "color=" + color + ":s=256x256:r=30:d=10.5",
        "-i", pcm, "-map", "0:v", "-map", "1:a", "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-c:a", "aac",
        name === "main" ? join(assets, "main.mp4") : alternateFile], { stdio: "pipe" });
    }

    const chrome = await resolveChrome();
    const studio = await startStudio({ entry });
    try {
      const call = (path: string, body?: unknown) => fetch(new URL(path, studio.url), body === undefined ? undefined : {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const { revision } = await (await call("/api/composition")).json();
      const request = { clipId: "cam", alternate: "assets/alternate.mp4", revision };
      let shift = 0;
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        await page.setRequestInterception(true);
        page.on("request", req => {
          // A interface usa apenas o controle de busca aqui. Os pixels são verificados no render Vulkan abaixo.
          if (new URL(req.url()).pathname === "/preview") {
            void req.respond({ status: 200, contentType: "text/html", body: '<input data-ff-scrub type="range" value="0" min="0" max="239"><script>window.__ffPreviewMeta={fps:{num:30,den:1}};window.__ff={now:()=>Number(document.querySelector("[data-ff-scrub]").value)*1000/30,playing:()=>false};</script>' });
          } else void req.continue();
        });
        await page.goto(studio.url);
        await page.locator('.clip-bar[data-clip-id="cam"]').click();
        await page.locator("#multicamButton").click();
        await page.waitForFunction(() => document.querySelector("#multicamStatus")?.textContent?.includes("Importe"));
        const uploaded = page.waitForResponse(res => res.url().includes("libraryOnly=1"));
        await (await page.$("input#multicamFile"))!.uploadFile(alternateFile);
        const upload = await uploaded;
        assert.equal(upload.status(), 200, await page.$eval("#multicamDiagnostics", node => node.textContent ?? ""));
        await page.waitForFunction(() => document.querySelector<HTMLSelectElement>("#multicamAlternate")?.value === "assets/alternate.mp4");
        assert.equal(await readFile(entry, "utf8"), authored);
        assert.equal((await call("/api/multicam/apply", { ...request, shift: -3, frames: [30], startWithAlternate: true })).status, 400);
        assert.equal(await readFile(entry, "utf8"), authored);

        await page.locator("#multicamSync").click();
        await page.waitForFunction(() => document.querySelector("#multicamStatus")?.textContent?.includes("Deslocamento sugerido"));
        shift = await page.$eval("#multicamShift", input => (input as HTMLInputElement).valueAsNumber);
        assert.ok(Math.abs(shift - 0.73) <= 0.02, String(shift));
        for (const [i, seconds] of [2, 4, 6].entries()) {
          await page.$eval("#timecode", (element, second) => {
            const input = element as HTMLInputElement;
            input.focus();
            input.value = "00:00:0" + second + ":00";
            input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          }, seconds);
          await page.waitForFunction(frame => document.querySelector<HTMLIFrameElement>("#player")?.contentDocument
            ?.querySelector<HTMLInputElement>("[data-ff-scrub]")?.value === String(frame), {}, seconds * fps);
          await page.locator("#multicamAdd").click();
          await page.waitForFunction(count => document.querySelectorAll("#multicamCuts li").length === count, {}, i + 1);
        }
        assert.deepEqual(await page.$$eval("#multicamCuts li button:first-child", items => items.map(item => item.textContent)), [
          "00:00:02:00 · Segunda câmera", "00:00:04:00 · Principal", "00:00:06:00 · Segunda câmera",
        ]);
        assert.equal(await readFile(entry, "utf8"), authored);
        const applied = page.waitForResponse(res => res.url().endsWith("/api/multicam/apply"));
        await page.locator("#multicamApply").click();
        const save = await applied;
        assert.equal(save.status(), 200, await page.$eval("#multicamDiagnostics", node => node.textContent ?? ""));
        await page.waitForFunction(() => !document.querySelector<HTMLDialogElement>("#multicamDialog")!.open);
      } finally { await browser.close(); }
      const montage = await readFile(entry, "utf8");
      const after = loadComposition(montage);
      assert.equal(after.clips.filter(c => c.hasAudio).length, 1);
      assert.deepEqual(after.clips.filter(c => c.tag === "video").map(c => [c.start, Math.round(c.offset * 1000)]),
        [[0, 500], [2, 2500 + Math.round(shift * 1000)], [4, 4500], [6, 6500 + Math.round(shift * 1000)]]);

      const mix = async (composition: typeof after) => {
        const preview = await renderPreviewAudio({ ffmpeg, cacheDir: join(dir, "cache"), prepared: { composition, entryDir: dir, seconds: 8 } });
        assert.ok(preview && "file" in preview);
        return preview.file;
      };
      const mainMix = await mix(loadComposition(authored));
      assert.deepEqual(await readFile(await mix(after)), await readFile(mainMix), "o WAV deve ser idêntico em todos os quadros");

      const outPath = join(dir, "out.mp4");
      const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true,
        codec: "av1", workers: 1, preset: "draft", loudness: false });
      assert.equal(result.videoRoute, "cef-vulkan");
      assert.equal(result.frames, 8 * fps);
      const muxSync = await syncMulticamAudio(ffmpeg, mainMix, outPath, 0, 8, new AbortController().signal);
      assert.ok(muxSync && Math.abs(muxSync.shift) < 1 / fps && muxSync.score > 0.9, JSON.stringify(muxSync));
      for (const [frame, blue] of [[59, false], [60, true], [119, true], [120, false], [179, false], [180, true]] as const) {
        const sample = execFileSync(ffmpeg, ["-v", "error", ...device, "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan",
          "-ss", String(frame / fps - 0.0001), "-i", outPath, "-map", "0:v:0", "-vf", "libplacebo=w=2:h=2:format=rgba,hwdownload,format=rgba",
          "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
        assert.equal(sample.length, 16);
        assert.ok((blue ? sample[2]! - sample[0]! : sample[0]! - sample[2]!) > 130, "cor incorreta no quadro " + frame);
      }
      const undo = await call("/api/undo", {});
      assert.equal(undo.status, 200, await undo.clone().text());
      assert.equal(await readFile(entry, "utf8"), authored);
      const redo = await call("/api/redo", {});
      assert.equal(redo.status, 200, await redo.clone().text());
      assert.equal(await readFile(entry, "utf8"), montage);
    } finally { await studio.close(); }
  });
});
