// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-142 inverte no Studio, cruza a emenda Vulkan e mantém a trilha vinculada", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar a reversão em NVIDIA Vulkan");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const chrome = await resolveChrome();
  await withTempDir("ff-studio-reverse-", async dir => {
    const video = join(dir, "v.mp4");
    const audio = join(dir, "a.wav");
    execFileSync(ffmpeg, [
      "-v", "error", "-xerror", "-init_hw_device", "vulkan=ffgpu:NVIDIA", "-filter_hw_device", "ffgpu",
      "-f", "lavfi", "-i", "color=red:s=256x256:d=3:r=30,drawbox=color=yellow:t=fill:enable='eq(n,29)',drawbox=color=lime:t=fill:enable='between(n,30,47)',drawbox=color=blue:t=fill:enable='gte(n,48)'",
      "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-bf", "0", "-y", video,
    ]);
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i",
      "aevalsrc='0.15*sin(2*PI*if(lt(t,1),440,if(lt(t,1.6),660,880))*t)':s=48000:d=3", "-y", audio]);
    const entry = join(dir, "index.html");
    const picture = 'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"';
    // A pausa final habilita o preview Vulkan também antes de inverter e depois de desfazer.
    const source = `<!doctype html><main data-composition-id="reverse" data-duration="2.5" data-width="256" data-height="256" data-fps="30" data-audio-normalization="false"><video data-clip-id="v" data-start="0" data-duration="2.4" data-offset="0.2" data-ff-link-group="take" data-has-audio="false" src="v.mp4" ${picture}></video><audio data-clip-id="a" data-start="0" data-duration="2.4" data-offset="0.2" data-ff-link-group="take" src="a.wav"></audio><video data-clip-id="tail" data-start="2.4" data-duration="0.1" data-offset="2.4" data-freeze-frame="true" src="v.mp4" ${picture}></video></main>`;
    await writeFile(entry, source);
    const studio = await startStudio({ entry, audioCacheDir: join(dir, "audio-cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="v"]').click();
      const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/v/direction"));
      await page.locator("#reversePlayback").click();
      const reply = await saved;
      assert.equal(reply.status(), 200, await reply.text());
      await page.waitForFunction(() => document.querySelector("#reversePlayback")?.textContent === "Reproduzir para frente");
      const edited = await readFile(entry, "utf8");
      const project = loadComposition(edited);
      assert.deepEqual(project.clips.slice(0, 2).map(clip => [clip.start, clip.end, clip.offset, clip.reversePlayback]),
        [[0, 2.4, 0.2, true], [0, 2.4, 0.2, true]]);

      const preview = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(preview);
      await preview.waitForFunction(() => document.querySelector('video[data-clip-id="v"][data-playback-reverse="true"]') !== null &&
        typeof (window as any).__ff?.seek === "function");
      const times = [0, 29, 30, 47, 48, 49, 71];
      const colors = await preview.evaluate(async frames => {
        const engine = (window as any).__ff;
        engine.stopLive();
        const canvas = new OffscreenCanvas(1, 1);
        const ctx = canvas.getContext("2d")!;
        const sampled = [];
        for (const frame of frames) {
          await engine.seek(frame * 1000 / 30 + 0.001);
          ctx.drawImage(document.querySelector('img[data-ff-media="v"]') as HTMLImageElement, 0, 0, 1, 1);
          sampled.push([...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3));
        }
        return sampled;
      }, times);
      const expected = [[0, 0, 255], [0, 0, 255], [0, 255, 0], [0, 255, 0], [255, 255, 0], [255, 0, 0], [255, 0, 0]];
      const compare = (values: number[][], targets: number[][]) => {
        assert.equal(values.length, targets.length);
        for (const [i, color] of values.entries()) assert.ok(
          color.every((channel, index) => Math.abs(channel - targets[i]![index]!) < 25), JSON.stringify({ i, values, targets }));
      };
      compare(colors, expected);

      const outPath = join(dir, "export.mp4");
      const out = await renderComposition({ entry, outPath, ffmpeg, ffprobe, vram: true, strictVram: true, gpu: "hardware", codec: "av1", preset: "draft", loudness: false });
      assert.deepEqual([out.videoRoute, out.frames, out.hasAudio], ["cef-vulkan", 75, true]);
      const sampleColors = (file: string, frames: number[]) => {
        const sample = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk",
          "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file,
          "-vf", `select='${frames.map(frame => `eq(n,${frame})`).join("+")}',libplacebo=w=2:h=2:crop_x=120:crop_y=120:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`,
          "-fps_mode", "passthrough", "-frames:v", String(frames.length), "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
        assert.equal(sample.length, frames.length * 16);
        return frames.map((_, i) => [...sample.subarray(i * 16, i * 16 + 3)]);
      };
      compare(sampleColors(outPath, times), colors);

      const pcm = execFileSync(ffmpeg, ["-v", "error", "-i", outPath, "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]);
      const frequencies = [[0.2, 0.4], [1.1, 1.4], [1.85, 2.1]].map(([start, end]) => {
        let cycles = 0;
        for (let n = Math.ceil(start! * 48000); n < end! * 48000; n++) if (pcm.readInt16LE(n * 2 - 2) < 0 && pcm.readInt16LE(n * 2) >= 0) cycles++;
        return Math.round(cycles / (end! - start!));
      });
      assert.ok(frequencies.every((hz, i) => Math.abs(hz - [880, 660, 440][i]!) < 10), JSON.stringify(frequencies));
      await page.close();
      assert.equal((await fetch(studio.url + "api/undo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), source);
      assert.equal((await fetch(studio.url + "api/redo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), edited);
      const faster = join(dir, "faster.html");
      await writeFile(faster, edited.replaceAll('data-duration="2.4"', 'data-duration="1.6" data-playback-rate="1.5"')
        .replace('data-start="2.4"', 'data-start="1.6"').replace('data-duration="2.5"', 'data-duration="1.7"'));
      const excerptPath = join(dir, "excerpt.mp4");
      const excerpt = await renderComposition({ entry: faster, outPath: excerptPath, ffmpeg, ffprobe, vram: true, strictVram: true,
        gpu: "hardware", codec: "av1", preset: "draft", loudness: false, frameRange: { startFrame: 31, endFrame: 34 } });
      assert.deepEqual([excerpt.videoRoute, excerpt.frames], ["cef-vulkan", 3]);
      compare(sampleColors(excerptPath, [0, 1, 2]), [[0, 255, 0], [255, 255, 0], [255, 0, 0]]);
      t.diagnostic("Quadros e frequências " + JSON.stringify({ colors, frequencies }));
    } finally { await browser.close(); await studio.close(); }
  });
});
