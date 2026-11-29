import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-120 seleção e indicação de vínculos na reabertura", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-links-ui-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="2"></div><div data-clip-id="b" data-start="4" data-duration="2"></div></main>');
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage();
    await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.click('.clip-bar[data-clip-id="a"]');
    await page.keyboard.down("Control"); await page.click('.clip-bar[data-clip-id="b"]'); await page.keyboard.up("Control");
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/link'));
    await page.click('#linkButton');
    assert.equal((await response).status(), 200);
    await page.waitForFunction(() => document.querySelectorAll('.clip-bar[title^="Vínculo:"]').length === 2);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.clip-bar[title^="Vínculo:"]').length === 2);
  } finally { await browser.close(); await studio.close(); }
});

test("EDT-120 corta e arrasta vínculo pelo Studio", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-linked-ui-edit-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="12"><audio data-clip-id="v" data-ff-link-group="g" data-start="1" data-duration="4" data-track="1" src="a.wav"></audio><audio data-clip-id="a" data-ff-link-group="g" data-start="1" data-duration="4" data-track="2" src="a.wav"></audio></main>');
  await copyFile("packages/cli/src/studio/sounds/clique-suave.wav", join(dir, "a.wav"));
  const studio = await startStudio({entry});
  const browser = await puppeteer.launch({executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: {width: 1600, height: 900}});
  try {
    const page = await browser.newPage(); await page.goto(studio.url);
    const v = '.clip-bar[data-clip-id="v"]'; await page.waitForSelector(v);
    const box = await (await page.$(v))!.boundingBox(); assert.ok(box);
    const moved = page.waitForResponse(r => r.url().endsWith('/api/clips/move-batch'));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 45, box.y + box.height / 2); await page.mouse.up();
    assert.equal((await moved).status(), 200);
    await page.reload({waitUntil: "networkidle2"}); await page.waitForSelector(v);
    await page.waitForFunction(() => !!document.querySelector<HTMLIFrameElement>("#player")?.contentDocument?.querySelector("[data-ff-scrub]"), {timeout: 20000});
    // A resposta de camadas pode reconstruir a timeline durante a seleção.
    await page.locator(v).click();
    await page.waitForSelector(v + ".is-selected");
    const composition = await (await fetch(studio.url + "api/composition")).json() as {clips: {id: string; start: number}[]};
    const frame = Math.round((composition.clips.find(c => c.id === "v")!.start + 2) * 30);
    const code = `00:00:${String(Math.floor(frame / 30)).padStart(2, "0")}:${String(frame % 30).padStart(2, "0")}`;
    await page.focus("#timecode"); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control"); await page.keyboard.type(code); await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#splitButton')!.disabled);
    const cut = page.waitForResponse(r => r.url().endsWith('/api/clips/v/split'));
    await page.click('#splitButton'); assert.equal((await cut).status(), 200);
    await page.waitForFunction(() => document.querySelectorAll('.clip-bar[title^="Vínculo:"]').length === 4);
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('.clip-bar[title^="Vínculo:"]').length === 4);
  } finally { await browser.close(); await studio.close(); }
});

test("corte individual no Studio recusa mudança externa e mantém playhead", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-split-stale-ui-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="4">original</div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  const browser = await puppeteer.launch({executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: {width: 1600, height: 900}});
  try {
    const page = await browser.newPage(); await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.waitForFunction(() => !!document.querySelector<HTMLIFrameElement>("#player")?.contentDocument?.querySelector("[data-ff-scrub]"), {timeout: 20000});
    await page.locator('.clip-bar[data-clip-id="a"]').click();
    await page.focus("#timecode"); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control"); await page.keyboard.type("00:00:03:00"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#splitButton')!.disabled);
    const before = await page.$eval('#timecode', el => (el as HTMLInputElement).value);
    const external = source.replace("original", "externo"); await writeFile(entry, external);
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/a/split'));
    await page.click('#splitButton');
    const result = await response; assert.equal(result.status(), 409);
    assert.equal((await result.json() as {code: string}).code, 'E_SOURCE_STALE');
    assert.equal(await (await import('node:fs/promises')).readFile(entry, 'utf8'), external);
    assert.equal(await page.$eval('#timecode', el => (el as HTMLInputElement).value), before);
    await page.waitForFunction(() => document.querySelector('#toolDiagnostics')?.textContent?.includes('a composição mudou'));
  } finally { await browser.close(); await studio.close(); }
});
