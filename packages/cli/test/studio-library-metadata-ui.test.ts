import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("metadados da prévia acompanham a fonte e não alteram o projeto", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-library-metadata-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><img data-clip-id="missing" src="assets/ausente.png" data-start="0" data-duration="1"></main>';
    await writeFile(entry, original); await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "assets", "imagem.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); await page.goto(studio.url); await page.click("#libraryButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#librarySelect option')).some(o => o.textContent?.includes('imagem.png')));
      const selectSource = async (name: string) => { const value = await page.$$eval('#librarySelect option', (els, n) => (els.find(e => e.textContent?.includes(n)) as HTMLOptionElement).value, name); await page.select('#librarySelect', value); };
      await selectSource('imagem.png');
      await page.waitForFunction(() => document.querySelector('#libraryMetadata')?.textContent?.includes('1 × 1'));
      assert.equal(await page.$eval('#libraryMetadata', el => el.getAttribute('role')), 'status');
      await selectSource('ausente.png');
      assert.match(await page.$eval('#libraryStatus', el => el.textContent!), /ausente ou indisponível/);
      assert.doesNotMatch(await page.$eval('#libraryMetadata', el => el.textContent!), /1 × 1/);
      assert.equal(await readFile(entry, 'utf8'), original);
    } finally { await browser.close(); await studio.close(); }
  });
});

