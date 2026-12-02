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
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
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
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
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
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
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

test("EDT-120 aparo esquerdo vinculado pela timeline mantém offsets e histórico", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-linked-trim-ui-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="12"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4" data-offset="2" data-playback-rate="2" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4" data-offset="1" data-playback-rate="2"></audio></main>');
  const studio = await startStudio({entry});
  const browser = await puppeteer.launch({executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: {width: 1600, height: 900}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const bar = '.clip-bar[data-clip-id="v"]';
    const values = async () => {
      const data = await (await fetch(studio.url + "api/composition")).json() as {clips: {id: string; start: number; end: number; offset: number}[]};
      return data.clips.map(c => [c.id, c.start, c.end, c.offset]);
    };
    const original = [["v", 1, 5, 2], ["a", 1, 5, 1]];
    const trimmed = [["v", 2, 5, 4], ["a", 2, 5, 3]];
    // O Studio mantém EventSource/preview abertos: networkidle2 nunca chega.
    await page.goto(studio.url, {waitUntil: "domcontentloaded"});
    await page.waitForSelector(bar + ' .resize-handle-start');
    const box = await (await page.$(bar))!.boundingBox();
    const handle = await (await page.$(bar + ' .resize-handle-start'))!.boundingBox();
    assert.ok(box && handle);
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/v/trim'));
    await page.keyboard.down("Alt");
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + box.width / 4, handle.y + handle.height / 2, {steps: 5});
    await page.mouse.up(); await page.keyboard.up("Alt");
    assert.equal((await response).status(), 200);
    assert.deepEqual(await values(), trimmed);
    await page.waitForFunction(() => !(document.querySelector<HTMLButtonElement>('#undoButton')?.disabled));
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo'));
    await page.click('#undoButton'); assert.equal((await undo).status(), 200);
    assert.deepEqual(await values(), original);
    await page.waitForFunction(() => !(document.querySelector<HTMLButtonElement>('#redoButton')?.disabled));
    const redo = page.waitForResponse(r => r.url().endsWith('/api/redo'));
    await page.click('#redoButton'); assert.equal((await redo).status(), 200);
    assert.deepEqual(await values(), trimmed);
    await page.reload(); await page.waitForSelector(bar + ' .resize-handle-start');
    assert.deepEqual(await values(), trimmed);
    const geometry = await page.$$eval('.clip-bar[data-clip-id]', bars => bars.map(b => [b.getBoundingClientRect().left, b.getBoundingClientRect().width]));
    assert.equal(geometry.length, 2);
    assert.deepEqual(geometry[0], geometry[1]);
  } finally { await browser.close(); await studio.close(); }
});


test("interface divide automação, desfaz, refaz e reabre", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-split-keyframes-ui-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><audio data-clip-id="a" src="a.wav" data-start="1" data-duration="4" data-keyframes='[{"time":0,"volume":0},{"time":4,"volume":1}]'></audio></main>`;
  await writeFile(entry, source);
  await copyFile("packages/cli/src/studio/sounds/clique-suave.wav", join(dir, "a.wav"));
  let studio = await startStudio({entry});
  const browser = await puppeteer.launch({executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: {width: 1600, height: 900}});
  const read = async () => (await import("node:fs/promises")).readFile(entry, "utf8");
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.waitForFunction(() => !!document.querySelector<HTMLIFrameElement>("#player")?.contentDocument?.querySelector("[data-ff-scrub]"), {timeout: 20000});
    await page.locator('.clip-bar[data-clip-id="a"]').click();
    await page.focus("#timecode"); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control"); await page.keyboard.type("00:00:03:00"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#splitButton')!.disabled);
    const cut = page.waitForResponse(r => r.url().endsWith('/api/clips/a/split'));
    await page.click('#splitButton'); assert.equal((await cut).status(), 200);
    const saved = await read(); assert.notEqual(saved, source); assert.match(saved, /data-volume-elapsed="2"/);
    await page.waitForSelector('#undoButton:not([disabled])');
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); assert.equal(await read(), source);
    await page.waitForSelector('#redoButton:not([disabled])');
    const redo = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await redo).status(), 200); assert.equal(await read(), saved);
    await studio.close(); studio = await startStudio({entry});
    await page.goto(studio.url); await page.waitForFunction(() => document.querySelectorAll('.clip-bar').length === 2);
    assert.equal(await read(), saved);
  } finally { await browser.close(); await studio.close(); }
});
