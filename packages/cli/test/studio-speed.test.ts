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

test("EDT-142 edita curva vinculada e sincroniza preview e exportação CEF/Vulkan", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar com NVIDIA Vulkan");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const chrome = await resolveChrome();
  await withTempDir("ff-studio-speed-", async dir => {
    const video = join(dir, "v.mp4"), audio = join(dir, "a.wav");
    execFileSync(ffmpeg, ["-v", "error", "-xerror", "-init_hw_device", "vulkan=ffgpu:NVIDIA", "-filter_hw_device", "ffgpu",
      "-f", "lavfi", "-i", "color=red:s=256x256:d=7:r=30,drawbox=color=lime:t=fill:enable='between(n,38,127)',drawbox=color=blue:t=fill:enable='gte(n,128)'",
      "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-bf", "0", video]);
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc='0.15*sin(2*PI*if(lt(t,1.25),440,if(lt(t,4.25),660,880))*t)':s=48000:d=7", audio]);
    const entry = join(dir, "index.html");
    const picture = 'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"';
    const source = `<!doctype html><main data-composition-id="speed" data-duration="4.1" data-width="256" data-height="256" data-fps="30" data-audio-normalization="false"><video data-clip-id="v" data-start="0" data-duration="4" data-offset="0.5" data-ff-link-group="take" data-has-audio="false" src="v.mp4" ${picture}></video><audio data-clip-id="a" data-start="0" data-duration="4" data-offset="0.5" data-ff-link-group="take" src="a.wav"></audio><video data-clip-id="tail" data-start="4" data-duration="0.1" data-offset="6.5" data-freeze-frame="true" src="v.mp4" ${picture}></video></main>`;
    await writeFile(entry, source);
    const studio = await startStudio({ entry, audioCacheDir: join(dir, "audio-cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="v"]').click();
      await page.locator("#editSpeedCurve").click();
      await page.click('[data-speed-preset="up"]');
      await page.$eval("#speedCurvePoints > :last-child input:not([readonly])", input => {
        (input as HTMLInputElement).value = "2.5";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      assert.match(await page.$eval("#speedCurveSource", element => element.textContent ?? ""), /6 s de mídia/);
      const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/v/speed-curve"));
      await page.locator("#applySpeedCurve").click();
      const reply = await saved;
      assert.equal(reply.status(), 200, await reply.text());
      await page.waitForFunction(() => document.querySelector("#editSpeedCurve")?.textContent === "Editar curva de velocidade");
      const edited = await readFile(entry, "utf8");
      const clips = loadComposition(edited).clips.slice(0, 2);
      const points = [{ time: 0, rate: 0.5 }, { time: 4, rate: 2.5 }];
      assert.deepEqual(clips.map(clip => [clip.start, clip.end, clip.offset, clip.speedCurve]),
        [[0, 4, 0.5, { points, elapsed: 0 }], [0, 4, 0.5, { points, elapsed: 0 }]]);

      const preview = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(preview);
      await preview.waitForFunction(() => document.querySelector('video[data-clip-id="v"][data-speed-curve]') !== null &&
        typeof (window as any).__ff?.seek === "function");
      const frames = [15, 28, 32, 88, 94, 115];
      const colors = await preview.evaluate(async frames => {
        const engine = (window as any).__ff;
        engine.stopLive();
        const canvas = new OffscreenCanvas(1, 1), ctx = canvas.getContext("2d")!;
        const colors = [];
        for (const frame of frames) {
          await engine.seek(frame * 1000 / 30 + 0.001);
          ctx.drawImage(document.querySelector('img[data-ff-media="v"]') as HTMLImageElement, 0, 0, 1, 1);
          colors.push([...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3));
        }
        return colors;
      }, frames);
      const primaryColor = (color: number[]) => color.findIndex(value => value > 180);
      assert.deepEqual(colors.map(primaryColor), [0, 0, 1, 1, 2, 2], JSON.stringify(colors));
      const outPath = join(dir, "curve.mp4");
      const out = await renderComposition({ entry, outPath, ffmpeg, ffprobe, vram: true, strictVram: true,
        gpu: "hardware", codec: "av1", preset: "draft", loudness: false });
      assert.deepEqual([out.videoRoute, out.frames, out.hasAudio], ["cef-vulkan", 123, true]);
      const sample = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk",
        "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", outPath,
        "-vf", `select='${frames.map(frame => `eq(n,${frame})`).join("+")}',libplacebo=w=2:h=2:crop_x=120:crop_y=120:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`,
        "-fps_mode", "passthrough", "-frames:v", String(frames.length), "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
      assert.equal(sample.length, frames.length * 16);
      assert.deepEqual(frames.map((_, i) => primaryColor([...sample.subarray(i * 16, i * 16 + 3)])), colors.map(primaryColor));
      const pcm = execFileSync(ffmpeg, ["-v", "error", "-i", outPath, "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]);
      const frequencies = [0.8, 1.2, 2.8, 3.2].map(time => {
        let crossings = 0;
        for (let n = Math.round((time - 0.04) * 48000); n < Math.round((time + 0.04) * 48000); n++)
          if (pcm.readInt16LE(n * 2 - 2) < 0 && pcm.readInt16LE(n * 2) >= 0) crossings++;
        return Math.round(crossings / 0.08);
      });
      assert.ok(frequencies.every((hz, i) => Math.abs(hz - [440, 660, 660, 880][i]!) < 28), JSON.stringify(frequencies));

      await page.close();
      assert.equal((await fetch(studio.url + "api/undo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), source);
      assert.equal((await fetch(studio.url + "api/redo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), edited);
      const { revision } = await (await fetch(studio.url + "api/composition")).json() as { revision: string };
      const tooLong = await fetch(studio.url + "api/clips/v/speed-curve", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ points: [{ time: 0, rate: 10 }, { time: 4, rate: 10 }], revision }) });
      assert.equal(tooLong.status, 400);
      assert.match(await tooLong.text(), /E_MEDIA_TOO_SHORT/);
      assert.equal(await readFile(entry, "utf8"), edited);
      t.diagnostic(JSON.stringify({ colors, frequencies }));
    } finally { await browser.close(); await studio.close(); }
  });
});
