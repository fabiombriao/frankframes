import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { resolveChrome } from '@frankframes/engine';
import { faceComposition, trackFaces } from '../../producer/src/face-tracks.ts';
import { startStudio } from '../src/studio-server.ts';
import { withTempDir } from '../../../scripts/test-support/temp.ts';

test('navegação de foco permite revisar, corrigir, desfazer e reabrir', {timeout:45000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip('Chrome indisponível');
  const face = (x: number) => ({x,y:.2,width:.15,height:.2,score:.9});
  const tracks = trackFaces([0,1,2].map(time => ({time, faces:[face(.1+time*.02),face(.7)]})), 16/9);
  await withTempDir('ff-focus-nav-', async dir => {
    const entry = join(dir, 'index.html'); const original = faceComposition('synthetic.mp4', 0, 3, tracks);
    await writeFile(entry, original); let studio = await startStudio({entry});
    const browser = await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox','--disable-gpu'],defaultViewport:{width:1600,height:900}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="rosto-superior"]');
      await page.focus('.clip-bar[data-clip-id="rosto-superior"]'); await page.keyboard.press('Enter');
      await page.click('.kf-next'); await page.waitForSelector('.kf-item.is-selected[data-time="0"]');
      await page.click('.kf-next'); await page.waitForSelector('.kf-item.is-selected[data-time="1"]');
      await page.click('.kf-previous'); await page.waitForSelector('.kf-item.is-selected[data-time="0"]');
      assert.equal(await readFile(entry,'utf8'), original);
      const input = await page.evaluateHandle(() => Array.from(document.querySelectorAll('.kf-detail label')).find(el => el.textContent?.includes('Foco X'))?.querySelector('input'));
      const field = input.asElement() as import('puppeteer-core').ElementHandle<HTMLInputElement>; assert.ok(field);
      await field.click({count:3}); await field.type('0.4'); const edit = page.waitForResponse(r => r.url().endsWith('/keyframes')); await field.press('Enter'); assert.equal((await edit).status(),200);
      const corrected = await readFile(entry,'utf8'); assert.notEqual(corrected,original);
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(),200); assert.equal(await readFile(entry,'utf8'),original);
      const redo = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await redo).status(),200); assert.equal(await readFile(entry,'utf8'),corrected);
      await studio.close(); studio = await startStudio({entry}); assert.equal(await readFile(entry,'utf8'),corrected);
    } finally { await browser.close(); await studio.close(); }
  });
});
