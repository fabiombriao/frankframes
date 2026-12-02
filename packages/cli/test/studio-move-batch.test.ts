import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-120: arrasto de seleção preserva faixas e restaura após erro", async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-group-drag-");
  const entry = join(dir, "index.html");
  const html = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="v" data-start="1" data-duration="2" data-track="1" src="v.mp4"></video><audio data-clip-id="a" data-start="3" data-duration="2" data-track="2" src="a.mp3"></audio></main>';
  await writeFile(entry, html);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="v"]');
    const a = '.clip-bar[data-clip-id="a"]';
    const v = '.clip-bar[data-clip-id="v"]';
    await page.click(v);
    await page.keyboard.down("Control"); await page.click(a); await page.keyboard.up("Control");
    const box = await (await page.$(v))!.boundingBox(); assert.ok(box);
    const moved = page.waitForResponse(r => r.url().endsWith('/api/clips/move-batch') && r.status() === 200);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2 + 80); await page.mouse.up();
    await page.waitForFunction(() => document.querySelectorAll('.clip-bar.is-selected').length === 2);
    await moved;
    const changed = await readFile(entry, "utf8");
    assert.notEqual(changed, html); assert.match(changed, /data-track="1"/); assert.match(changed, /data-track="2"/);
    await fetch(`${studio.url}api/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(await readFile(entry, "utf8"), html);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(v);
    await page.click(v);
    await page.keyboard.down("Control"); await page.click(a); await page.keyboard.up("Control");
    const beforeLeft = await page.$eval(v, el => (el as HTMLElement).style.left);
    await page.setRequestInterception(true);
    page.on("request", request => {
      if (request.url().endsWith("/api/clips/move-batch")) void request.respond({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "E_SOURCE_STALE", message: "conflito" }) });
      else void request.continue();
    });
    const second = await (await page.$(v))!.boundingBox(); assert.ok(second);
    const response = page.waitForResponse(r => r.url().endsWith("/api/clips/move-batch"));
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);
    await page.mouse.down(); await page.mouse.move(second.x + second.width / 2 + 70, second.y + second.height / 2); await page.mouse.up();
    await response;
    await page.waitForFunction((selector, left) => (document.querySelector(selector) as HTMLElement)?.style.left === left, {}, v, beforeLeft);
    assert.equal(await readFile(entry, "utf8"), html);
  } finally { await browser.close(); await studio.close(); }
});
