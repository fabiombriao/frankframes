// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, renderPreviewAudio, resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { syncMulticamAudio } from "../src/studio-multicam.ts";
import { startStudio } from "../src/studio-server.ts";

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
        const page = await browser.newPage();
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
