import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("presets de quadro são rascunho até aplicar e participam do histórico", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-size-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<style>.x{width:77px}</style><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="2"><div class="x" data-clip-id="a" data-start="0" data-duration="2">teste</div></main>';
    await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="a"]');
      await page.click('#compositionButton');
      assert.equal(await page.$eval('#compSizePreset', (e) => (e as HTMLSelectElement).value), 'custom');
      for (const [preset, width, height] of [['portrait','1080','1920'], ['landscape','1920','1080'], ['square','1080','1080']]) {
        await page.select('#compSizePreset', preset!);
        assert.equal(await page.$eval('#compWidth', (e) => (e as HTMLInputElement).value), width);
        assert.equal(await page.$eval('#compHeight', (e) => (e as HTMLInputElement).value), height);
        assert.equal(await readFile(entry, 'utf8'), original);
      }
      const external = original.replace("teste</div>", "externo</div>");
      await writeFile(entry, external);
      const conflict = page.waitForResponse(r => r.url().endsWith('/api/composition') && r.request().method() === 'POST');
      await page.click('#compositionApply');
      assert.equal((await conflict).status(), 409);
      await page.waitForFunction(() => document.querySelector('#compositionFormDiagnostics')?.textContent?.includes('E_SOURCE_STALE'));
      assert.equal(await page.$eval('#compSizePreset', e => (e as HTMLSelectElement).value), 'square');
      assert.equal(await page.$eval('#compWidth', e => (e as HTMLInputElement).value), '1080');
      assert.equal(await readFile(entry, 'utf8'), external);
      await writeFile(entry, original);
      await page.click('#compositionApply');
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement).disabled);
      assert.match(await readFile(entry, 'utf8'), /data-width="1080" data-height="1080"/);
      assert.match(await readFile(entry, 'utf8'), /\.x\{width:77px\}/);
      await page.click('#undoButton'); await page.waitForFunction(() => !(document.querySelector('#redoButton') as HTMLButtonElement).disabled);
      assert.equal(await readFile(entry, 'utf8'), original);
      await page.click('#redoButton'); await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement).disabled);
      assert.match(await readFile(entry, 'utf8'), /data-width="1080" data-height="1080"/);
      await page.reload(); await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.click('#compositionButton');
      assert.equal(await page.$eval('#compSizePreset', (e) => (e as HTMLSelectElement).value), 'square');
      await page.select('#compSizePreset', 'custom');
      await page.$eval('#compWidth', (e) => { (e as HTMLInputElement).value = '800'; e.dispatchEvent(new Event('input', { bubbles: true })); });
      assert.equal(await page.$eval('#compSizePreset', (e) => (e as HTMLSelectElement).value), 'custom');
      const saved = page.waitForResponse(r => r.url().endsWith('/api/composition') && r.request().method() === 'POST' && r.ok());
      await page.click('#compositionApply'); await saved;
      assert.match(await readFile(entry, 'utf8'), /data-width="800" data-height="1080"/);
      await page.reload(); await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.click('#compositionButton');
      assert.equal(await page.$eval('#compWidth', (e) => (e as HTMLInputElement).value), '800');
      assert.equal(await page.$eval('#compSizePreset', (e) => (e as HTMLSelectElement).value), 'custom');
    } finally { await browser.close(); await studio.close(); }
  });
});

