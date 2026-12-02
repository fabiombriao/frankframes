import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("seleção acessível de clips por teclado não inicia reprodução nem altera projeto", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-selection-a11y-");
  const entry = join(dir, "index.html");
  const html = `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><div data-clip-id="a" data-start="0" data-duration="1">A</div><div data-clip-id="b" data-start="1" data-duration="1">B</div></div></body></html>`;
  await writeFile(entry, html);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, defaultViewport: { width: 1600, height: 900 }, args: ["--no-sandbox", "--disable-gpu"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
    const a = '.clip-bar[data-clip-id="a"]', b = '.clip-bar[data-clip-id="b"]';
    await page.waitForSelector(a);
    const frame = await (await page.$("#player"))!.contentFrame(); assert.ok(frame);
    await frame.waitForSelector("[data-ff-play]");
    const pressed = (selector: string) => page.$eval(selector, e => e.getAttribute("aria-pressed"));
    assert.equal(await pressed(a), "false");
    await page.focus(a); await page.keyboard.press("Space");
    assert.equal(await pressed(a), "true"); assert.equal(await pressed(b), "false");
    assert.equal(await frame.$eval("[data-ff-play]", e => e.textContent), "play");
    await page.focus(b); await page.keyboard.press("Enter");
    assert.equal(await pressed(a), "false"); assert.equal(await pressed(b), "true");
    await page.keyboard.press("Escape"); assert.equal(await pressed(b), "false");
    assert.equal(await readFile(entry, "utf8"), html);
  } finally { await browser.close(); await studio.close(); }
});

