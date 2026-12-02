// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

const html = (extra = "") => '<main data-composition-id="test" data-width="256" data-height="256" data-fps="24" data-duration="0.5">' +
  '<video data-clip-id="v" src="source.mp4" data-duration="0.5" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" ' + extra + '></video></main>';

test("contrato de redução de ruído aceita ajuste e zero, e recusa intensidade inválida", () => {
  for (const strength of [0, 0.25, 4, 10]) {
    const parsed = loadComposition(html('data-video-denoise="' + strength + '"'));
    assert.equal(parsed.ok, true, JSON.stringify(parsed.diagnostics));
    assert.equal(parsed.clips[0]?.videoDenoise, strength || undefined);
  }
  for (const strength of [-1, 10.001, "NaN", ""]) {
    assert.ok(loadComposition(html('data-video-denoise="' + strength + '"')).diagnostics.some(d => d.code === "E_VIDEO_DENOISE_INVALID"));
  }
});

test("inspetor salva intensidade de retoque de vídeo e permite desligar após reabertura", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-denoise-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, html());
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.setRequestInterception(true);
      page.on("request", req => {
        if (new URL(req.url()).pathname === "/preview") void req.respond({ status: 200, contentType: "text/html", body: "<!doctype html>" });
        else void req.continue();
      });
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="v"]').click();
      const value = () => page.$eval("#fieldDenoise", input => (input as HTMLInputElement).value);
      assert.equal(await value(), "0");
      const save = async (strength: string) => {
        await page.locator("#fieldDenoise").fill(strength);
        const response = page.waitForResponse(res => res.url().endsWith("/api/clips/v") && res.request().method() === "POST");
        await page.locator("#applyButton").click();
        assert.equal((await response).status(), 200);
      };
      await save("4.5");
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.videoDenoise, 4.5);
      await page.reload();
      await page.locator('.clip-bar[data-clip-id="v"]').click();
      assert.equal(await value(), "4.5");
      await save("0");
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.videoDenoise, undefined);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("inspetor informa se a prévia realmente mostra a redução de ruído", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-denoise-status-", async dir => {
    const entry = join(dir, "index.html"); await writeFile(entry, html('data-video-denoise="4"'));
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setRequestInterception(true);
      page.on("request", req => {
        const url = new URL(req.url());
        if (url.pathname === "/preview") {
          const proxy = url.searchParams.get("proxy") === "1" ? ',"videoProxy":{"fps":24,"elapsed":0}' : "";
          const ready = url.searchParams.get("fail") === "1" ? 'new Promise((_,reject)=>setTimeout(()=>reject(new Error("falha")),100))' : "Promise.resolve()";
          void req.respond({ status: 200, contentType: "text/html", body: `<!doctype html><script>window.__ff={ready:${ready}};window.__ffMedia={clips:[{"clipId":"v"${proxy}}]}</script>` });
        } else void req.continue();
      });
      await page.goto(studio.url); await page.locator('.clip-bar[data-clip-id="v"]').click();
      await page.waitForFunction(() => document.querySelector("#denoisePreviewStatus")?.textContent?.includes("não aparece"));
      await page.$eval("#player", frame => { (frame as HTMLIFrameElement).src = "/preview?proxy=1"; });
      await page.waitForFunction(() => document.querySelector("#denoisePreviewStatus")?.textContent?.includes("aplicada"));
      await page.$eval("#player", frame => { (frame as HTMLIFrameElement).src = "/preview?proxy=1&fail=1"; });
      await page.waitForFunction(() => document.querySelector("#denoisePreviewStatus")?.textContent?.includes("Não foi possível confirmar"));
    } finally { await browser.close(); await studio.close(); }
  });
});

test("retoque Vulkan reduz ruído em região plana e preserva a borda móvel após oclusão", { timeout: 180_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em uma GPU NVIDIA");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-denoise-gpu-", async dir => {
    const entry = join(dir, "index.html");
    const source = join(dir, "source.mp4");
    const hw = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
    const luma = "if(between(Y,76,160),if(between(X,104,148),220,if(between(X,36+9*N,96+9*N),160,68)),68)";
    execFileSync(ffmpeg, ["-v", "error", ...hw, "-f", "lavfi", "-i",
      "color=s=256x256:r=24:d=0.5,geq=lum='" + luma + "':cb=128:cr=128,noise=alls=50:allf=t+u:all_seed=21",
      "-vf", "format=nv12,hwupload", "-an", "-c:v", "av1_vulkan", "-b:v", "4M", source], { stdio: "pipe" });
    const render = async (name: string, extra: string) => {
      await writeFile(entry, html(extra));
      const outPath = join(dir, name + ".mp4");
      const messages: string[] = [];
      const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "high",
        targetVideoBitrate: 4_000_000, workers: 1, onProgress: (_, __, message) => { if (message) messages.push(message); } });
      assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 12);
      assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join("\n"));
      return outPath;
    };
    const off = await render("sem", "");
    const zero = await render("zero", 'data-video-denoise="0"');
    const active = await render("intensidade-10", 'data-video-denoise="10"');
    const pixels = (file: string, crop: { x: number; y: number; w: number; h: number }, frame: number) => execFileSync(ffmpeg, [
      "-v", "error", ...hw, "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", String(frame / 24 - 0.0001),
      "-i", file, "-map", "0:v:0", "-vf",
      "libplacebo=w=" + crop.w + ":h=" + crop.h + ":crop_x=" + crop.x + ":crop_y=" + crop.y + ":crop_w=" + crop.w + ":crop_h=" + crop.h +
      ":format=nv12:colorspace=smpte170m:range=tv:dithering=none,hwdownload,format=nv12",
      "-frames:v", "1", "-f", "rawvideo", "-"], { maxBuffer: crop.w * crop.h * 2 }).subarray(0, crop.w * crop.h);
    const flat = { x: 16, y: 16, w: 32, h: 32 };
    const edge = { x: 132, y: 100, w: 84, h: 16 };
    const deviation = (data: Buffer) => {
      const mean = data.reduce((sum, value) => sum + value, 0) / data.length;
      return Math.sqrt(data.reduce((sum, value) => sum + (value - mean) ** 2, 0) / data.length);
    };
    const before = deviation(pixels(off, flat, 7)), after = deviation(pixels(active, flat, 7));
    t.diagnostic("desvio de luma em área plana: " + before.toFixed(2) + " → " + after.toFixed(2));
    assert.ok(after < before * 0.85, "o ruído de luma deve cair pelo menos 15%");
    for (const frame of [7, 8, 9]) {
      const unfiltered = pixels(off, edge, frame);
      assert.deepEqual(pixels(zero, edge, frame), unfiltered);
      const cut = (data: Buffer) => {
        for (let x = edge.w - 1; x >= 18; x--) {
          const total = Array.from({ length: edge.h }, (_, y) => data[y * edge.w + x]!).reduce((sum, value) => sum + value, 0);
          if (total / edge.h > 114) return x;
        }
        return -1;
      };
      assert.ok(Math.abs(cut(pixels(active, edge, frame)) - cut(unfiltered)) <= 2, "borda deslocou após oclusão no quadro " + frame);
    }
  });
});
