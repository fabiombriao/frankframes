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

test("EDT-144 sobrepõe duas faixas com lacunas e borda suave na prévia e em CEF/Vulkan", { timeout: 150_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar com NVIDIA Vulkan");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const chrome = await resolveChrome();
  await withTempDir("ff-studio-overlay-", async dir => {
    for (const [name, color] of [["base", "0xb42814"], ["front", "0x1450d2"], ["top", "0xe0fc40"]]) {
      const pattern = name === "front" ? ",drawbox=color=white:x=90:y=0:w=12:h=192:t=fill" : "";
      execFileSync(ffmpeg, ["-v", "error", "-xerror", "-init_hw_device", "vulkan=ffgpu:NVIDIA", "-filter_hw_device", "ffgpu",
        "-f", "lavfi", "-i", `color=c=${color}:s=192x192:r=8:d=1${pattern}`, "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-bf", "0", join(dir, `${name}.mp4`)]);
    }
    const entry = join(dir, "index.html");
    const video = 'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" data-has-audio="false"';
    const topEffect = '{"rect":[0.5,0.5,0.4,0.4],"opacity":0.8,"blend":"multiply"}';
    const authored = `<!doctype html><style>html,body{margin:0}main{position:relative;width:192px;height:192px;overflow:hidden}</style><main data-composition-id="overlay" data-width="192" data-height="192" data-duration="1" data-fps="8"><video ${video} data-track="0" data-clip-id="base" data-duration="1" src="base.mp4"></video><video ${video} data-track="4" data-clip-id="top" data-start="0.5" data-duration="0.375" data-video-overlay='${topEffect}' src="top.mp4"></video><video ${video} data-track="2" data-clip-id="front" data-start="0.25" data-duration="0.5" src="front.mp4"></video></main>`;
    await writeFile(entry, authored);
    let studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="front"]').click();
      await page.locator("#editVideoOverlay").click();
      await page.select("#overlayMaskShape", "rectangle");
      await page.evaluate(() => {
        const set = (id: string, numbers: number[]) => Array.from(document.querySelectorAll<HTMLInputElement>(`#${id} input`)).forEach((input, i) => {
          input.value = String(numbers[i]); input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        set("overlayGeometry", [12.5, 12.5, 75, 75]);
        set("overlayMaskGeometry", [25, 25, 50, 50]);
        document.querySelector<HTMLInputElement>("#overlayFeather")!.value = "50";
      });
      const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/front/video-overlay"));
      await page.locator("#applyVideoOverlay").click();
      const reply = await saved;
      assert.equal(reply.status(), 200, await reply.text());
      await page.waitForFunction(() => !document.querySelector<HTMLDialogElement>("#videoOverlayDialog")?.open);
      const edited = await readFile(entry, "utf8");
      const settings = loadComposition(edited).clips.find(clip => clip.id === "front")?.videoOverlay;
      assert.deepEqual(settings, { rect: [0.125, 0.125, 0.75, 0.75], opacity: 1, blend: "normal", mask: { shape: "rectangle", rect: [0.25, 0.25, 0.5, 0.5], feather: 0.5, invert: false } });

      const iframe = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(iframe);
      await iframe.waitForFunction(() => document.querySelector('video[data-clip-id="front"][data-video-overlay]') && typeof (window as any).__ff?.seek === "function");
      const positions = [[30, 96], [71, 90], [96, 92], [112, 112]] as const;
      const inspect = async (frame: number) => {
        await iframe.evaluate(async frame => {
          const engine = (window as any).__ff;
          engine.stopLive(); await engine.seek((frame + 0.1) * 125);
        }, frame);
        const image = await (await page.waitForSelector("#player"))!.screenshot({ encoding: "base64" });
        return page.evaluate(async (encoded, positions) => {
          const img = new Image(); img.src = "data:image/png;base64," + encoded; await img.decode();
          const canvas = new OffscreenCanvas(192, 192), ctx = canvas.getContext("2d")!; ctx.drawImage(img, 0, 0, 192, 192);
          return positions.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
        }, image, positions);
      };
      const preview: number[][][] = [];
      for (const frame of [0, 2, 4, 6, 7]) preview.push(await inspect(frame));
      assert.ok(preview[1]![2]![2]! > 160, JSON.stringify(preview));
      assert.ok(preview[1]![1]![2]! > preview[1]![0]![2]! + 30 && preview[1]![1]![2]! < preview[1]![2]![2]! - 30);
      assert.ok(preview[2]![3]![2]! < preview[1]![3]![2]! - 50);
      assert.deepEqual(preview[0], preview[4]);
      assert.deepEqual(preview[3]![2], preview[0]![2]);
      assert.notDeepEqual(preview[3]![3], preview[0]![3]);

      const outPath = join(dir, "overlay-out.mp4");
      const summaries: string[] = [];
      const progress = (_stage: string, _percent: number, detail?: string) => { if (detail?.includes("CEF em VRAM:")) summaries.push(detail); };
      const result = await renderComposition({ entry, outPath, ffmpeg, ffprobe, vram: true, strictVram: true,
        gpu: "hardware", codec: "av1", preset: "draft", loudness: false, onProgress: progress });
      assert.deepEqual([result.videoRoute, result.frames, result.hasAudio], ["cef-vulkan", 8, false]);
      const actual = [0, 2, 4, 6, 7].map(() => [] as number[][]);
      for (const [x, y] of positions) {
        const sample = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk",
          "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", outPath,
          "-vf", `select='eq(n,0)+eq(n,2)+eq(n,4)+eq(n,6)+eq(n,7)',libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`,
          "-fps_mode", "passthrough", "-frames:v", "5", "-f", "rawvideo", "pipe:1"], { maxBuffer: 4096 });
        assert.equal(sample.length, 80);
        actual.forEach((pixels, i) => pixels.push([...sample.subarray(i * 16, i * 16 + 3)]));
      }
      t.diagnostic(JSON.stringify({ preview, export: actual }));
      assert.ok(actual.every((frame, i) => frame.every((pixel, j) => pixel.every((value, c) => Math.abs(value - preview[i]![j]![c]!) <= 17))), JSON.stringify({ preview, export: actual }));

      await page.locator("#editVideoOverlay").click();
      await page.$eval("#overlayBlur", input => { (input as HTMLInputElement).value = "6"; });
      await page.$eval("#overlayPresetSettings", section => { (section as HTMLDetailsElement).open = true; });
      await page.type("#overlayPresetName", "Produto com desfoque");
      const model = page.waitForResponse(response => response.url().endsWith("/api/video-overlay-presets") && response.request().method() === "POST");
      await page.locator("#saveOverlayPreset").click();
      const modelReply = await model;
      assert.equal(modelReply.status(), 200, await modelReply.text());
      assert.equal(await readFile(entry, "utf8"), edited);
      await page.waitForFunction(() => document.querySelector("#savedOverlayPresets option:last-child")?.textContent === "Produto com desfoque");
      await page.$eval("#overlayBlur", input => { (input as HTMLInputElement).value = "0"; });
      await page.select("#savedOverlayPresets", "0");
      assert.equal(await page.$eval("#overlayBlur", input => (input as HTMLInputElement).value), "6");
      const savedBlur = page.waitForResponse(response => response.url().endsWith("/api/clips/front/video-overlay"));
      await page.locator("#applyVideoOverlay").click();
      assert.equal((await savedBlur).status(), 200);
      await iframe.waitForFunction(() => JSON.parse(document.querySelector('video[data-clip-id="front"]')?.getAttribute("data-video-overlay") ?? "{}").blur === 6 && typeof (window as any).__ff?.seek === "function");
      const blurred = await inspect(2);
      assert.deepEqual(blurred[0], preview[1]![0]);
      assert.ok(blurred[2]![0]! < preview[1]![2]![0]! - 45, JSON.stringify({ blurred, sharp: preview[1] }));
      const blurPath = join(dir, "blur-out.mp4");
      const renderedBlur = await renderComposition({ entry, outPath: blurPath, ffmpeg, ffprobe, vram: true, strictVram: true,
        gpu: "hardware", codec: "av1", preset: "draft", loudness: false, onProgress: progress });
      assert.deepEqual([renderedBlur.videoRoute, renderedBlur.frames], ["cef-vulkan", 8]);
      const center = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk",
        "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", blurPath,
        "-vf", "select='eq(n,2)',libplacebo=w=2:h=2:crop_x=96:crop_y=92:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba",
        "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 4096 });
      assert.equal(center.length, 16);
      assert.ok([...center.subarray(0, 3)].every((value, c) => Math.abs(value - blurred[2]![c]!) <= 18), JSON.stringify({ rendered: [...center.subarray(0, 3)], preview: blurred[2] }));
      assert.equal(summaries.length, 2);
      for (const summary of summaries) assert.match(summary, /8 frames, \d+ texturas, 0 software/);
      t.diagnostic(JSON.stringify({ blurred: blurred[2], mp4: [...center.subarray(0, 3)], summaries }));
      await page.close();
      assert.equal((await fetch(studio.url + "api/undo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), edited);
      assert.equal((await fetch(studio.url + "api/undo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), authored);
      assert.equal((await fetch(studio.url + "api/redo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), edited);
      await studio.close();
      studio = await startStudio({ entry });
      const reopened = await (await fetch(studio.url + "api/video-overlay-presets")).json();
      assert.deepEqual(reopened.presets, [{ name: "Produto com desfoque", overlay: { ...settings, blur: 6 } }]);
    } finally { await browser.close(); await studio.close(); }
  });
});
