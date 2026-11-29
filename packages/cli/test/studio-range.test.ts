import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-123: intervalo em quadros, teclado, digitação e reabertura", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-range-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="24" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div></main>';
    await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame); await frame.waitForSelector("[data-ff-scrub]");
      const status = () => page.$eval("#rangeStatus", el => el.textContent);
      await page.keyboard.press("KeyI");
      await page.focus("#timecode"); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control");
      await page.keyboard.type("99:00:00:00"); await page.keyboard.press("Enter");
      await frame.waitForFunction(() => (document.querySelector('[data-ff-scrub]') as HTMLInputElement).value === '47');
      await page.click("#rangeOut");
      assert.match((await status())!, /Entrada: 0 · Saída: 47/);
      assert.ok(await page.$(".range-band"));
      await page.focus("#timecode"); await page.keyboard.type("io");
      assert.match((await status())!, /Entrada: 0 · Saída: 47/);
      await page.click("#framePrev"); await page.keyboard.press("KeyI");
      assert.match((await status())!, /Entrada: 46 · Saída: 47/);
      await page.keyboard.down("Control"); await page.keyboard.press("KeyZ"); await page.keyboard.up("Control");
      assert.match((await status())!, /Entrada: 46 · Saída: 47/);
      assert.equal(await readFile(entry, "utf8"), original);
      await page.reload(); await page.waitForFunction(() => document.querySelector('#rangeStatus')?.textContent?.includes('Entrada: —'));
      assert.match((await status())!, /Saída: —/);
    } finally { await browser.close(); await studio.close(); }
  });
});
