import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("marcador temporário navega e é removido após atualização do preview", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-marker-", async (dir) => {
    const entry = join(dir, "index.html");
    const html = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="5">Teste</div></main>';
    await writeFile(entry, html);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await page.waitForSelector(".clip-bar");
      await page.click("#frameNext");
      await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument?.querySelector<HTMLInputElement>('[data-ff-scrub]')?.value === '1');
      await page.waitForFunction(() => document.querySelector("#timecode")?.textContent === "00:00:00:01");
      await page.click("#addMarker");
      await page.waitForSelector(".timeline-marker");
      await frame.evaluate(() => location.reload());
      await frame.waitForSelector("[data-ff-scrub]");
      assert.equal(await page.$$(".timeline-marker").then((items) => items.length), 1);
      await page.click("#frameNext");
      await page.click(".timeline-marker");
      await frame.waitForFunction(() => (document.querySelector('[data-ff-scrub]') as HTMLInputElement)?.value === '1');
      assert.equal(await page.$$(".timeline-marker").then((items) => items.length), 1);
      await page.focus(".timeline-marker");
      await page.keyboard.press("Delete");
      await page.waitForFunction(() => !(document.querySelector('.timeline-marker')));
      assert.equal(await (await import('node:fs/promises')).readFile(entry, 'utf8'), html);
    } finally { await browser.close(); await studio.close(); }
  });
});
