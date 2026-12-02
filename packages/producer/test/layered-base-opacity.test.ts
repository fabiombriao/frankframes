// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { resolveChrome } from '@frankframes/engine';
import { inspectFrame } from '../src/layered-capture.ts';
import { videoBaseOpacityShader } from '../src/video-base-opacity.ts';

test('fundo sólido e opacidade são preservados entre quadros da inspeção', {timeout:30_000},async t=>{
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip('Chrome indisponível');
  const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox'],defaultViewport:{width:256,height:144}});
  try {
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);
    const setup=async(extra='',background='#b02020')=>{
      await page.setContent(`<style>html,body{margin:0}main{position:relative;width:256px;height:144px;background:${background}}img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.25}</style><main data-composition-id="c">${extra}<img data-ff-media="v"></main>`);
      await page.evaluate(()=>{delete (window as any).__ffBaseColor;delete (window as any).__ffBaseBackground;(window as any).__ff={settle:async()=>{}};});
    };
    await setup();
    const first=await page.evaluate(inspectFrame,false,true);
    assert.ok(!('error' in first),JSON.stringify(first));
    assert.deepEqual([first.baseOpacity,first.baseColor],[.25,[176,32,32]]);
    await page.$eval('[data-ff-media]',el=>(el as HTMLElement).style.opacity='.75');
    const second=await page.evaluate(inspectFrame,false,true);
    assert.ok(!('error' in second),JSON.stringify(second));
    assert.deepEqual([second.baseOpacity,second.baseColor],[.75,[176,32,32]]);
    await setup();
    await page.$eval('[data-ff-media]',el=>(el as HTMLElement).style.transform='translateX(32px)');
    const moved=await page.evaluate(inspectFrame,false,true);
    assert.ok(!('error' in moved),JSON.stringify(moved));
    assert.deepEqual(moved.video.translation,[32,0]);
    await setup('','linear-gradient(red, blue)');
    const gradient=await page.evaluate(inspectFrame,false,true);assert.ok(!('error' in gradient),JSON.stringify(gradient));
    assert.match(gradient.baseBackground ?? '',/background-image:linear-gradient/);
    await setup('','rgba(0,0,0,.5)');
    await page.addStyleTag({content:'body{background:linear-gradient(red,blue)}'});
    const tint=await page.evaluate(inspectFrame,false,true);assert.ok(!('error' in tint),JSON.stringify(tint));
    assert.equal((JSON.parse(tint.baseBackground!) as string[]).length,2);
    await setup('','#123456');
    await page.addStyleTag({content:'body{background:linear-gradient(red,blue)}'});
    const covered=await page.evaluate(inspectFrame,false,true);assert.ok(!('error' in covered),JSON.stringify(covered));
    assert.deepEqual(covered.baseColor,[18,52,86]);assert.equal(covered.baseBackground,undefined);
    await setup('','linear-gradient(red, blue)');
    await page.$eval('main',el=>(el as HTMLElement).style.width='512px');
    await page.$eval('[data-ff-media]',el=>(el as HTMLElement).style.width='256px');
    const larger=await page.evaluate(inspectFrame,false,true);assert.ok('error' in larger && /fundo estático/.test(larger.error));
    await setup('','url(example.png)');
    const image=await page.evaluate(inspectFrame,false,true);assert.ok('error' in image && /fundo estático/.test(image.error));
    await setup('<div style="position:absolute;inset:0;background:blue">Texto</div>');
    const behind=await page.evaluate(inspectFrame,false,true);assert.ok('error' in behind && /atrás/.test(behind.error));
    await setup('<div style="position:absolute;inset:0;background:blue">Texto</div>');
    await page.$eval('[data-ff-media]',el=>{(el as HTMLElement).style.opacity='1';(el as HTMLElement).style.transform='translateX(32px)';});
    const exposed=await page.evaluate(inspectFrame,false,true);assert.ok('error' in exposed && /atrás/.test(exposed.error),JSON.stringify(exposed));
    await setup();
    await page.evaluate(()=>{document.querySelector('main')!.animate([{opacity:1},{opacity:.2}],{duration:1000,fill:'both'});});
    const ancestor=await page.evaluate(inspectFrame,false,true);assert.ok('error' in ancestor && /fundo estático/.test(ancestor.error));
    await setup();
    await page.$eval('main',el=>(el as HTMLElement).style.borderRadius='16px');
    const rounded=await page.evaluate(inspectFrame,false,true);assert.ok('error' in rounded && /fundo estático/.test(rounded.error));
  } finally {await browser.close();}
});

