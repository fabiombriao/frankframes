import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("arrastar entrada da transição preserva vizinho e reabre", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-transition-ui-");
  const entry = join(dir, "index.html");
  const neighbor = '<div data-clip-id="a" data-start="0" data-duration="4"></div>';
  const source = `<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="8">${neighbor}<div data-clip-id="k" data-start="6" data-duration="1" data-keyframes='[{"time":0,"opacity":0},{"time":1,"opacity":1}]'></div><div data-clip-id="b" data-start="a - 1" data-duration="2" data-transition="empurrar"></div></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    const selector = '.clip-bar[data-clip-id="b"] .resize-handle-start';
    await page.waitForSelector(selector);
    await page.waitForSelector('.clip-bar[data-clip-id="k"] .resize-handle-start');
    const box = await (await page.$(selector))!.boundingBox();
    assert.ok(box);
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/b/trim'));
    await page.mouse.move(box.x + 3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 23, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.equal((await response).status(), 200);
    const edited = await readFile(entry, "utf8");
    assert.ok(edited.includes(neighbor));
    assert.match(edited, /data-transition-elapsed="[0-9.]+"/);
    await page.reload();
    await page.waitForSelector(selector);
    assert.equal(await readFile(entry, "utf8"), edited);
  } finally { await browser.close(); await studio.close(); }
});


test("alça final preserva a janela de volume", {timeout:60000}, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-end-ui-");
  const entry = join(dir, "index.html");
  const points = Array.from({length:40}, (_, i) => ({time:i / 10, volume:0.5 + 0.3 * Math.sin(i / 5)}));
  await writeFile(entry, `<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="8"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-volume-keyframes='${JSON.stringify(points)}'></audio></main>`);
  const studio = await startStudio({entry});
  const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox", "--disable-gpu"], defaultViewport:{width:1600,height:900}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
    const selector = '.clip-bar[data-clip-id="a"] .resize-handle';
    await page.waitForSelector(selector);
    const box = await (await page.$(selector))!.boundingBox(); assert.ok(box);
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/a') && r.request().method() === 'POST');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x - 30, box.y + box.height / 2, {steps:4}); await page.mouse.up();
    assert.equal((await response).status(), 200);
    const saved = await readFile(entry, "utf8");
    assert.match(saved, /data-volume-window-duration="4"/);
    await page.reload(); await page.waitForSelector(selector);
    assert.equal(await readFile(entry, "utf8"), saved);
  } finally { await browser.close(); await studio.close(); }
});


test("alça final recusa extensão visual sem alterar os pontos", {timeout:60000}, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-visual-end-ui-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="8"><div data-clip-id="a" data-start="0" data-duration="4" data-keyframes='[{"time":0,"opacity":0},{"time":3,"opacity":1}]'></div></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox", "--disable-gpu"], defaultViewport:{width:1600,height:900}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
    const selector = '.clip-bar[data-clip-id="a"] .resize-handle';
    await page.waitForSelector(selector);
    const box = await (await page.$(selector))!.boundingBox(); assert.ok(box);
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/a') && r.request().method() === 'POST');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x + 30, box.y + box.height / 2, {steps:4}); await page.mouse.up();
    assert.equal((await response).status(), 400);
    await page.waitForFunction(() => document.body.textContent?.includes("além da duração original"));
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo, false);
  } finally { await browser.close(); await studio.close(); }
});
