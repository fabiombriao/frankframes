import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("desloca seleção vinculada um quadro, desfaz, refaz e reabre", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-nudge-frame-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="25" data-duration="10"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="2" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="2"></audio><div data-clip-id="other" data-start="0" data-duration="1"></div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.locator('.clip-bar[data-clip-id="v"]').click();
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/move-batch'));
    await page.locator('#moveFrameRight').click();
    assert.equal((await response).status(), 200);
    await page.waitForFunction(() => document.querySelector('#toolDiagnostics')?.textContent?.includes('Deslocamento concluído'));
    const moved = await readFile(entry, "utf8");
    assert.match(moved, /data-start="1.04"/g);
    assert.equal((moved.match(/data-start="1.04"/g) || []).length, 2);
    assert.match(moved, /data-start="0"/);
    const post = (path: string) => fetch(studio.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await post('api/undo')).status, 200);
    assert.equal(await readFile(entry, 'utf8'), source);
    assert.equal((await post('api/redo')).status, 200);
    assert.equal(await readFile(entry, 'utf8'), moved);
    await page.reload();
    await page.waitForSelector('.clip-bar[data-clip-id="v"]');
    const composition = await (await fetch(studio.url + 'api/composition')).json() as { clips: { id: string; start: number }[] };
    assert.deepEqual(composition.clips.map(c => c.start), [1.04, 1.04, 0]);
    await page.locator('.clip-bar[data-clip-id="other"]').click();
    const rejected = page.waitForResponse(r => r.url().endsWith('/api/clips/move-batch'));
    await page.locator('#moveFrameLeft').click();
    assert.equal((await rejected).status(), 400);
    assert.equal(await readFile(entry, 'utf8'), moved);
  } finally { await browser.close(); await studio.close(); }
});

test("deslocamento de quadros mantém vínculos em FPS fracionário", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-nudge-fractional-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30000/1001" data-duration="10"><div data-clip-id="a" data-ff-link-group="g" data-start="1" data-duration="2">A</div><div data-clip-id="b" data-ff-link-group="g" data-start="1" data-duration="2">B</div></main>');
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
    await page.locator('.clip-bar[data-clip-id="a"]').click();
    for (let i = 0; i < 3; i++) {
      const response = page.waitForResponse(r => r.url().endsWith('/api/clips/move-batch'));
      await page.locator('#moveFrameRight').click();
      assert.equal((await response).status(), 200);
      await page.waitForFunction(() => !(document.querySelector('#moveFrameRight') as HTMLButtonElement).disabled);
    }
    const composition = await (await fetch(studio.url + 'api/composition')).json() as { clips: { start: number }[] };
    for (const clip of composition.clips) assert.ok(Math.abs(clip.start - (1 + 3 * 1001 / 30000)) < 1e-10);
  } finally { await browser.close(); await studio.close(); }
});
