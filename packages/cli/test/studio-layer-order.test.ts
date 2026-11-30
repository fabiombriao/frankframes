// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-117: reordena irmãos sobrepostos e desfaz sem alterar outras camadas", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-order-", async dir => {
    const entry = join(dir, "index.html");
    const source = '<!doctype html><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="2" style="position:relative;width:256px;height:256px"><div data-clip-id="red" data-start="0" data-duration="2" style="position:absolute;left:20px;top:20px;width:120px;height:120px;background:red;z-index:10"></div><div data-clip-id="blue" data-start="0" data-duration="2" style="position:absolute;left:40px;top:40px;width:120px;height:120px;background:blue;z-index:20"></div><p data-clip-id="static" data-start="0" data-duration="2">Estático</p></main>';
    await writeFile(entry, source);
    const studio = await startStudio({ entry, rememberProject: false });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const verifyRender = async (name: string, channel: number) => t.test(`aceite GPU: ${name}`, {
        skip: process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" ? "defina FRANKFRAMES_GPU_ACCEPTANCE=1 em máquina com GPU compatível" : false,
      }, async () => {
        const pair = await resolveFfmpeg(), output = join(dir, name + '.mp4'), messages: string[] = [];
        const result = await renderComposition({ entry, ...pair, outPath: output, gpu: 'hardware', vram: true, strictVram: true, codec: 'av1', preset: 'draft', workers: 1,
          frameRange: { startFrame: 0, endFrame: 1 }, onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
        assert.equal(result.videoRoute, 'cef-vulkan'); assert.equal(result.frames, 1);
        assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join('\n'));
        const pixel = execFileSync(pair.ffmpeg, ['-v', 'error', '-xerror', '-init_hw_device', 'vulkan=vk:NVIDIA', '-filter_hw_device', 'vk',
          '-hwaccel', 'vulkan', '-hwaccel_device', 'vk', '-hwaccel_output_format', 'vulkan', '-i', output,
          '-vf', 'libplacebo=w=2:h=2:crop_x=60:crop_y=60:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba',
          '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1024 });
        assert.ok(pixel[channel]! > pixel[channel === 0 ? 2 : 0]! + 80, `cor inesperada no MP4 ${name}`);
      });
      const page = await browser.newPage(); await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="red"]');
      await page.click('.clip-bar[data-clip-id="red"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.includes('red')));
      const select = async (label: string) => {
        const value = await page.$$eval('#layerPicker option', (items, label) => (items.find(o => o.textContent?.trim() === label) as HTMLOptionElement | undefined)?.value, label);
        assert.ok(value, label); await page.select('#layerPicker', value);
        await page.waitForFunction(() => !(document.querySelector('#layerBringFront') as HTMLButtonElement).disabled);
      };
      const top = async () => {
        const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
        await frame.waitForSelector('[data-ff-scrub]');
        return frame.evaluate(() => document.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id'));
      };
      await select('red'); assert.equal(await top(), 'blue'); await verifyRender('original', 2);
      const saved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerBringFront'); assert.equal((await saved).status(), 200);
      await page.waitForFunction(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;
        return doc?.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id') === 'red';
      });
      assert.match(await readFile(entry, 'utf8'), /z-index:\s*21/);
      assert.ok((await readFile(entry, 'utf8')).includes('background:blue;z-index:20'));
      await verifyRender('frente', 0);
      const frontState = await readFile(entry, 'utf8');
      await page.waitForSelector('#layerSendBack:not([disabled])');
      const sentBack = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerSendBack'); assert.equal((await sentBack).status(), 200);
      await page.waitForFunction(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;
        return doc?.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id') === 'blue';
      });
      await verifyRender('tras', 2);
      await page.waitForSelector('#undoButton:not([disabled])');
      let undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), frontState);
      await page.waitForSelector('#undoButton:not([disabled])');
      undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), source);
      await page.waitForFunction(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;
        return doc?.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id') === 'blue';
      });
      await page.reload();
      await page.waitForSelector('.clip-bar[data-clip-id="red"]');
      await page.click('.clip-bar[data-clip-id="red"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'static'));
      await select('static');
      const staticFrame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(staticFrame);
      assert.equal(await staticFrame.$eval('[data-clip-id="static"]', el => getComputedStyle(el).position), 'static');
      await page.click('#layerSendBack');
      assert.match(await page.$eval('#layerDiagnostics', el => el.textContent || ''), /não aceita ordem/);
      assert.equal(await readFile(entry, 'utf8'), source);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-117: regra prioritária impede reordenação sem alterar arquivo", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-order-priority-", async dir => {
    const entry = join(dir, "index.html");
    const source = '<!doctype html><style>.locked{position:absolute;z-index:10 !important}</style><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="2"><div class="locked" data-clip-id="fixed" data-start="0" data-duration="2">Texto</div></main>';
    await writeFile(entry, source);
    const studio = await startStudio({ entry, rememberProject: false });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 900 }); await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="fixed"]');
      await page.click('.clip-bar[data-clip-id="fixed"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
      const value = await page.$$eval('#layerPicker option', items => (items.find(o => o.textContent?.trim() === 'fixed') as HTMLOptionElement).value);
      await page.select('#layerPicker', value); await page.waitForSelector('#layerBringFront:not([disabled])');
      await page.click('#layerBringFront');
      await page.waitForFunction(() => document.querySelector('#layerDiagnostics')?.textContent?.includes('prevalece'));
      assert.equal(await readFile(entry, 'utf8'), source);
      const animated = source.replace('<style>.locked{position:absolute;z-index:10 !important}</style>', '<style>@keyframes order{from{z-index:1}to{z-index:3}}.locked{position:absolute;animation:order 2s linear infinite}</style>');
      await writeFile(entry, animated); await page.reload();
      await page.waitForSelector('.clip-bar[data-clip-id="fixed"]');
      await page.click('.clip-bar[data-clip-id="fixed"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
      const animatedValue = await page.$$eval('#layerPicker option', items => (items.find(o => o.textContent?.trim() === 'fixed') as HTMLOptionElement).value);
      await page.select('#layerPicker', animatedValue); await page.waitForSelector('#layerBringFront:not([disabled])');
      await page.click('#layerBringFront');
      await page.waitForFunction(() => document.querySelector('#layerDiagnostics')?.textContent?.includes('animada'));
      assert.equal(await readFile(entry, 'utf8'), animated);
    } finally { await browser.close(); await studio.close(); }
  });
});
