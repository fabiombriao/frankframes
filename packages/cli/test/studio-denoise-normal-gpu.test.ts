// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { loadComposition } from "@frankframes/contract";
import { generateProxy, renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import { streamStudioMedia } from "../src/studio-media-stream.ts";

test("EDT-152: prévia normal aplica redução de ruído e undo retorna ao original", { timeout: 120000 }, async t => {
  const input = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !input) return t.skip("requer GPU NVIDIA e vídeo real");
  const dir = await tempDir(t, "ff-denoise-normal-"), entry = join(dir, "index.html");
  const temporal = process.env.FRANKFRAMES_DENOISE_TEMPORAL === "1";
  const direct = temporal || process.env.FRANKFRAMES_DENOISE_DIRECT === "1";
  const offset = Number(process.env.FRANKFRAMES_DENOISE_OFFSET ?? "0");
  const rate = Number(process.env.FRANKFRAMES_DENOISE_RATE ?? "1");
  if (temporal) {
    const sourceFrames = Math.ceil(Math.max(2.5, offset + rate + 0.25) * 24), sourceDuration = sourceFrames / 24;
    const colors = ["230,25,25", "25,230,25", "25,25,230", "230,230,25", "230,25,230", "25,230,230", "25,25,25"];
    const keys = Array.from({ length: sourceFrames }, (_, index) => `${index*100/sourceFrames}%{background:rgb(${colors[index%colors.length]})}`).join("");
    const sourceEntry = join(dir, "temporal.html");
    await writeFile(sourceEntry, `<style>html,body{margin:0}@keyframes signal{${keys}}.signal{position:absolute;inset:0;animation:signal ${sourceDuration}s steps(1,end) infinite}</style><main data-composition-id="signal" data-width="360" data-height="640" data-fps="24" data-duration="${sourceDuration}"><div class="signal" data-clip-id="signal" data-duration="${sourceDuration}"></div></main>`);
    const sourceRender = await renderComposition({ entry: sourceEntry, outPath: join(dir, "source.mp4"), gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "high", workers: 1, loudness: false });
    assert.equal(sourceRender.videoRoute, "cef-vulkan");
    const { ffmpeg } = await resolveFfmpeg();
    const samples = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-i", join(dir,"source.mp4"), "-vf", "scale_vulkan=w=2:h=2,hwdownload,format=nv12", "-frames:v", "24", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024, windowsHide: true });
    const luma = Array.from({ length: 24 }, (_, index) => samples[index*6]);
    t.diagnostic(JSON.stringify({ temporalSourceLuma: luma, readbackBytes: samples.length }));
    assert.ok(new Set(luma).size > 4, "a fonte temporal precisa mudar entre quadros");
  } else await copyFile(input, join(dir, "source.mov"));
  const fractional = process.env.FRANKFRAMES_DENOISE_NTSC === "1", fps = fractional ? 30000/1001 : 24, fpsText = fractional ? "30000/1001" : "24";
  const trim = process.env.FRANKFRAMES_DENOISE_TRIM === "1";
  const clipStart = trim ? 0.25 : Number(process.env.FRANKFRAMES_DENOISE_START ?? "0");
  const firstVisible = Math.max(0, Math.ceil((clipStart - 1e-9) * fps));
  const withAudio = process.env.FRANKFRAMES_DENOISE_AUDIO === "1";
  const split = process.env.FRANKFRAMES_DENOISE_SPLIT === "1";
  const splitFrame = Math.ceil((clipStart + 0.5 - 1e-9) * fps) - firstVisible;
  const fadeEffect = process.env.FRANKFRAMES_DENOISE_FADE_EFFECT === "1";
  const phase = !trim && process.env.FRANKFRAMES_DENOISE_PHASE_NEGATIVE === "1" ? 'data-video-phase-elapsed="-0.25" data-video-phase-duration="0.75"' : !trim && process.env.FRANKFRAMES_DENOISE_PHASE === "1" ? 'data-video-phase-elapsed="0.25" data-video-phase-duration="1.5"' : "";
  const fade = process.env.FRANKFRAMES_DENOISE_FADE === "1" ? 'data-fade-elapsed="0.25" data-fade-duration="1.5"' : "";
  await writeFile(entry, `<html><head><style>html,body{margin:0}main{position:relative;width:360px;height:640px}</style></head><body><main data-composition-id="c" data-width="360" data-height="640" data-fps="${fpsText}" data-duration="${(clipStart+1).toFixed(12)}" data-audio-normalization="false"><video data-clip-id="v" src="${temporal ? "source.mp4" : "source.mov"}" data-start="${(trim ? 0 : clipStart).toFixed(12)}" data-offset="${offset}" data-duration="${trim ? 1.25 : 1}" data-playback-rate="${rate}" ${phase} ${fade} ${fadeEffect ? 'data-fade-in="0.4" data-fade-out="0.2"' : ""} ${trim ? 'data-video-stabilize="60"' : ""} ${withAudio ? "" : 'data-has-audio="false"'} style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body></html>`);
  const studio = await startStudio({ entry, rememberProject: false, proxyCacheDir: join(dir, "proxy"), audioCacheDir: join(dir, "audio") });
  if (trim) {
    try {
    const cut = await fetch(new URL("api/clips/v/trim", studio.url), { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({start:clipStart}) });
    assert.equal(cut.status, 200, await cut.clone().text());
    const disable = await fetch(new URL("api/clips/v", studio.url), { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({attributes:{"data-video-stabilize":"0"}}) });
    assert.equal(disable.status, 200, await disable.clone().text());
    const parsed = loadComposition(await readFile(entry,"utf8"));
    assert.equal(parsed.clips[0]?.videoPhase?.elapsed, 0.25); assert.equal(parsed.clips[0]?.fadeElapsed, 0.25);
    assert.equal(parsed.clips[0]?.videoStabilize, undefined);
    } catch (error) { await studio.close(); throw error; }
  }
  const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--enable-gpu"], defaultViewport: { width: 360, height: 640 } });
  try {
    const cdp = await browser.target().createCDPSession();
    const info = await cdp.send("SystemInfo.getInfo");
    assert.ok(info.gpu.devices.some(device => device.vendorId === 0x10de));
    assert.equal((info.gpu.featureStatus as Record<string,string>).gpu_compositing, "enabled");
    await cdp.detach();
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const preview = async () => {
      const response = await page.goto(new URL("preview", studio.url).href, { timeout: 90000 });
      assert.equal(response?.status(), 200, await page.evaluate(() => document.body.innerText));
      return page.evaluate(async () => {
        const ff = (window as any).__ff; await ff.ready; await ff.seek((Number(document.querySelector('video[data-clip-id="v"]')?.getAttribute("data-start")) + 0.25) * 1000); await ff.settle();
        const media = document.querySelector('[data-ff-media="v"]');
        return { tag: media?.tagName, src: (media as HTMLVideoElement | null)?.src };
      });
    };
    const before = await preview();
    await page.addStyleTag({ content: "[data-ff-ui]{visibility:hidden!important}" });
    await page.evaluate(async time => { const ff = (window as any).__ff; await ff.seek(time); await ff.settle(); }, (firstVisible + 6) * 1000 / fps);
    const beforePng = await page.screenshot({ encoding: "base64" });
    const edit = await fetch(new URL("api/clips/v", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-video-denoise": "10" } }) });
    assert.equal(edit.status, 200, await edit.clone().text());
    let after = await preview();
    assert.equal(after.tag, "VIDEO", "a prévia deve usar o proxy processado na GPU");
    assert.notEqual(after.src, before.src);
    let secondClipId: string | undefined;
    let masterOutput: string | undefined;
    if (split) {
      masterOutput = join(dir, "master.mp4");
      const master = await renderComposition({ entry, outPath:masterOutput, gpu:"hardware", vram:true, strictVram:true, codec:"av1", preset:"draft", workers:1, loudness:false });
      assert.equal(master.videoRoute,"cef-vulkan");
      const cut = await fetch(new URL("api/clips/v/split", studio.url), { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({at:clipStart+0.5}) });
      assert.equal(cut.status, 200, await cut.clone().text());
      const composition = await (await fetch(new URL("api/composition",studio.url))).json() as {clips:Array<{id:string;tag:string}>};
      const clips = composition.clips.filter(clip=>clip.tag === "video"); assert.equal(clips.length,2);
      secondClipId = clips[1]!.id;
      after = await preview(); assert.equal(after.tag,"VIDEO");
      const other = await page.$eval(`[data-ff-media="${clips[1]!.id}"]`, element => element.tagName); assert.equal(other,"VIDEO");
    }
    const editor = await browser.newPage(); editor.setDefaultTimeout(60_000); await editor.setViewport({ width: 1600, height: 1000 }); await editor.goto(studio.url, { timeout: 90000 });
    await editor.locator('.clip-bar[data-clip-id="v"]').click();
    await editor.waitForFunction(() => document.querySelector("#denoisePreviewStatus")?.textContent?.includes("aplicada"), { timeout: 90000 });
    const key = new URL(after.src!).pathname.split("/").at(-2)!;
    assert.match(key, /^[a-f0-9]{64}$/);
    assert.deepEqual((await readdir(join(dir, "proxy", key))).sort(), ["proxy.mp4", "sha256"]);
    const { ffprobe } = await resolveFfmpeg();
    const infoRate = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate", "-of", "json", join(dir, "proxy", key, "proxy.mp4")], { encoding: "utf8", windowsHide: true })) as { streams: Array<{ avg_frame_rate: string }> };
    assert.equal(infoRate.streams[0]?.avg_frame_rate, fractional ? "30000/1001" : "24/1");
    if (process.env.FRANKFRAMES_DENOISE_PHASE_CACHE === "1") {
      const pair = await resolveFfmpeg(), source = join(dir, temporal ? "source.mp4" : "source.mov"), cacheDir = join(dir,"phase-cache");
      const options = { ...pair, source, cacheDir, interpolation: { start:offset, duration:rate, fps, frameRate:fractional ? {num:30000,den:1001} : {num:24,den:1}, timelineRate:rate, timelineStart:clipStart, quality:"none" as const, denoise:10 } };
      const a = await generateProxy({ ...options, interpolation:{...options.interpolation,timelinePhase:{elapsed:0.25,duration:1.5}} });
      const b = await generateProxy({ ...options, interpolation:{...options.interpolation,timelinePhase:{elapsed:0.35,duration:1.5}} });
      const again = await generateProxy({ ...options, interpolation:{...options.interpolation,timelinePhase:{elapsed:0.25,duration:1.5}} });
      assert.equal(a.route,"nvidia"); assert.equal(b.route,"nvidia"); assert.notEqual(a.key,b.key);
      assert.equal(again.key,a.key); assert.equal(again.cached,true);
    }
    const output = join(dir, "render.mp4");
    const render = await renderComposition({ entry, outPath: output, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "draft", workers: 1, loudness: false, ...(clipStart > 0 ? { frameRange: { startFrame: firstVisible, endFrame: Math.ceil((clipStart + 1 - 1e-9) * fps) } } : {}) });
    assert.equal(render.videoRoute, "cef-vulkan");
    if (masterOutput) {
      const { ffmpeg } = await resolveFfmpeg();
      const luma = (file:string, frame:number) => execFileSync(ffmpeg,["-v","error","-init_hw_device","vulkan=vk:NVIDIA","-filter_hw_device","vk","-hwaccel","vulkan","-hwaccel_device","vk","-hwaccel_output_format","vulkan","-i",file,"-vf",`select='eq(n,${frame})',scale_vulkan=w=36:h=64,hwdownload,format=nv12`,"-frames:v","1","-f","rawvideo","pipe:1"],{maxBuffer:4096,windowsHide:true}).subarray(0,36*64);
      for (const frame of [splitFrame-1,splitFrame,splitFrame+1]) {
        const a = luma(masterOutput,frame), b = luma(output,frame); assert.equal(a.length,36*64); assert.equal(b.length,a.length);
        const mean = a.reduce((sum,value,index)=>sum+Math.abs(value-b[index]!),0)/a.length;
        t.diagnostic(JSON.stringify({splitFrame:frame,masterVsSplitLuma:mean,readbackBytes:a.length+b.length}));
        assert.ok(mean < 3, `divisão alterou a exportação no quadro ${frame}: ${mean}`);
      }
    }
    if (temporal) {
      const { ffmpeg } = await resolveFfmpeg();
      const trace = (file: string, startFrame = 0) => {
        const bytes = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", `trim=start_frame=${startFrame},scale_vulkan=w=2:h=2,hwdownload,format=nv12`, "-frames:v", String(Math.ceil(fps)), "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024, windowsHide: true });
        return Array.from({ length: Math.floor(bytes.length / 6) }, (_, index) => bytes[index*6]);
      };
      const secondSrc = secondClipId ? await page.$eval(`video[data-ff-media="${secondClipId}"]`, element => (element as HTMLVideoElement).src) : undefined;
      const secondKey = secondSrc ? new URL(secondSrc).pathname.split("/").at(-2) : undefined;
      if (secondKey) assert.match(secondKey, /^[a-f0-9]{64}$/);
      const proxyLuma = [...trace(join(dir,"proxy",key,"proxy.mp4")), ...(secondKey ? trace(join(dir,"proxy",secondKey,"proxy.mp4")) : [])], renderLuma = trace(output);
      t.diagnostic(JSON.stringify({ proxyLuma, renderLuma, readbackBytes: (proxyLuma.length + renderLuma.length) * 6 }));
      assert.equal(proxyLuma.length, renderLuma.length);
      assert.ok(proxyLuma.every((value, index) => Math.abs(value! - renderLuma[index]!) < 8), "sequência do proxy divergiu da seleção temporal do render");
    }
    if (withAudio) {
      const src = await page.evaluate(() => (window as any).__ffPreviewAudio?.src as string | undefined);
      assert.ok(src, "a prévia deve manter o áudio da fonte");
      const response = await fetch(new URL(src, studio.url)); assert.equal(response.status, 200);
      const audio = join(dir, "preview.wav"); await writeFile(audio, Buffer.from(await response.arrayBuffer()));
      const { ffmpeg } = await resolveFfmpeg();
      const sampleDuration = fadeEffect ? 0.1 : 0.25;
      const pcm = (file: string, start: number) => execFileSync(ffmpeg, ["-v", "error", "-ss", String(start), "-i", file, "-t", String(sampleDuration), "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"], { maxBuffer: 48000, windowsHide: true });
      for (const sampleStart of fadeEffect ? [0.02, 0.85] : [0.5]) {
        const a = pcm(audio, firstVisible / fps + sampleStart), b = pcm(output, sampleStart); assert.equal(a.length, b.length); assert.ok(a.length > 0);
        let delta = 0, level = 0; for (let i = 0; i < a.length; i += 2) { const x = a.readInt16LE(i), y = b.readInt16LE(i); delta += Math.abs(x-y); level += Math.abs(x); }
        t.diagnostic(JSON.stringify({ sampleStart, audioSamples: a.length/2, meanDifference: delta/(a.length/2), meanSignal: level/(a.length/2) }));
        assert.ok(level > 0 && delta/level < 0.1, "áudio da prévia e da exportação divergiu");
        if (masterOutput) {
          const master = pcm(masterOutput, firstVisible / fps + sampleStart);
          assert.equal(master.length, b.length);
          let difference = 0, signal = 0;
          for (let i = 0; i < master.length; i += 2) { const x = master.readInt16LE(i), y = b.readInt16LE(i); difference += Math.abs(x-y); signal += Math.abs(x); }
          t.diagnostic(JSON.stringify({ sampleStart, masterVsSplitAudioMeanDifference: difference/(master.length/2), masterAudioMeanSignal: signal/(master.length/2) }));
          assert.ok(signal > 0 && difference/signal < 0.1, "divisão alterou o áudio exportado");
        }
      }
    }
    const streams = new Set<Promise<void>>();
    const server = createServer((req, res) => { res.setHeader("Access-Control-Allow-Origin", "*"); void streamStudioMedia(req, res, output, "video/mp4", streams, true); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const view = await browser.newPage(); view.setDefaultTimeout(60_000);
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/video.mp4`;
      await view.setContent(`<style>html,body{margin:0}video{width:360px;height:640px}</style><video crossorigin="anonymous" muted playsinline src="${url}"></video>`);
      await view.waitForFunction(() => (document.querySelector("video") as HTMLVideoElement).readyState >= 2, { timeout: 30000 });
      await page.addStyleTag({ content: "[data-ff-ui]{visibility:hidden!important}" });
      const reduce = async (png: string) => view.evaluate(async data => {
        const image = new Image(); image.src = "data:image/png;base64," + data; await image.decode();
        const canvas = document.createElement("canvas"); canvas.width = 36; canvas.height = 64;
        const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0, 36, 64);
        return Array.from(context.getImageData(0, 0, 36, 64).data);
      }, png);
      const withoutEffect = await reduce(beforePng);
      const videoPixels = async (target: typeof page, selector: string) => target.$eval(selector, video => {
        const canvas = document.createElement("canvas"); canvas.width = 36; canvas.height = 64;
        const media = video as HTMLVideoElement, context = canvas.getContext("2d")!;
        const scale = Math.max(36 / media.videoWidth, 64 / media.videoHeight), w = 36 / scale, h = 64 / scale;
        context.drawImage(media, (media.videoWidth-w)/2, (media.videoHeight-h)/2, w, h, 0, 0, 36, 64);
        return Array.from(context.getImageData(0,0,36,64).data);
      });
      let distinctNeighbors = 0;
      for (const frame of temporal ? (rate <= 0.25 ? [8,9,10,11,12,18,19,20,21,22] : [3, 6, 9, 12, 15, 18, 21]) : split ? [6, splitFrame-1, splitFrame, splitFrame+1, 18] : [6, 12, 18]) {
        await page.evaluate(async time => { const ff = (window as any).__ff; await ff.seek(time); await ff.settle(); }, (firstVisible + frame) * 1000 / fps);
        if (temporal) t.diagnostic(JSON.stringify(await page.evaluate(() => { const video = document.querySelector('[data-ff-media="v"]') as HTMLVideoElement; const clip = (window as any).__ffMedia?.clips?.find((item: any) => item.clipId === "v"); return { currentTime: video.currentTime, duration: video.duration, readyState: video.readyState, proxy: clip?.videoProxy, playbackRate: clip?.playbackRate, frameCount: clip?.frameCount, now: (window as any).__ff.now() }; })));
        const activeId = secondClipId && (firstVisible + frame) / fps + 1e-9 >= clipStart + 0.5 ? secondClipId : "v";
        const a = direct ? await videoPixels(page, `video[data-ff-media="${activeId}"]`) : await reduce(await page.screenshot({ encoding: "base64" }));
        const samples = [] as Array<{ frame: number; pixels: number[]; mean: number }>;
        for (const candidate of temporal ? [frame-1, frame, frame+1] : [frame]) {
          await view.evaluate(async time => { const video = document.querySelector("video")!; const sought = new Promise<void>(resolve => video.addEventListener("seeked", () => resolve(), { once: true })); video.currentTime = time; await sought; await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); }, (candidate + 0.1) / fps);
          const pixels = direct ? await videoPixels(view, "video") : await reduce(await view.screenshot({ encoding: "base64" }));
          let total = 0; for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) total += Math.abs(a[i+c]! - pixels[i+c]!);
          samples.push({ frame: candidate, pixels, mean: total / (36 * 64 * 3) });
        }
        const b = samples.find(sample => sample.frame === frame)!.pixels;
        const mean = samples.find(sample => sample.frame === frame)!.mean;
        t.diagnostic(JSON.stringify({ frame, meanRgbDifference: mean, neighboringMeans: samples.map(sample => sample.mean), previewRgb: a.slice(0,3), neighborRgb: samples.map(sample => sample.pixels.slice(0,3)), sampledReadbackBytes: a.length + samples.reduce((sum, sample) => sum + sample.pixels.length, 0) }));
        assert.ok(mean < 15, `prévia divergiu do render no quadro ${frame}: ${mean}`);
        if (temporal) {
          const neighborMinimum = Math.min(samples[0]!.mean, samples[2]!.mean);
          if (Math.max(samples[0]!.mean, samples[2]!.mean) > mean + 5) distinctNeighbors++;
          assert.ok(mean <= neighborMinimum + 2, "a prévia não deve estar mais próxima do quadro vizinho");
        }
        if (frame === 6 && !temporal) {
          let change = 0; for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) change += Math.abs(a[i+c]! - withoutEffect[i+c]!);
          const delta = change / (36 * 64 * 3); t.diagnostic(JSON.stringify({ denoiseVsOriginalMeanRgb: delta }));
          assert.ok(delta > 0.05, `o efeito não alterou a prévia: ${delta}`);
        }
      }
      if (temporal) assert.ok(distinctNeighbors >= (rate <= 0.25 ? 1 : 2), "a fonte precisa distinguir quadros vizinhos em instantes de transição");
      if (temporal) {
        const frame = 6;
        await view.evaluate(async time => { const video = document.querySelector("video")!; const sought = new Promise<void>(resolve => video.addEventListener("seeked", () => resolve(), { once: true })); video.currentTime = time; await sought; }, (frame + 0.1) / fps);
        const reference = await videoPixels(view, "video");
        for (const phase of [0.25, 0.8]) {
          await page.evaluate(async time => { const ff = (window as any).__ff; await ff.seek(time); await ff.settle(); }, (firstVisible + frame + phase) * 1000 / fps);
          const pixels = await videoPixels(page, 'video[data-ff-media="v"]');
          let total = 0; for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) total += Math.abs(pixels[i+c]! - reference[i+c]!);
          const mean = total / (36 * 64 * 3); t.diagnostic(JSON.stringify({ subframePhase: phase, meanRgbDifference: mean }));
          assert.ok(mean < 15, `o player avançou antes da próxima marca global: ${mean}`);
        }
      }
      await view.close();
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await Promise.allSettled([...streams]); }
    if (split) assert.equal((await fetch(new URL("api/undo", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 200);
    assert.equal((await fetch(new URL("api/undo", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 200);
    const restored = await preview(); assert.equal(restored.tag, before.tag); assert.equal(restored.src, before.src);
    if (rate === 1) {
      const incompatible = await fetch(new URL("api/clips/v", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-video-denoise": "10", "data-video-matte": "50" } }) });
      assert.equal(incompatible.status, 200, await incompatible.clone().text());
      await editor.waitForFunction(() => document.querySelector("#denoisePreviewStatus")?.textContent?.includes("não aparece"), { timeout: 90000 });
    }
    await editor.close();
    await page.close();
  } finally { await browser.close(); await studio.close(); }
});
