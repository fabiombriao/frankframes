import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("biblioteca filtra pastas e subpastas junto com nome e tipo sem alterar o projeto", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-library-folder-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>';
    await writeFile(entry, original);
    await mkdir(join(dir, "assets", "viagem", "praia"), { recursive: true });
    await mkdir(join(dir, "assets", "trabalho"), { recursive: true });
    for (const name of ["viagem/foto.png", "viagem/praia/mar.png", "trabalho/foto.png", "viagem/som.mp3"]) await writeFile(join(dir, "assets", name), "fonte");
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); await page.goto(studio.url); await page.click("#libraryButton");
      await page.waitForFunction(() => document.querySelectorAll('#libraryFolder option').length >= 4);
      await page.select("#libraryFolder", "assets/viagem");
      const options = () => page.$$eval("#librarySelect option", els => els.map(el => el.textContent));
      assert.deepEqual((await options()).sort(), ["assets/viagem/foto.png", "assets/viagem/praia/mar.png", "assets/viagem/som.mp3"].sort());
      await page.select("#libraryType", "img"); await page.type("#librarySearch", "mar");
      assert.deepEqual(await options(), ["assets/viagem/praia/mar.png"]);
      const refreshed = page.waitForResponse(r => r.url().endsWith("/api/library") && r.status() === 200);
      await page.click("#libraryRefresh"); await refreshed;
      await page.waitForFunction(() => (document.querySelector('#libraryFolder') as HTMLSelectElement).value === 'assets/viagem' && document.querySelectorAll('#librarySelect option').length === 1);
      assert.deepEqual(await options(), ["assets/viagem/praia/mar.png"]);
      await page.focus("#libraryClearFilters"); await page.keyboard.press("Enter");
      assert.deepEqual(await page.$eval("#librarySearch", el => (el as HTMLInputElement).value), "");
      assert.equal(await page.$eval("#libraryFolder", el => (el as HTMLSelectElement).value), "");
      assert.equal(await page.$eval("#libraryType", el => (el as HTMLSelectElement).value), "");
      assert.equal((await options()).length, 4);
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});
