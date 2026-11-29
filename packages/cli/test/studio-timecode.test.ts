import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

for (const [fps, last] of [["24", 47], ["30000/1001", 59]] as const) {
  test(`player: edição e navegação em ${fps} fps`, { timeout: 45000 }, async (t) => {
    const chrome = await resolveChrome().catch(() => null);
    if (!chrome) return t.skip("Chrome indisponível");
    await withTempDir("ff-timecode-", async (dir) => {
      const entry = join(dir, "index.html");
      await writeFile(entry, `<main data-composition-id="test" data-width="640" data-height="360" data-fps="${fps}" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div></main>`);
      const studio = await startStudio({ entry });
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        await page.goto(studio.url);
        const frame = await (await page.waitForSelector("#player"))!.contentFrame();
        assert.ok(frame);
        await frame.waitForSelector("[data-ff-scrub]");
        await frame.$eval("[data-ff-scrub]", el => {
          (window as unknown as { seeks: number }).seeks = 0;
          el.addEventListener("input", () => (window as unknown as { seeks: number }).seeks++);
        });
        const seeks = () => frame.evaluate(() => (window as unknown as { seeks: number }).seeks);
        const value = () => frame.$eval("[data-ff-scrub]", el => (el as HTMLInputElement).value);
        const edit = async (text: string) => { await page.focus("#timecode"); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control"); await page.keyboard.type(text); };
        await page.keyboard.press("End");
        assert.equal(await value(), String(last));
        await page.keyboard.press("End");
        assert.equal(await value(), String(last));
        await page.keyboard.press("Home");
        assert.equal(await value(), "0");
        await page.keyboard.press("Home");
        assert.equal(await value(), "0");
        await page.keyboard.down("Control");
        await page.keyboard.press("End");
        await page.keyboard.up("Control");
        assert.equal(await value(), "0");
        await page.focus("#frameNext");
        await page.keyboard.press("End");
        assert.equal(await value(), "0");
        await page.click("#framePrev");
        assert.equal(await value(), "0");
        await page.click("#frameNext");
        assert.equal(await value(), "1");
        await edit("00:00:01:00");
        await new Promise(resolve => setTimeout(resolve, 250));
        assert.equal(await page.$eval("#timecode", el => (el as HTMLInputElement).value), "00:00:01:00");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("End");
        await page.keyboard.press("Home");
        assert.equal(await value(), "1");
        const beforeEnter = await seeks();
        await page.keyboard.press("Enter");
        assert.equal(await seeks(), beforeEnter + 1);
        await frame.waitForFunction((expected) => (document.querySelector('[data-ff-scrub]') as HTMLInputElement).value === String(expected), {}, fps === "24" ? 24 : 30);
        await edit("00:99:00:00");
        await page.keyboard.press("Enter");
        assert.equal(await page.$eval("#timecode", el => el.getAttribute("aria-invalid")), "true");
        const beforeEscape = await seeks();
        await page.keyboard.press("Escape");
        assert.equal(await seeks(), beforeEscape);
        assert.equal(await value(), fps === "24" ? "24" : "30");
        await edit("99:00:00:00");
        await page.keyboard.press("Enter");
        await frame.waitForFunction((expected) => (document.querySelector('[data-ff-scrub]') as HTMLInputElement).value === String(expected), {}, last);
        await page.click("#frameNext");
        assert.equal(await value(), String(last));
        await page.keyboard.press("ArrowLeft");
        assert.equal(await value(), String(last - 1));
      } finally { await browser.close(); await studio.close(); }
    });
  });
}
