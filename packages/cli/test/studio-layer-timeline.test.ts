// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-116: camadas de clip legado na timeline selecionam o editor e desfazem", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) { t.skip("Chrome indisponível"); return; }
  await withTempDir("ff-layers-timeline-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = '<!doctype html><html><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><div data-clip-id="card" data-start="0" data-duration="3"><div class="folha-fundo" data-clip-id="folha-fundo" aria-hidden="true"></div><h1>Folha de pagamento</h1><span>+</span><p>Custo fixo</p></div></main></body></html>';
    await writeFile(entry, original);
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url);
      await page.waitForSelector('[aria-label="Camadas de card"]');
      await page.click('[aria-label="Camadas de card"]');
      assert.deepEqual(await page.$$eval('.layer-bar', els => els.map(el => el.textContent)), ['Fundo', 'Folha de pagamento', '+', 'Custo fixo']);
      assert.equal(await readFile(entry, 'utf8'), original);
      for (const label of ['Fundo', 'Folha de pagamento', '+', 'Custo fixo']) {
        const bars = await page.$$('.layer-bar');
        const bar = bars[['Fundo', 'Folha de pagamento', '+', 'Custo fixo'].indexOf(label)]!;
        await bar.click();
        await page.waitForFunction((text) => (document.querySelector('#layerPicker') as HTMLSelectElement).selectedOptions[0]?.textContent?.endsWith(text), {}, label);
        assert.equal(await bar.evaluate(el => el.getAttribute('aria-pressed')), 'true');
      }
      await page.click('#zoomIn');
      assert.equal(await page.$$eval('.layer-bar', els => els.length), 4);
      await page.$eval('#timelineScroll', el => { el.scrollLeft = 0; });
      await page.click('[aria-label="Camadas de card"]');
      assert.equal(await page.$('.layer-bar'), null);
      await page.click('[aria-label="Camadas de card"]');
      await page.click('.layer-bar:nth-child(1)');
      await page.waitForFunction(() => (document.querySelector('#layerPicker') as HTMLSelectElement).selectedOptions[0]?.textContent?.includes('Fundo'));
      const input = '[data-layer-property="background-color"]';
      await page.type(input, 'red');
      const response = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerApply');
      assert.equal((await response).status(), 200);
      await page.waitForSelector('#undoButton:not([disabled])');
      assert.match(await readFile(entry, 'utf8'), /background-color: red/);
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton');
      assert.equal((await undo).status(), 200);
      await page.waitForFunction(() => !document.querySelector('#undoButton') || (document.querySelector('#undoButton') as HTMLButtonElement).disabled);
      assert.equal(await readFile(entry, 'utf8'), original);
    } finally { await browser.close(); await server.close(); }
  });
});

test("EDT-116: resposta atrasada preserva arrasto e expansão respeita clips aninhados", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) { t.skip("Chrome indisponível"); return; }
  await withTempDir("ff-layer-race-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<!doctype html><html><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="pai" data-start="1" data-duration="8"><p>Elemento pai</p><div data-clip-id="filho" data-start="2" data-duration="2"><span>Elemento filho</span></div></div></main></body></html>');
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.setRequestInterception(true);
      let release: (() => void) | undefined;
      const held = new Promise<void>(resolve => { release = resolve; });
      let intercepted = false;
      page.on('request', request => {
        if (!intercepted && request.url().endsWith('/api/layers') && request.method() === 'GET') {
          intercepted = true;
          void held.then(() => request.continue());
        } else void request.continue();
      });
      await page.goto(server.url);
      await page.waitForFunction(() => !!document.querySelector('.clip-bar[data-clip-id="pai"]'));
      await page.waitForFunction(() => true);
      const bar = (await page.$('.clip-bar[data-clip-id="pai"]'))!;
      const box = (await bar.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 });
      release!();
      await page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'GET');
      assert.equal(await bar.evaluate(el => el.isConnected), true, 'a resposta não remove a barra durante o arrasto');
      const patch = page.waitForResponse(r => r.url().includes('/api/clips/pai') && r.request().method() === 'POST');
      await page.mouse.up();
      assert.equal((await patch).status(), 200);
      await page.waitForSelector('[aria-label="Camadas de pai"]');
      await page.click('[aria-label="Camadas de pai"]');
      const labels = await page.$$eval('.layer-bar', els => els.map(el => el.textContent));
      assert.ok(labels.includes('Elemento pai'));
      assert.ok(!labels.includes('Elemento filho'));
      await writeFile(entry, (await readFile(entry, 'utf8')).replace('Elemento pai', 'Elemento alterado'));
      await page.click('.layer-bar');
      await page.waitForFunction(() => document.querySelector('#layerDiagnostics')?.textContent?.includes('mudou'));
      assert.equal(await page.$eval('#layerPicker', el => (el as HTMLSelectElement).value), '');
      await page.click('#zoomIn');
      await page.$eval('#timelineScroll', el => { el.scrollLeft = 100; });
      const positions = await page.evaluate(() => {
        const toggle = document.querySelector('[aria-label="Camadas de pai"]')!.getBoundingClientRect();
        const clip = document.querySelector('.clip-bar[data-clip-id="pai"]')!.getBoundingClientRect();
        return { delta: Math.abs(toggle.left - clip.left), width: toggle.width };
      });
      assert.ok(positions.delta < 1 && positions.width <= 21, JSON.stringify(positions));
    } finally { await browser.close(); await server.close(); }
  });
});
