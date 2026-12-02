import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("zoom do preview preserva quadro, guias e seleção em telas e formatos distintos", { timeout: 120_000 }, async (t) => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    for (const [width, height, screen] of [[1080, 1920, 430], [1920, 1080, 980], [1080, 1920, 1440]] as const) {
      await withTempDir("ff-zoom-", async (dir) => {
        const entry = join(dir, "index.html");
        const source = `<!doctype html><html><body style="margin:0"><div data-composition-id="main" data-root="true" data-width="${width}" data-height="${height}" data-fps="30" data-duration="4"><div data-clip-id="target" data-start="0" data-duration="4" style="position:absolute;left:100px;top:100px;width:200px;height:150px;background:red">Teste</div></div></body></html>`;
        await writeFile(entry, source);
        const studio = await startStudio({ entry });
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        try {
          await page.setViewport({ width: screen, height: 900 });
          await page.goto(studio.url);
          await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument?.querySelector('[data-clip-id="target"]'));
          await page.click('#layersButton');
          await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent === 'target'));
          const id = await page.$$eval('#layerPicker option', os => (os.find(o => o.textContent === 'target') as HTMLOptionElement).value);
          await page.select('#layerPicker', id);
          await page.waitForFunction(() => !(document.querySelector('#layerOutline') as HTMLElement).hidden);
          await page.click('#guidesToggle');
          for (const value of ['0.5', '1', '2', 'fit']) {
            await page.select('#playerZoom', value);
            const data = await page.evaluate(() => {
              const frame = document.querySelector('#playerFrame')!.getBoundingClientRect();
              const outline = document.querySelector('#layerOutline')!.getBoundingClientRect();
              const guide = document.querySelector('.guide-action')!.getBoundingClientRect();
              const scroll = document.querySelector('#playerScroll')!;
              return { w: frame.width, h: frame.height, ow: outline.width, ox: outline.left - frame.left, gx: guide.left - frame.left, sw: scroll.scrollWidth, cw: scroll.clientWidth, sh: scroll.scrollHeight, ch: scroll.clientHeight };
            });
            const scale = data.w / width;
            assert.ok(Math.abs(data.h / height - scale) < 0.001);
            if (value !== 'fit') assert.ok(Math.abs(scale - Number(value)) < 0.001);
            assert.ok(Math.abs(data.ow - 200 * scale) < 3, JSON.stringify(data));
            assert.ok(Math.abs(data.ox - 100 * scale) < 2);
            assert.ok(Math.abs(data.gx - data.w * 0.05) < 2);
            if (value === '2') {
              assert.ok(data.sw > data.cw && data.sh > data.ch);
              const scrolled = await page.$eval('#playerScroll', el => { el.scrollLeft = 100; el.scrollTop = 100; return [el.scrollLeft, el.scrollTop]; });
              assert.ok(scrolled[0]! > 0 && scrolled[1]! > 0);
            }
          }
          assert.equal(await readFile(entry, 'utf8'), source);
        } finally { await page.close(); await studio.close(); }
      });
    }
  } finally { await browser.close(); }
});
