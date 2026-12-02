// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-117: reordena irmãos sobrepostos e desfaz sem alterar outras camadas", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-order-", async dir => {
    const entry = join(dir, "index.html");
    const source = '<!doctype html><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="2" style="position:relative;width:256px;height:256px"><div data-clip-id="red" data-start="0" data-duration="2" style="position:absolute;left:20px;top:20px;width:120px;height:120px;background:red;z-index:10"></div><div data-clip-id="blue" data-start="0" data-duration="2" style="position:absolute;left:40px;top:40px;width:120px;height:120px;background:blue;z-index:20"></div><p data-clip-id="static" data-start="0" data-duration="2">Estático</p></main>';
    await writeFile(entry, source);
    const studio = await startStudio({ entry, rememberProject: false });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const verifyRender = async (name: string, channel: number) => t.test(`aceite GPU: ${name}`, {
        skip: process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" ? "defina FRANKFRAMES_GPU_ACCEPTANCE=1 em máquina com GPU compatível" : false,
      }, async () => {
        const pair = await resolveFfmpeg(), output = join(dir, name + '.mp4'), messages: string[] = [];
        const result = await renderComposition({ entry, ...pair, outPath: output, gpu: 'hardware', vram: true, strictVram: true, codec: 'av1', preset: 'draft', workers: 1,
          frameRange: { startFrame: 0, endFrame: 1 }, onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
        assert.equal(result.videoRoute, 'cef-vulkan'); assert.equal(result.frames, 1);
        assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join('\n'));
        const pixel = execFileSync(pair.ffmpeg, ['-v', 'error', '-xerror', '-init_hw_device', 'vulkan=vk:NVIDIA', '-filter_hw_device', 'vk',
          '-hwaccel', 'vulkan', '-hwaccel_device', 'vk', '-hwaccel_output_format', 'vulkan', '-i', output,
          '-vf', 'libplacebo=w=2:h=2:crop_x=60:crop_y=60:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba',
          '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1024 });
        assert.ok(pixel[channel]! > pixel[channel === 0 ? 2 : 0]! + 80, `cor inesperada no MP4 ${name}`);
      });
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="red"]');
      await page.click('.clip-bar[data-clip-id="red"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.includes('red')));
      const select = async (label: string) => {
        const value = await page.$$eval('#layerPicker option', (items, label) => (items.find(o => o.textContent?.trim() === label) as HTMLOptionElement | undefined)?.value, label);
        assert.ok(value, label); await page.select('#layerPicker', value);
        await page.waitForFunction(() => !(document.querySelector('#layerBringFront') as HTMLButtonElement).disabled);
      };
      const top = async () => {
        const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
        await frame.waitForSelector('[data-ff-scrub]');
        return frame.evaluate(() => document.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id'));
      };
      await select('red'); assert.equal(await top(), 'blue'); await verifyRender('original', 2);
      const saved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerBringFront'); assert.equal((await saved).status(), 200);
      await page.waitForFunction(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;
        return doc?.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id') === 'red';
      });
      assert.match(await readFile(entry, 'utf8'), /z-index:\s*21/);
      assert.ok((await readFile(entry, 'utf8')).includes('background:blue;z-index:20'));
      await verifyRender('frente', 0);
      const frontState = await readFile(entry, 'utf8');
      await page.waitForSelector('#layerSendBack:not([disabled])');
      const sentBack = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerSendBack'); assert.equal((await sentBack).status(), 200);
      await page.waitForFunction(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;
        return doc?.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id') === 'blue';
      });
      await verifyRender('tras', 2);
      await page.waitForSelector('#undoButton:not([disabled])');
      let undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), frontState);
      await page.waitForSelector('#undoButton:not([disabled])');
      undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), source);
      await page.waitForFunction(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;
        return doc?.elementsFromPoint(60, 60).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id') === 'blue';
      });
      await page.reload();
      await page.waitForSelector('.clip-bar[data-clip-id="red"]');
      await page.click('.clip-bar[data-clip-id="red"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'static'));
      await select('static');
      const staticFrame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(staticFrame);
      assert.equal(await staticFrame.$eval('[data-clip-id="static"]', el => getComputedStyle(el).position), 'static');
      await page.click('#layerSendBack');
      assert.match(await page.$eval('#layerDiagnostics', el => el.textContent || ''), /não aceita ordem/);
      assert.equal(await readFile(entry, 'utf8'), source);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-117: regra prioritária impede reordenação sem alterar arquivo", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-order-priority-", async dir => {
    const entry = join(dir, "index.html");
    const source = '<!doctype html><style>.locked{position:absolute;z-index:10 !important}</style><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="2"><div class="locked" data-clip-id="fixed" data-start="0" data-duration="2">Texto</div></main>';
    await writeFile(entry, source);
    const studio = await startStudio({ entry, rememberProject: false });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setViewport({ width: 1600, height: 900 }); await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="fixed"]');
      await page.click('.clip-bar[data-clip-id="fixed"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
      const value = await page.$$eval('#layerPicker option', items => (items.find(o => o.textContent?.trim() === 'fixed') as HTMLOptionElement).value);
      await page.select('#layerPicker', value); await page.waitForSelector('#layerBringFront:not([disabled])');
      await page.click('#layerBringFront');
      await page.waitForFunction(() => document.querySelector('#layerDiagnostics')?.textContent?.includes('prevalece'));
      assert.equal(await readFile(entry, 'utf8'), source);
      const animated = source.replace('<style>.locked{position:absolute;z-index:10 !important}</style>', '<style>@keyframes order{from{z-index:1}to{z-index:3}}.locked{position:absolute;animation:order 2s linear infinite}</style>');
      await writeFile(entry, animated); await page.reload();
      await page.waitForSelector('.clip-bar[data-clip-id="fixed"]');
      await page.click('.clip-bar[data-clip-id="fixed"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
      const animatedValue = await page.$$eval('#layerPicker option', items => (items.find(o => o.textContent?.trim() === 'fixed') as HTMLOptionElement).value);
      await page.select('#layerPicker', animatedValue); await page.waitForSelector('#layerBringFront:not([disabled])');
      await page.click('#layerBringFront');
      await page.waitForFunction(() => document.querySelector('#layerDiagnostics')?.textContent?.includes('animada'));
      assert.equal(await readFile(entry, 'utf8'), animated);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-117: ordem respeita limites de animação simples em irmão", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-order-sibling-animation-", async dir => {
    const entry = join(dir, "index.html");
    const source = '<!doctype html><style>@keyframes order{from{z-index:1}to{z-index:99}}.moving{position:absolute;width:100px;height:100px;background:blue;animation:order 2s linear infinite}.fixed{position:absolute;width:100px;height:100px;background:red;z-index:2}</style><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="2"><div class="fixed" data-clip-id="fixed" data-start="0" data-duration="2">Fixo</div><div class="moving" data-clip-id="moving" data-start="0" data-duration="2">Animado</div></main>';
    await writeFile(entry, source);
    const studio = await startStudio({entry, rememberProject:false});
    const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox"], defaultViewport:{width:1600,height:900}});
    try {
      const page=await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="fixed"]'); await page.click('.clip-bar[data-clip-id="fixed"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
      const value=await page.$$eval('#layerPicker option', items => (items.find(o => o.textContent?.trim() === 'fixed') as HTMLOptionElement).value);
      await page.select('#layerPicker',value); await page.waitForSelector('#layerBringFront:not([disabled])');
      const saved=page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method()==='POST', {timeout:3000});
      await page.click('#layerBringFront');
      let response; try { response=await saved; } catch(error) {
        const frame=await (await page.waitForSelector('#player'))!.contentFrame();
        const detail=await frame!.evaluate(() => document.querySelector('[data-clip-id="moving"]')!.getAnimations().map(a=>({frames:(a.effect as KeyframeEffect).getKeyframes(),composite:(a.effect as KeyframeEffect).composite,iterationComposite:(a.effect as KeyframeEffect).iterationComposite,timing:a.effect?.getTiming()})));
        assert.fail(JSON.stringify({detail,diagnostic:await page.$eval('#layerDiagnostics',el=>el.textContent)})+' '+error);
      }
      assert.equal(response.status(),200);
      assert.match(await readFile(entry,'utf8'),/z-index:\s*100/);
      await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument?.querySelector('[data-clip-id="fixed"]')?.getAttribute('style')?.includes('100'));
      const frame=await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
      for(const time of [0,1000,1999]) {
        const order: (string | null | undefined)[]=await frame.evaluate(time => {const moving=document.querySelector('[data-clip-id="moving"]')!;const anim=moving.getAnimations()[0]!;anim.pause();anim.currentTime=time;return [getComputedStyle(moving).zIndex,document.elementsFromPoint(20,20).find(el=>el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id')];},time);
        assert.equal(order[1],'fixed',`tempo ${time}: ${order}`);
      }
      await t.test('aceite GPU: ordem preservada durante animação', {skip:process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" ? 'defina FRANKFRAMES_GPU_ACCEPTANCE=1' : false}, async () => {
        const pair=await resolveFfmpeg();
        for(const frameNumber of [0,30,57]) {
          const output=join(dir,`animated-${frameNumber}.mp4`),messages:string[]=[];
          const result=await renderComposition({entry,...pair,outPath:output,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,frameRange:{startFrame:frameNumber,endFrame:frameNumber+1},onProgress:(_stage,_percent,message)=>{if(message) messages.push(message);}});
          assert.equal(result.videoRoute,'cef-vulkan');assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
          const pixel=execFileSync(pair.ffmpeg,['-v','error','-xerror','-init_hw_device','vulkan=vk:NVIDIA','-filter_hw_device','vk','-hwaccel','vulkan','-hwaccel_device','vk','-hwaccel_output_format','vulkan','-i',output,'-vf','libplacebo=w=2:h=2:crop_x=60:crop_y=60:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba','-frames:v','1','-f','rawvideo','-'],{maxBuffer:1024});
          assert.ok(pixel[0]!>pixel[2]!+80,`camada errada no quadro ${frameNumber}`);
        }
      });
      const frontState=await readFile(entry,'utf8');
      await page.waitForSelector('#layerSendBack:not([disabled])');
      const sentBack=page.waitForResponse(r=>r.url().endsWith('/api/layers') && r.request().method()==='POST');
      await page.click('#layerSendBack');assert.equal((await sentBack).status(),200);
      await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument?.querySelector('[data-clip-id="fixed"]')?.getAttribute('style')?.includes('z-index: 0'));
      const backFrame=await (await page.waitForSelector('#player'))!.contentFrame();assert.ok(backFrame);
      for(const time of [0,1000,1999]) {
        const top: string | null | undefined=await backFrame.evaluate(time=>{const anim=document.querySelector('[data-clip-id="moving"]')!.getAnimations()[0]!;anim.pause();anim.currentTime=time;return document.elementsFromPoint(20,20).find(el=>el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id');},time);
        assert.equal(top,'moving',`tempo ${time}`);
      }
      let undo=page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method()==='POST');
      await page.click('#undoButton');assert.equal((await undo).status(),200);assert.equal(await readFile(entry,'utf8'),frontState);
      await page.waitForSelector('#undoButton:not([disabled])');undo=page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method()==='POST');
      await page.click('#undoButton'); assert.equal((await undo).status(),200); assert.equal(await readFile(entry,'utf8'),source);
    } finally {await browser.close();await studio.close();}
  });
});

test("EDT-117: ordem respeita curvas padrão e animação que mantém último quadro", { timeout: 45000 }, async t => {
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip('Chrome indisponível');
  for(const animation of ['order 2s ease-in-out infinite','order 2s ease 1 forwards']) {
    await withTempDir('ff-layer-order-ease-',async dir=>{
      const entry=join(dir,'index.html');const source=`<!doctype html><style>@keyframes order{from{z-index:1}to{z-index:99}}.moving{position:absolute;width:100px;height:100px;background:blue;animation:${animation}}.fixed{position:absolute;width:100px;height:100px;background:red;z-index:2}</style><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="4"><div class="fixed" data-clip-id="fixed" data-start="0" data-duration="4">Fixo</div><div class="moving" data-clip-id="moving" data-start="0" data-duration="4">Animado</div></main>`;
      await writeFile(entry,source);const studio=await startStudio({entry,rememberProject:false});const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox'],defaultViewport:{width:1600,height:900}});
      try {
        const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url);await page.waitForSelector('.clip-bar[data-clip-id="fixed"]');await page.click('.clip-bar[data-clip-id="fixed"]');await page.click('#layersButton');
        await page.waitForFunction(()=>Array.from(document.querySelectorAll('#layerPicker option')).some(o=>o.textContent?.trim()==='fixed'));
        const value=await page.$$eval('#layerPicker option',items=>(items.find(o=>o.textContent?.trim()==='fixed') as HTMLOptionElement).value);await page.select('#layerPicker',value);await page.waitForSelector('#layerBringFront:not([disabled])');
        const saved=page.waitForResponse(r=>r.url().endsWith('/api/layers') && r.request().method()==='POST',{timeout:3000});await page.click('#layerBringFront');assert.equal((await saved).status(),200);
        await page.waitForFunction(()=>(document.querySelector('#player') as HTMLIFrameElement)?.contentDocument?.querySelector('[data-clip-id="fixed"]')?.getAttribute('style')?.includes('100'));
        const frame=await (await page.waitForSelector('#player'))!.contentFrame();assert.ok(frame);
        for(const time of [0,1000,1999,3000]) {
          const top:string | null | undefined=await frame.evaluate(time=>{const animation=document.querySelector('[data-clip-id="moving"]')!.getAnimations()[0]!;animation.pause();animation.currentTime=time;return document.elementsFromPoint(20,20).find(el=>el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id');},time);
          assert.equal(top,'fixed',`${animation}, tempo ${time}`);
        }
        await t.test(`aceite GPU: ${animation}`,{skip:process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" ? 'defina FRANKFRAMES_GPU_ACCEPTANCE=1' : false},async()=>{
          const pair=await resolveFfmpeg(),output=join(dir,'ease.mp4'),messages:string[]=[];
          const result=await renderComposition({entry,...pair,outPath:output,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,frameRange:{startFrame:90,endFrame:91},onProgress:(_stage,_percent,message)=>{if(message)messages.push(message);}});
          assert.equal(result.videoRoute,'cef-vulkan');assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)));
          const pixel=execFileSync(pair.ffmpeg,['-v','error','-xerror','-init_hw_device','vulkan=vk:NVIDIA','-filter_hw_device','vk','-hwaccel','vulkan','-hwaccel_device','vk','-hwaccel_output_format','vulkan','-i',output,'-vf','libplacebo=w=2:h=2:crop_x=60:crop_y=60:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba','-frames:v','1','-f','rawvideo','-'],{maxBuffer:1024});assert.ok(pixel[0]!>pixel[2]!+80,animation);
        });
        const undo=page.waitForResponse(r=>r.url().endsWith('/api/undo') && r.request().method()==='POST');await page.click('#undoButton');assert.equal((await undo).status(),200);assert.equal(await readFile(entry,'utf8'),source);
      } finally {await browser.close();await studio.close();}
    });
  }
});

test("EDT-117: reordenação de animação finita sem fill respeita todos os quadros", { timeout: 120000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  for (const [originalIndex, editTime, delaySeconds] of [[0, 3000, 0], [200, 500, 0], [200, 3000, 0], [0, 500, 2], [200, 2500, 2], [200, 3500, 2]] as const) await withTempDir("ff-layer-finite-order-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<!doctype html><style>@keyframes order{from{z-index:1}to{z-index:99}}.moving{position:absolute;width:100px;height:100px;background:blue;z-index:${originalIndex};animation:order 1s linear ${delaySeconds}s 1}.fixed{position:absolute;width:100px;height:100px;background:red;z-index:2}</style><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="4"><div class="fixed" data-clip-id="fixed" data-start="0" data-duration="4"></div><div class="moving" data-clip-id="moving" data-start="0" data-duration="4"></div></main>`;
    await writeFile(entry, source);
    const studio = await startStudio({ entry, rememberProject: false });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="fixed"]'); await page.click('.clip-bar[data-clip-id="fixed"]'); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
      const value = await page.$$eval('#layerPicker option', items => (items.find(o => o.textContent?.trim() === 'fixed') as HTMLOptionElement).value);
      await page.select('#layerPicker', value); await page.waitForSelector('#layerBringFront:not([disabled])');
      const preview = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(preview);
      await preview.evaluate(async time => { const ff = (window as any).__ff; await ff.ready; ff.stopLive(); await ff.seek(time); }, editTime);
      assert.equal(await preview.$eval('[data-clip-id="moving"]', el => el.getAnimations().length), editTime < (delaySeconds + 1) * 1000 ? 1 : 0);
      const saved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST', {timeout:4000});
      await page.click('#layerBringFront'); assert.equal((await saved).status(), 200);
      const expectedIndex = originalIndex === 0 ? 100 : 201;
      assert.match(await readFile(entry, 'utf8'), new RegExp(`z-index:\\s*${expectedIndex}`));
      await page.waitForFunction(index => (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument?.querySelector('[data-clip-id="fixed"]')?.getAttribute('style')?.includes(String(index)), {}, expectedIndex);
      const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
      await frame.waitForFunction(() => !!(window as any).__ff);
      for (const time of [0,500,1500,2500,3500]) {
        const top: string | null | undefined = await frame.evaluate(async time => { const ff = (window as any).__ff; await ff.ready; ff.stopLive(); await ff.seek(time); return document.elementsFromPoint(20,20).find(el => el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id'); }, time);
        assert.equal(top, 'fixed', `tempo ${time}`);
      }
      await t.test(`aceite GPU: base ${originalIndex}, atraso ${delaySeconds}s e edição ${editTime}ms`, { skip: process.env.FRANKFRAMES_GPU_ACCEPTANCE !== '1' ? 'defina FRANKFRAMES_GPU_ACCEPTANCE=1' : process.env.FRANKFRAMES_LAYER_DELAY_ONLY === '1' && delaySeconds === 0 ? 'seleção de casos com atraso' : false }, async () => {
        const pair = await resolveFfmpeg(), output = join(dir, 'finite.mp4'), messages: string[] = [];
        const result = await renderComposition({ entry, ...pair, outPath: output, gpu: 'hardware', vram: true, strictVram: true,
          codec: 'av1', preset: 'draft', workers: 1, frameRange: { startFrame: 0, endFrame: 106 },
          onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
        assert.equal(result.videoRoute, 'cef-vulkan');
        assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join('\n'));
        for (const time of [0, 0.5, 1.5, 2.5, 3.5]) {
          const pixel = execFileSync(pair.ffmpeg, ['-v','error','-xerror','-init_hw_device','vulkan=vk:NVIDIA','-filter_hw_device','vk',
            '-hwaccel','vulkan','-hwaccel_device','vk','-hwaccel_output_format','vulkan','-ss',String(time),'-i',output,
            '-vf','libplacebo=w=2:h=2:crop_x=60:crop_y=60:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba',
            '-frames:v','1','-f','rawvideo','-'], { maxBuffer: 1024, windowsHide: true });
          assert.ok(pixel[0]! > pixel[2]! + 80, `camada incorreta em ${time}s com base ${originalIndex}`);
        }
      });
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST'); await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), source);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-117: atraso preserva ordem original com fill e repetição", { timeout: 90000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  for (const animation of ['order 1s linear 2s 1 forwards', 'order 1s linear 2s 1 backwards', 'order 1s linear 2s infinite']) {
    await withTempDir('ff-layer-delay-order-', async dir => {
      const entry = join(dir, 'index.html');
      const source = `<!doctype html><style>@keyframes order{from{z-index:1}to{z-index:99}}.moving{position:absolute;width:100px;height:100px;background:blue;z-index:200;animation:${animation}}.fixed{position:absolute;width:100px;height:100px;background:red;z-index:2}</style><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="4"><div class="fixed" data-clip-id="fixed" data-start="0" data-duration="4"></div><div class="moving" data-clip-id="moving" data-start="0" data-duration="4"></div></main>`;
      await writeFile(entry, source);
      const studio = await startStudio({entry, rememberProject:false});
      const browser = await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox'],defaultViewport:{width:1600,height:900}});
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="fixed"]');
        await page.click('.clip-bar[data-clip-id="fixed"]'); await page.click('#layersButton');
        await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
        const value = await page.$$eval('#layerPicker option', items => (items.find(o => o.textContent?.trim() === 'fixed') as HTMLOptionElement).value);
        await page.select('#layerPicker',value); await page.waitForSelector('#layerBringFront:not([disabled])');
        const preview = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(preview);
        await preview.evaluate(async () => { const ff=(window as any).__ff; await ff.ready; ff.stopLive(); await ff.seek(2500); });
        const saved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST', {timeout:4000});
        await page.click('#layerBringFront'); assert.equal((await saved).status(),200);
        assert.match(await readFile(entry,'utf8'),/z-index:\s*201/);
        await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument?.querySelector('[data-clip-id="fixed"]')?.getAttribute('style')?.includes('201'));
        const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
        for (const time of [0, 1500, 2500, 3500]) {
          const top: string | null | undefined = await frame.evaluate(async time => { const ff=(window as any).__ff; await ff.ready; ff.stopLive(); await ff.seek(time); return document.elementsFromPoint(20,20).find(el=>el.hasAttribute('data-clip-id'))?.getAttribute('data-clip-id'); }, time);
          assert.equal(top,'fixed',`${animation}, ${time}`);
        }
        await t.test(`aceite GPU: ${animation}`, { skip: process.env.FRANKFRAMES_GPU_ACCEPTANCE !== '1' ? 'defina FRANKFRAMES_GPU_ACCEPTANCE=1' : false }, async () => {
          const pair = await resolveFfmpeg(), output = join(dir, 'delay.mp4'), messages: string[] = [];
          const result = await renderComposition({ entry, ...pair, outPath: output, gpu: 'hardware', vram: true, strictVram: true,
            codec: 'av1', preset: 'draft', workers: 1, frameRange: { startFrame: 0, endFrame: 106 },
            onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
          assert.equal(result.videoRoute, 'cef-vulkan');
          assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join('\n'));
          for (const time of [0, 2.5, 3.5]) {
            const pixel = execFileSync(pair.ffmpeg, ['-v','error','-xerror','-init_hw_device','vulkan=vk:NVIDIA','-filter_hw_device','vk',
              '-hwaccel','vulkan','-hwaccel_device','vk','-hwaccel_output_format','vulkan','-ss',String(time),'-i',output,
              '-vf','libplacebo=w=2:h=2:crop_x=60:crop_y=60:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba',
              '-frames:v','1','-f','rawvideo','-'], { maxBuffer: 1024, windowsHide: true });
            assert.ok(pixel[0]! > pixel[2]! + 80, `camada incorreta em ${time}s para ${animation}`);
          }
        });
        const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST'); await page.click('#undoButton'); assert.equal((await undo).status(), 200);
        assert.equal(await readFile(entry,'utf8'),source);
      } finally { await browser.close(); await studio.close(); }
    });
  }
});

test("EDT-117: ordem recusa animações sem limites garantidos", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  for (const animation of ['order 2s cubic-bezier(.4,-2,.6,3) infinite', 'order 2s steps(3) infinite']) {
    await withTempDir("ff-layer-order-unsafe-", async dir => {
      const entry=join(dir,'index.html');
      const source=`<!doctype html><style>@keyframes order{from{z-index:1}to{z-index:99}}.moving{position:absolute;animation:${animation}}.fixed{position:absolute;z-index:2}</style><main data-composition-id="c" data-width="256" data-height="256" data-fps="30" data-duration="2"><div class="fixed" data-clip-id="fixed" data-start="0" data-duration="2">Fixo</div><div class="moving" data-clip-id="moving" data-start="0" data-duration="2">Animado</div></main>`;
      await writeFile(entry,source); const studio=await startStudio({entry,rememberProject:false});
      const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox'],defaultViewport:{width:1600,height:900}});
      try {
        const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url);await page.waitForSelector('.clip-bar[data-clip-id="fixed"]');await page.click('.clip-bar[data-clip-id="fixed"]');await page.click('#layersButton');
        await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.trim() === 'fixed'));
        const value=await page.$$eval('#layerPicker option',items=>(items.find(o=>o.textContent?.trim()==='fixed') as HTMLOptionElement).value);
        await page.select('#layerPicker',value);await page.waitForSelector('#layerBringFront:not([disabled])');await page.click('#layerBringFront');
        await page.waitForFunction(() => document.querySelector('#layerDiagnostics')?.textContent?.includes('limites não podem'));
        assert.equal(await readFile(entry,'utf8'),source);assert.equal(await page.$eval('#undoButton',el=>(el as HTMLButtonElement).disabled),true);
      } finally {await browser.close();await studio.close();}
    });
  }
});
