import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("guias de ação e texto acompanham o quadro e não entram no projeto ou exportação", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  for (const [width, height] of [[360, 640], [640, 360]]) await withTempDir("ff-guides-", async dir => {
    const entry = join(dir, "index.html");
    const original = `<main data-composition-id="test" data-width="${width}" data-height="${height}" data-fps="30" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>`;
    await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="a"]');
      assert.equal(await page.$eval('#guidesToggle', e => e.getAttribute('aria-pressed')), 'false');
      await page.focus('#guidesToggle'); await page.keyboard.press('Space');
      assert.equal(await page.$eval('#guidesToggle', e => e.getAttribute('aria-pressed')), 'true');
      const sizes = await page.evaluate(() => {
        const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        const f = rect('#playerFrame'), a = rect('.guide-action'), b = rect('.guide-text');
        return [(a.left-f.left)/f.width, (a.top-f.top)/f.height, (b.left-f.left)/f.width, (b.top-f.top)/f.height];
      });
      for (const [i, n] of sizes.entries()) assert.ok(Math.abs(n - (i < 2 ? .05 : .1)) < .01);
      const frame = await (await page.$('#player'))!.contentFrame(); assert.ok(frame);
      assert.equal(await frame.$('.player-guides'), null);
      assert.equal(await readFile(entry, 'utf8'), original);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton'); await page.select('#exportAcceleration', 'standard');
      let body = '';
      await page.setRequestInterception(true);
      page.on('request', req => { if (req.url().endsWith('/api/export') && req.method() === 'POST') { body = req.postData()!; void req.respond({status: 400, contentType: 'application/json', body: '{"code":"E_TEST","message":"teste"}'}); } else void req.continue(); });
      await page.click('#exportStart'); await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('teste'));
      assert.doesNotMatch(body, /guides|guia/i); assert.equal(await readFile(entry, 'utf8'), original);
      await page.keyboard.press('Escape');
      await page.focus('#guidesToggle'); await page.keyboard.press('Enter');
      assert.equal(await page.$eval('#guidesToggle', e => e.getAttribute('aria-pressed')), 'false');
    } finally { await browser.close(); await studio.close(); }
  });
});