test('shader de opacidade aceita um quadro e rejeita parâmetros inválidos',()=>{
  const shader=videoBaseOpacityShader([{opacity:.5,color:[176,32,32]}]);
  assert.match(shader,/vec4 values\[2\]/);assert.match(shader,/mix\(value.rgb, video.rgb/);
  assert.throws(()=>videoBaseOpacityShader([{opacity:2,color:[0,0,0]}]),/E_VIDEO_OPACITY/);
});

test('EDT-144: não altera fundo quando CSS ou script pode observar o estilo', {timeout:30000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip('Chrome indisponível');
  const browser = await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox'],defaultViewport:{width:256,height:144}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    for (const mode of ['atributo', 'script', 'folha adotada'] as const) {
      await page.setContent(`<style>html,body{margin:0}main{position:relative;width:256px;height:144px}.back{position:absolute;inset:0;background:#123456}img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.25}${mode === 'atributo' ? '@media all{.back[style] ~ .label{color:red}}' : ''}</style><main data-composition-id="c"><div class="back"></div><img data-ff-media="v"><span class="label">Texto</span></main>`);
      await page.evaluate(() => { delete (window as any).__ffBaseColor; delete (window as any).__ffBehindSolid; (window as any).__ff = {settle:async()=>{}}; });
      if (mode === 'folha adotada') await page.evaluate(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('.back[style] ~ .label{color:red}'); document.adoptedStyleSheets = [sheet]; });
      const result = await page.evaluate(inspectFrame, mode !== 'script', true);
      assert.ok('error' in result, `deve recusar ${mode}: ${JSON.stringify(result)}`);
      assert.equal(await page.$eval('.back', el => el.hasAttribute('style')), false, 'não deve alterar o DOM antes da recusa');
      await page.evaluate(() => { document.adoptedStyleSheets = []; });
    }
  } finally { await browser.close(); }
});

test('EDT-144: fundo sólido atrás do vídeo translúcido é composto sem aparecer na frente', {timeout:30000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip('Chrome indisponível');
  const browser = await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox'],defaultViewport:{width:256,height:144}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setContent(`<style>html,body{margin:0}main{position:relative;width:256px;height:144px;background:#b02020}.back{position:absolute;inset:0;background:#123456}img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.25}</style><main data-composition-id="c"><div class="back"></div><img data-ff-media="v"></main>`);
    await page.evaluate(() => { (window as any).__ff = {settle:async()=>{}}; });
    const first = await page.evaluate(inspectFrame, true, true);
    assert.ok(!('error' in first), JSON.stringify(first));
    assert.deepEqual(first.baseColor, [18,52,86]);
    assert.equal(await page.$eval('.back', el => getComputedStyle(el).visibility), 'hidden');
    const second = await page.evaluate(inspectFrame, true, true);
    assert.ok(!('error' in second), JSON.stringify(second));
    assert.deepEqual(second.baseColor, [18,52,86]);
    await page.$eval('.back', el => { (el as HTMLElement).style.backgroundColor = 'red'; });
    const changed = await page.evaluate(inspectFrame, false, true);
    assert.ok('error' in changed, 'alteração dinâmica do fundo deve ser recusada');
    await page.setContent(`<style>html,body{margin:0}main{position:relative;width:256px;height:144px}div{position:absolute;inset:0;background:#123456;background-clip:text}img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.25}</style><main data-composition-id="c"><div></div><img data-ff-media="v"></main>`);
    await page.evaluate(() => { delete (window as any).__ffBaseColor; delete (window as any).__ffBehindSolid; });
    const clipped = await page.evaluate(inspectFrame, false, true);
    assert.ok('error' in clipped, 'fundo recortado pelo texto deve ser recusado');
  } finally { await browser.close(); }
});

test('EDT-144: fundo anterior não vaza à frente do vídeo opaco', {timeout:30000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip('Chrome indisponível');
  const browser = await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox'],defaultViewport:{width:256,height:144}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setContent(`<style>html,body{margin:0}main{position:relative;width:256px;height:144px;background:#b02020}.back{position:absolute;inset:0;background:#123456}img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style><main data-composition-id="c"><div class="back"></div><img data-ff-media="v"></main>`);
    await page.evaluate(() => { (window as any).__ff = {settle:async()=>{}}; });
    const result = await page.evaluate(inspectFrame, true, true);
    assert.ok(!('error' in result), JSON.stringify(result));
    assert.equal(await page.$eval('.back', el => getComputedStyle(el).visibility), 'hidden');
    await page.setContent(`<style>html,body{margin:0}main{position:relative;width:256px;height:144px}img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style><main data-composition-id="c"><div class="front" style="position:absolute;z-index:2">Título</div><img data-ff-media="v"></main>`);
    await page.evaluate(() => { delete (window as any).__ffBaseColor; delete (window as any).__ffBehindSolid; });
    const front = await page.evaluate(inspectFrame, false, true);
    assert.ok(!('error' in front), JSON.stringify(front));
    assert.equal(await page.$eval('.front', el => getComputedStyle(el).visibility), 'visible');
  } finally { await browser.close(); }
});
