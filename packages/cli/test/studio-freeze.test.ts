// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { buildCaptionComposition, readCaptionFile, renderComposition, resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-142 congela pelo Studio, repete o quadro em Vulkan e retoma a voz no ponto original", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar com NVIDIA Vulkan");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const chrome = await resolveChrome();
  await withTempDir("ff-studio-freeze-", async dir => {
    const video = join(dir, "v.mp4");
    const audio = join(dir, "voice.wav");
    const signal = join(dir,"signal.html");
    await writeFile(signal,'<style>html,body{margin:0}.color{position:absolute;inset:0}</style><main data-composition-id="signal" data-width="256" data-height="256" data-fps="30" data-duration="3"><div class="color" data-clip-id="red" data-duration="3" style="background:red"></div><div class="color" data-clip-id="green" data-start="1" data-duration="2" style="background:lime"></div><div class="color" data-clip-id="blue" data-start="1.333333333" data-duration="1.666666667" style="background:blue"></div></main>');
    assert.equal((await renderComposition({entry:signal,outPath:video,ffmpeg,ffprobe,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false})).videoRoute,'cef-vulkan');
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i",
      "aevalsrc='0.15*sin(2*PI*if(lt(t,1),440,if(lt(t,1.333333333),660,880))*t)':s=48000:d=3", "-y", audio]);
    const entry = join(dir, "index.html");
    const captionsPath = join(dir, "caps.html");
    const captions = buildCaptionComposition([
      { start: 0.85, end: 1.2, text: "pela fala", words: [
        { word: "pela", start: 0.85, end: 1.02 }, { word: "fala", start: 1.05, end: 1.2 },
      ] },
      { start: 1.4, end: 1.8, text: "próximo trecho" },
    ], { width: 256, height: 256, style: "karaoke" });
    await writeFile(captionsPath, captions);
    const picture = 'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"';
    // O final já contém uma pausa, portanto o preview começa no modo Vulkan.
    const source = `<!doctype html><main data-composition-id="freeze" data-duration="2.5" data-width="256" data-height="256" data-fps="30" data-audio-normalization="false"><video data-clip-id="v" data-start="0" data-duration="2.4" data-ff-link-group="take" data-has-audio="false" src="v.mp4" ${picture}></video><audio data-clip-id="a" data-start="0" data-duration="2.4" data-ff-link-group="take" src="voice.wav"></audio><video data-clip-id="tail" data-start="2.4" data-duration="0.1" data-offset="2.4" data-freeze-frame="true" src="v.mp4" ${picture}></video><div data-clip-id="captions" data-composition-src="caps.html" data-start="0" data-duration="1.8" data-track="4"></div></main>`;
    await writeFile(entry, source);
    const studio = await startStudio({ entry, audioCacheDir: join(dir, "audio-cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const preflight = await fetch(studio.url + "preview");
      assert.equal(preflight.status, 200, preflight.ok ? "" : await preflight.text());
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="v"]').click();
      await page.waitForFunction(`document.querySelector('#player').contentWindow.__ff?.seek`);
      await page.locator("#timecode").fill("00:00:01:00");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => (document.querySelector("#timecode") as HTMLInputElement)?.value === "00:00:01:00");
      await page.locator("#freezeDuration").fill("0.5");
      const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/v/freeze"));
      await page.locator("#freezeAtPlayhead").click();
      const reply = await saved;
      assert.equal(reply.status(), 200, await reply.text());
      const { freezeId, resumeId } = await reply.json() as { freezeId: string; resumeId: string };
      await page.waitForSelector(`.clip-bar[data-clip-id="${freezeId}"]`);
      const edited = await readFile(entry, "utf8");
      const project = loadComposition(edited);
      assert.deepEqual(project.duration, { kind: "authored", seconds: 3 });
      const resumed = project.clips.find(clip => clip.id === resumeId)!;
      assert.deepEqual([resumed.start, resumed.offset], [1.5, 1]);
      const adjustedCaptions = await readFile(captionsPath, "utf8");
      const cues = readCaptionFile(adjustedCaptions).cues;
      assert.deepEqual(cues.map(cue => [cue.start, cue.end]), [[0.85, 1.7], [1.9, 2.3]]);
      assert.deepEqual(cues[0]?.words?.map(word => word.start), [0.85, 1.55]);

      const preview = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(preview);
      await preview.waitForFunction(id => document.querySelector(`video[data-clip-id="${id}"]`) !== null && typeof (window as any).__ff?.seek === "function", {}, freezeId);
      const sampled = async (id: string, ms: number) => preview.evaluate(async ({ id, ms }) => {
        const engine = (window as any).__ff;
        engine.stopLive();
        await engine.seek(ms); await engine.settle();
        const image = document.querySelector(`[data-ff-media="${id}"]`) as HTMLImageElement | HTMLVideoElement;
        if (!(image instanceof HTMLVideoElement) || !image.src.endsWith('/proxy.mp4')) throw new Error('trecho não usa proxy de vídeo');
        const canvas = new OffscreenCanvas(1, 1);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }, { id, ms });
      const first = await sampled(freezeId, 1000);
      assert.deepEqual(await sampled(freezeId, 1466.667), first);
      assert.deepEqual(await sampled(resumeId, 1500), first);
      assert.ok(first[1]! > 230 && first[0]! < 20 && first[2]! < 20, JSON.stringify(first));

      const outPath = join(dir, "export.mp4");
      const out = await renderComposition({ entry, outPath, ffmpeg, ffprobe, vram: true, strictVram: true, gpu: "hardware", codec: "av1", preset: "draft", loudness: false });
      assert.deepEqual([out.videoRoute, out.frames, out.hasAudio], ["cef-vulkan", 90, true]);
      const colors = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk",
        "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", outPath,
        "-vf", "select='eq(n,29)+eq(n,30)+eq(n,44)+eq(n,45)+eq(n,55)',libplacebo=w=2:h=2:crop_x=120:crop_y=120:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba",
        "-fps_mode", "passthrough", "-frames:v", "5", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
      assert.equal(colors.length, 80);
      const samples = Array.from({ length: 5 }, (_, i) => [...colors.subarray(i * 16, i * 16 + 3)]);
      assert.ok(samples[0]![0]! > 220 && samples[4]![2]! > 220, JSON.stringify(samples));
      for (const sample of samples.slice(1, 4)) assert.ok(sample.every((channel, i) => Math.abs(channel - first[i]!) < 22), JSON.stringify(samples));

      const pcm = execFileSync(ffmpeg, ["-v", "error", "-i", outPath, "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]);
      const hz = (start: number, end: number) => {
        let count = 0;
        for (let n = Math.ceil(start * 48000); n < end * 48000; n++) if (pcm.readInt16LE(n * 2 - 2) < 0 && pcm.readInt16LE(n * 2) >= 0) count++;
        return count / (end - start);
      };
      assert.ok(Math.abs(hz(0.75, 0.95) - 440) < 10);
      assert.ok(Math.abs(hz(1.55, 1.75) - 660) < 10);
      const gap = pcm.subarray(1.1 * 48000 * 2, 1.4 * 48000 * 2);
      assert.ok(gap.every((_, index) => index % 2 !== 0 || Math.abs(gap.readInt16LE(index)) < 64));
      await page.close();
      const undone = await fetch(studio.url + "api/undo", { method: "POST", body: "{}" });
      assert.equal(undone.status, 200);
      assert.equal(await readFile(entry, "utf8"), source);
      assert.equal(await readFile(captionsPath, "utf8"), captions);
      const redone = await fetch(studio.url + "api/redo", { method: "POST", body: "{}" });
      assert.equal(redone.status, 200);
      assert.equal(await readFile(entry, "utf8"), edited);
      assert.equal(await readFile(captionsPath, "utf8"), adjustedCaptions);
      t.diagnostic("Amostras de render " + JSON.stringify(samples));
    } finally { await browser.close(); await studio.close(); }
  });
});
