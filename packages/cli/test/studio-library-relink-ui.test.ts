import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("biblioteca religa no Chrome, desfaz, refaz, recusa conflito e reabre", {timeout: 60000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-relink-ui-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><img data-clip-id="foto" data-start="0" data-duration="2" src="assets/antiga.png"></main>';
    await mkdir(join(dir, "assets", "Câmera"), { recursive: true }); await writeFile(entry, original);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=", "base64");
    await writeFile(join(dir, "assets", "antiga.png"), png); await writeFile(join(dir, "assets", "Câmera", "nova.png"), png);
    let studio = await startStudio({entry});
    const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox"], defaultViewport:{width:1600,height:900}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(10000);
      const open = async () => { await page.goto(studio.url); await page.waitForSelector('.clip-bar'); await page.click('.clip-bar'); await page.click('#libraryButton'); await page.waitForFunction(() => Array.from(document.querySelectorAll('#librarySelect option')).some(o => o.textContent?.includes('nova.png'))); await page.select('#librarySelect', await page.$eval('#librarySelect', el => Array.from((el as HTMLSelectElement).options).find(o => o.text.includes('nova.png'))!.value)); };
      await open(); await page.type('#librarySearch', 'camera nova');
      assert.equal(await page.$eval('#librarySelect', el => (el as HTMLSelectElement).options.length), 1);
      await page.waitForFunction(() => !(document.querySelector('#libraryRelink') as HTMLButtonElement).disabled);
      await page.click('#libraryRelink'); await page.waitForFunction(() => document.querySelector('#libraryStatus')?.textContent?.includes('alterada para'));
      assert.match(await readFile(entry, 'utf8'), /src="assets\/Câmera\/nova.png"/);
      await page.waitForFunction(() => {
        const frame = document.querySelector('#player') as HTMLIFrameElement;
        return frame?.contentDocument?.querySelector('[data-clip-id="foto"]')?.getAttribute('src') === 'assets/Câmera/nova.png';
      });
      await page.click('#undoButton'); await page.waitForFunction(() => document.querySelector('#libraryRelinkInfo')?.textContent?.includes('fonte atual: assets/antiga.png'));
      assert.equal(await readFile(entry, 'utf8'), original);
      await page.click('#redoButton'); await page.waitForFunction(() => document.querySelector('#libraryRelinkInfo')?.textContent?.includes('fonte atual: assets/Câmera/nova.png'));
      const saved = await readFile(entry, 'utf8'); assert.match(saved, /src="assets\/Câmera\/nova.png"/);
      await page.$eval('#librarySearch', el => { (el as HTMLInputElement).value = ''; el.dispatchEvent(new Event('input', {bubbles:true})); });
      await writeFile(entry, saved + '<!-- externo -->');
      await page.select('#librarySelect', await page.$eval('#librarySelect', el => Array.from((el as HTMLSelectElement).options).find(o => o.text.includes('antiga.png'))!.value));
      const conflict = page.waitForResponse(r => r.url().endsWith('/api/library/relink') && r.request().method() === 'POST');
      await page.click('#libraryRelink'); assert.equal((await conflict).status(), 409);
      await page.waitForFunction(() => /alter|revis|conflit/i.test(document.querySelector('#libraryStatus')?.textContent || ''));
      assert.equal(await readFile(entry, 'utf8'), saved + '<!-- externo -->');
      await studio.close(); studio = await startStudio({entry}); await open();
      assert.match(await page.$eval('#libraryRelinkInfo', el => el.textContent!), /nova.png/);
    } finally { await browser.close(); await studio.close(); }
  });
});
