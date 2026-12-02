import { test } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { resolveChrome } from '@frankframes/engine';
import { inspectFrame } from '../src/layered-capture.ts';

test('inspeção de translação respeita limiar e composição CSS', async t => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch { return t.skip('Chrome não encontrado'); }
  const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:['--no-sandbox','--disable-gpu'], defaultViewport:{width:256,height:256}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    for (const [css, expected] of [
      ['transform:translate(0.0009px,-0.0009px)', undefined],
      ['transform:translate(0.001px,-0.001px)', [0.001,-0.001]],
      ['transform:translate(-0.0011px,0.0011px)', [-0.0011,0.0011]],
      ['transform:translate(0.002px,-0.002px);translate:-0.001px 0.001px;rotate:0deg;scale:1', [0.001,-0.001]],
      ['translate:0.0001% -0.0001%', undefined],
    ] as const) {
      await page.setContent(`<style>html,body{margin:0}img{position:absolute;inset:0;width:256px;height:256px;object-fit:fill;${css}}</style><main data-composition-id="main" data-root="true"><img data-ff-media="a"></main>`);
      const result = await page.evaluate(`globalThis.__ff={settle:async()=>{}}; (${inspectFrame.toString()})(false,true)`) as Awaited<ReturnType<typeof inspectFrame>>;
      assert.ok(!('error' in result), `${css}: ${JSON.stringify(result)}`);
      assert.ok(result.video, css);
      assert.deepEqual(result.video.translation, expected, css);
    }
    await page.setContent('<main data-composition-id="main" data-root="true"><img data-ff-media="a" style="position:absolute;width:256px;height:256px;object-fit:fill;scale:1.1"></main>');
    const invalid = await page.evaluate(`(${inspectFrame.toString()})(false,true)`) as Awaited<ReturnType<typeof inspectFrame>>;
    assert.ok('error' in invalid);
    assert.match(invalid.error, /transformação incompatível/);
  } finally { await browser.close(); }
});
