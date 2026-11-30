import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { loadComposition } from "@frankframes/contract";
import { execFileSync } from "node:child_process";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("Studio cria transição em clip curto e desfaz e refaz", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-transition-ui-");
  const entry = join(dir, "index.html");
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="0.2">A</div><div data-clip-id="b" data-start="0.2" data-duration="1">B</div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage();
    await page.goto(studio.url);
    await page.locator('.clip-bar[data-clip-id="b"]').click();
    await page.locator('#transitionSection [data-motion-picker="transition"]').click();
    await page.hover('#transitionSection [data-preset="dissolver"]');
    assert.equal(await page.$eval('#transitionSection .motion-popover-img', el => el.getAttribute('alt')), 'Prévia de Dissolver');
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/b/transition') && r.request().method() === 'POST');
    await page.click('#transitionSection [data-preset="dissolver"]');
    assert.equal((await response).status(), 200);
    const changed = await readFile(entry, "utf8");
    assert.match(changed, /data-start="a - 0\.1"/);
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo'));
    await page.click('#undoButton');
    assert.equal((await undo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), source);
    await page.waitForFunction(() => !(document.querySelector('#redoButton') as HTMLButtonElement).disabled);
    const redo = page.waitForResponse(r => r.url().endsWith('/api/redo'));
    await page.click('#redoButton');
    assert.equal((await redo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), changed);
  } finally { await browser.close(); await studio.close(); }
});

test("EDT-141 galeria aceita arraste para clipe adjacente e desfaz sem alterar as curvas", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-transition-gallery-");
  const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="7"><div data-clip-id="a" data-start="0" data-duration="2" data-keyframes='[{"time":0,"rotate":0,"curve":"freio"},{"time":1,"rotate":5}]'>A</div><div data-clip-id="b" data-start="2" data-duration="2" data-keyframes='[{"time":0,"blur":1,"curve":"suave"},{"time":1,"blur":2}]'>B</div><div data-clip-id="c" data-start="5" data-duration="1">C</div></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage();
    await page.goto(studio.url);
    await page.click("#transitionGallery summary");
    await page.waitForSelector('[data-transition-preset="dissolver"]', { visible: true });
    const drag = (clipId: string) => page.evaluate((id) => {
      const item = document.querySelector('[data-transition-preset="dissolver"]') as HTMLButtonElement;
      const target = document.querySelector('.clip-bar[data-clip-id="' + id + '"]')!;
      const dataTransfer = new DataTransfer();
      const event = (type: string) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
      item.dispatchEvent(event("dragstart"));
      target.dispatchEvent(event("dragover"));
      const highlighted = target.classList.contains("is-transition-drop");
      target.dispatchEvent(event("drop"));
      item.dispatchEvent(event("dragend"));
      return highlighted;
    }, clipId);
    assert.equal(await drag("c"), false);
    assert.equal(await readFile(entry, "utf8"), source);
    const written = page.waitForResponse(response => response.url().endsWith("/api/clips/b/transition") && response.request().method() === "POST");
    assert.equal(await drag("b"), true);
    assert.equal((await written).status(), 200);
    await page.waitForSelector('.ff-transition[data-clip-id="b"]');
    const after = await readFile(entry, "utf8");
    assert.match(after, /data-start="a - 0\.5"/);
    assert.match(after, /data-transition="dissolver"/);
    const curves = (html: string) => loadComposition(html).clips.map(clip => [clip.id, clip.keyframes]);
    assert.deepEqual(curves(after), curves(source));
    const undo = page.waitForResponse(response => response.url().endsWith("/api/undo"));
    await page.click("#undoButton");
    assert.equal((await undo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), source);
    const stale = await fetch(studio.url + "api/clips/b/transition", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ preset: "dissolver", dur: 0.5, revision: "stale" }),
    });
    assert.equal(stale.status, 409);
    assert.equal(await readFile(entry, "utf8"), source);
  } finally { await browser.close(); await studio.close(); }
});

test("EDT-141 compara o início, meio e fim do Dissolver na prévia e em CEF/Vulkan", { timeout: 90000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar a transição na GPU");
  const chrome = await resolveChrome();
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  await withTempDir("ff-transition-parity-", async dir => {
    const entry = join(dir, "index.html");
    const source = '<!doctype html><html><body style="margin:0;background:#000"><main data-composition-id="transition" data-width="640" data-height="384" data-fps="30" data-duration="4"><div style="position:absolute;inset:0;background:#ff0000" data-track="1" data-clip-id="a" data-start="0" data-duration="2"></div><div style="position:absolute;inset:0;background:#0000ff" data-track="2" data-clip-id="b" data-start="2" data-duration="2"></div></main></body></html>';
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const post = (route: string, body: object) => fetch(studio.url + route, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const change = async (dur: number) => {
        const response = await post("api/clips/b/transition", { preset: "dissolver", dur });
        assert.equal(response.status, 200, await response.clone().text());
      };
      await change(0.5);
      const short = await readFile(entry, "utf8");
      await change(1);

      const page = await browser.newPage();
      await page.goto(studio.url + "preview");
      await page.waitForFunction("typeof window.__ff?.seek === 'function'");
      const previewOpacity = [];
      for (const ms of [1000, 1500, 2000]) {
        previewOpacity.push(await page.evaluate(`(async () => {
          window.__ff.stopLive(); await window.__ff.seek(${ms});
          return Number(getComputedStyle(document.querySelector('[data-clip-id="b"]')).opacity);
        })()`));
      }
      const video = join(dir, "transicao.mp4");
      const output = await renderComposition({
        entry, outPath: video, ffmpeg, ffprobe, gpu: "hardware", codec: "av1", preset: "draft",
        vram: true, strictVram: true, frameRange: { startFrame: 30, endFrame: 61 },
      });
      assert.deepEqual([output.videoRoute, output.frames], ["cef-vulkan", 31]);
      const samples = [0, 0.5, 1].map(time => execFileSync(ffmpeg, [
        "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk",
        "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-ss", String(time), "-i", video,
        "-vf", "libplacebo=w=2:h=2:crop_x=320:crop_y=192:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba",
        "-frames:v", "1", "-f", "rawvideo", "pipe:1",
      ], { maxBuffer: 1024 }));
      assert.equal(previewOpacity[0], 0);
      assert.ok(Number(previewOpacity[1]) > 0.2 && Number(previewOpacity[1]) < 0.95, JSON.stringify(previewOpacity));
      assert.equal(previewOpacity[2], 1);
      for (const [i, sample] of samples.entries()) {
        assert.equal(sample.length, 16);
        const opacity = previewOpacity[i] as number;
        assert.ok(Math.abs(sample[0]! / 255 - (1 - opacity)) < 0.15 && Math.abs(sample[2]! / 255 - opacity) < 0.15, JSON.stringify([...sample]));
      }
      t.diagnostic("Amostras RGBA CEF/Vulkan " + JSON.stringify(samples.map(sample => [...sample.subarray(0, 4)])));
      assert.equal((await post("api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), short);
      assert.equal((await post("api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), source);
    } finally { await browser.close(); await studio.close(); }
  });
});
