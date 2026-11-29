import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("exportação exibe erro para destino escolhido com extensão incompatível", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-ui-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      await page.select('#exportAcceleration', 'standard');
      await page.$eval('#exportOutput', el => { (el as HTMLInputElement).value = 'pasta/meu-video.webm'; });
      const response = page.waitForResponse(r => r.url().endsWith('/api/export') && r.request().method() === 'POST');
      await page.click('#exportStart');
      assert.equal((await response).status(), 400);
      await page.waitForFunction(() => /precisa terminar em .mp4/i.test(document.querySelector('#exportDiagnostics')?.textContent || ''));
      assert.equal(await page.$eval('#exportOutput', el => (el as HTMLInputElement).value), 'pasta/meu-video.webm');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("exportação da seleção envia limites I/O com fim exclusivo", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-range-ui-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.keyboard.press('i');
      await page.keyboard.press('o');
      await page.click('#exportButton');
      await page.select('#exportAcceleration', 'standard');
      await page.select('#exportRange', 'selection');
      await page.setRequestInterception(true);
      let body: any;
      page.on('request', request => {
        if (request.url().endsWith('/api/export') && request.method() === 'POST') {
          body = JSON.parse(request.postData()!);
          void request.respond({ status: 400, contentType: 'application/json', body: '{"code":"E_TEST","message":"teste"}' });
        } else void request.continue();
      });
      await page.click('#exportStart');
      await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('teste'));
      assert.deepEqual(body.frameRange, { startFrame: 0, endFrame: 1 });
    } finally { await browser.close(); await studio.close(); }
  });
});
