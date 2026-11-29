import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile, symlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("transcrição seleciona uma fonte e recusa caminhos externos e falhas do provedor", async (t) => {
  const dir = await tempDir(t, "ff-transcribe-");
  const entry = join(dir, "index.html");
  const html = `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio><audio data-clip-id="b" data-start="1" data-duration="1" src="b.wav"></audio><audio data-clip-id="escape" data-start="2" data-duration="1" src="../outside.wav"></audio><audio data-clip-id="link" data-start="2" data-duration="1" src="link.wav"></audio></div></body></html>`;
  await writeFile(entry, html); await writeFile(join(dir, "a.wav"), "a"); await writeFile(join(dir, "b.wav"), "b");
  const outside = join(dirname(dir), `outside-${Date.now()}.wav`); await writeFile(outside, "x");
  let link = true; try { await symlink(outside, join(dir, "link.wav"), "file"); } catch { link = false; }
  let calls = 0; let fail = false;
  const server = await startStudio({ entry, transcribeProvider: async (config) => ({ name: "fake", transcribe: async (file, opts) => { calls++; assert.equal(file, join(dir, "b.wav")); assert.equal(config?.provider, "groq"); assert.equal(opts?.language, "pt"); if (fail) throw new Error("secret-token"); return { text: "oi", segments: [], words: [{ word: "oi", start: 0, end: 1 }], provider: "fake" }; } }) });
  const request = (clipId: string) => fetch(server.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId, provider: "groq", language: "pt" }) });
  try {
    const ok = await request("b"); assert.equal(ok.status, 200); const result = await ok.json() as { clipId: string; words: unknown[] }; assert.equal(result.clipId, "b"); assert.equal(result.words.length, 1);
    assert.equal((await request("escape")).status, 400); if (link) assert.equal((await request("link")).status, 400); assert.equal(calls, 1);
    fail = true; const bad = await request("b"); assert.equal(bad.status, 502); assert.doesNotMatch(await bad.text(), /secret-token/); assert.equal(await readFile(entry, "utf8"), html);
  } finally { await server.close(); await import("node:fs/promises").then(({ rm }) => rm(outside, { force: true })); }
});


test("EDT-130: escolha explícita, áudio e vídeo e interface durante troca", { timeout: 30000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-transcribe-ui-");
  const entry = join(dir, "index.html");
  const html = `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio><video data-clip-id="v" data-start="1" data-duration="1" src="v.mp4"></video><video data-clip-id="silent" data-has-audio="false" data-start="2" data-duration="1" src="v.mp4"></video></div></body></html>`;
  await writeFile(entry, html); await writeFile(join(dir, "a.wav"), "a"); await writeFile(join(dir, "v.mp4"), "v");
  let release!: () => void; const pending = new Promise<void>(resolve => { release = resolve; });
  let calls = 0; let failUi = false;
  const studio = await startStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async (file) => { calls++; if (failUi) throw new Error("secret-token"); if (file.endsWith("a.wav")) await pending; return { provider: "fake", text: file.endsWith("a.wav") ? "Áudio antigo" : "Vídeo pronto", segments: [] }; } }) });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, defaultViewport: { width: 1600, height: 900 }, args: ["--no-sandbox", "--disable-gpu"] });
  try {
    const post = (body: object) => fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post({ clipId: "a" })).status, 400);
    assert.equal((await post({ clipId: "silent", provider: "local" })).status, 400);
    assert.equal(calls, 0);
    const page = await browser.newPage(); await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.$eval('.clip-bar[data-clip-id="a"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await page.click('#transcribeButton');
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /Escolha/);
    await page.select('#transcribeProvider', 'local'); await page.click('#transcribeButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Transcrevendo'));
    await page.$eval('.clip-bar[data-clip-id="v"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await page.click('#transcribeButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Vídeo pronto'));
    release(); await new Promise(resolve => setTimeout(resolve, 200));
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /Vídeo pronto/);
    assert.equal(await readFile(entry, 'utf8'), html);
    assert.match(await page.$eval('#transcribeProvider', e => e.textContent!), /Groq \(remoto\)/);
    failUi = true; await page.click('#transcribeButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Falha na transcrição'));
    assert.doesNotMatch(await page.$eval('#transcribeResult', e => e.textContent!), /secret-token/);
    await page.$eval('.clip-bar[data-clip-id="silent"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    assert.equal(await page.$eval('#transcribeSection', e => (e as HTMLElement).hidden), true);
  } finally { release(); await browser.close(); await studio.close(); }
});
