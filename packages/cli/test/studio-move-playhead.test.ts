import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("alinhar ao playhead move vínculo e preserva histórico", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-align-playhead-");
  const entry = join(dir, "index.html");
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="25" data-duration="10"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="2" data-duration="2" data-offset="1" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="2" data-duration="2" data-offset="1"></audio><div data-clip-id="other" data-start="v + 1" data-duration="1"></div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(5000); await page.goto(studio.url);
    await page.locator('.clip-bar[data-clip-id="v"]').click();
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/move-batch'));
    await page.locator('#moveToPlayhead').click();
    assert.equal((await response).status(), 200);
    await page.waitForFunction(() => document.querySelector('#toolDiagnostics')?.textContent?.includes('playhead'));
    const changed = await readFile(entry, 'utf8');
    const info = async () => await (await fetch(studio.url + 'api/composition')).json() as { clips: { id: string; start: number; offset: number; linkGroup: string | null }[] };
    let clips = (await info()).clips;
    assert.deepEqual(clips.map(c => c.start), [0, 0, 5]);
    assert.deepEqual(clips.slice(0, 2).map(c => [c.offset, c.linkGroup]), [[1, 'g'], [1, 'g']]);
    const post = (path: string) => fetch(studio.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await post('api/undo')).status, 200); assert.equal(await readFile(entry, 'utf8'), source);
    assert.equal((await post('api/redo')).status, 200); assert.equal(await readFile(entry, 'utf8'), changed);
    await page.reload(); await page.waitForSelector('.clip-bar[data-clip-id="v"]');
    clips = (await info()).clips; assert.deepEqual(clips.map(c => c.start), [0, 0, 5]);
  } finally { await browser.close(); await studio.close(); }
});
