import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("Studio cria transição em clip curto e desfaz e refaz", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-transition-ui-");
  const entry = join(dir, "index.html");
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="0.2">A</div><div data-clip-id="b" data-start="0.2" data-duration="1">B</div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage();
    await page.goto(studio.url);
    await page.locator('.clip-bar[data-clip-id="b"]').click();
    await page.locator('#transitionSection [data-motion-picker="transition"]').click();
    await page.hover('#transitionSection [data-preset="dissolver"]');
    assert.equal(await page.$eval('#transitionSection .motion-popover-img', el => el.getAttribute('alt')), 'Prévia de Dissolver');
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/b/transition') && r.request().method() === 'POST');
    await page.click('#transitionSection [data-preset="dissolver"]');
    assert.equal((await response).status(), 200);
    const changed = await readFile(entry, "utf8");
    assert.match(changed, /data-start="a - 0\.1"/);
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo'));
    await page.click('#undoButton');
    assert.equal((await undo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), source);
    await page.waitForFunction(() => !(document.querySelector('#redoButton') as HTMLButtonElement).disabled);
    const redo = page.waitForResponse(r => r.url().endsWith('/api/redo'));
    await page.click('#redoButton');
    assert.equal((await redo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), changed);
  } finally { await browser.close(); await studio.close(); }
});
