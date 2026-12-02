// Aceite manual: FRANKFRAMES_ACCEPTANCE_VIDEO aponta para um vídeo existente.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { resolveChrome } from '@frankframes/engine';
import { resolveFfmpeg } from '../src/ffmpeg.ts';
import { renderComposition } from '../src/render.ts';
import { separateStudioBackground, editStudioLayer, annotateStudioLayers } from '../src/edit.ts';

test('aceite GPU: gradiente animado sobre vídeo, separação e movimento', { timeout: 240000 }, async t => {
  const video = process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if (!video) return t.skip('defina FRANKFRAMES_ACCEPTANCE_VIDEO para um vídeo existente');
  const dir = await mkdtemp(join(tmpdir(), 'ff-background-accept-'));
  try {
    const hash = async (p: string) => createHash('sha256').update(await readFile(p)).digest('hex');
    const originalHash = await hash(video);
    await copyFile(video, join(dir, 'source.mp4'));
    const copyHash = await hash(join(dir, 'source.mp4'));
    assert.equal(copyHash, originalHash);
    const source = `<!doctype html><body style="margin:0"><style>.video{position:absolute;inset:0;width:100vw;height:100vh;object-fit:cover}.card{position:absolute;z-index:0;left:30px;top:45px;width:180px;height:80px;background:linear-gradient(90deg,#ff0000,#0000ff);animation:slide 1s linear forwards;color:white;font-size:24px}@keyframes slide{from{transform:translateX(0px)}to{transform:translateX(20px)}}</style><main data-composition-id="accept" data-width="256" data-height="256" data-fps="6" data-duration="1"><video class="video" src="source.mp4" data-duration="1" data-has-audio="false"></video><div class="card" data-ff-label="card">Texto <strong>teste</strong></div></main>`;
    const ordinal = annotateStudioLayers(source).layers.findIndex(layer => layer.name === "card");
    const separated = separateStudioBackground(source, ordinal);
    const moved = editStudioLayer(separated, ordinal + 1, { style: 'position:absolute;left:15px;top:10px;width:120px;height:50px;z-index:-1;background:linear-gradient(90deg,#ff0000,#0000ff)' });
    const chrome = await resolveChrome();
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'], defaultViewport: { width: 256, height: 256 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const geometry = async (html: string) => { await page.setContent(html); await page.evaluate(() => document.getAnimations().forEach(a => { a.pause(); a.currentTime = 0; })); return page.$eval('.card', el => { const r = el.getBoundingClientRect(); const range = document.createRange(); range.setStart(Array.from(el.childNodes).find(n => n.nodeType === Node.TEXT_NODE)!, 0); range.setEndAfter(el.querySelector("strong")!); const tr = range.getBoundingClientRect(); return { text: el.textContent, card: [r.x,r.y,r.width,r.height], textBox: [tr.x,tr.y,tr.width,tr.height] }; }); };
      const before = await geometry(source);
      assert.deepEqual(await geometry(separated), before);
      assert.deepEqual(await geometry(moved), before);
      const bg = await page.$eval('[data-ff-background]', el => { const r = el.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; });
      assert.deepEqual(bg, [45,55,120,50]);
    } finally { await browser.close(); }
    const pair = await resolveFfmpeg();
    t.diagnostic(`FFmpeg vendor: ${pair.ffmpeg}`);
    const common = { ...pair, vram: true, strictVram: true, gpu: 'hardware' as const, codec: 'av1' as const, preset: 'high' as const, workers: 1, loudness: false as const };
    for (const [name, html] of [['before', source], ['after', separated], ['moved', moved]] as const) {
      const entry = join(dir, `${name}.html`); await writeFile(entry, html);
      const progress: string[] = [];
      const result = await renderComposition({ ...common, entry, outPath: join(dir, `${name}.mp4`), onProgress: (_stage, _percent, message) => { if (message) progress.push(message); } });
      t.diagnostic(`${name}: ${result.videoRoute}, ${result.frames} quadros; ${progress.filter(x => /CEF|Vulkan|VRAM/.test(x)).join('; ')}; avisos: ${result.warnings.join('; ')}`);
      assert.equal(result.videoRoute, 'cef-vulkan'); assert.equal(result.frames, 6);
    }
    const pixels = (name: string) => execFileSync(pair.ffmpeg, ['-v','error','-hwaccel','cuda','-hwaccel_output_format','nv12','-i',join(dir, `${name}.mp4`),'-f','rawvideo','-pix_fmt','rgb24','pipe:1'], { maxBuffer: 6 * 256 * 256 * 3 + 4096 });
    const a = pixels('before'), b = pixels('after'), c = pixels('moved');
    assert.equal(a.length, 6*256*256*3); assert.equal(b.length,a.length); assert.equal(c.length,a.length);
    for (const frame of [0,3,5]) {
      const start = frame * 256 * 256 * 3, end = start + 256 * 256 * 3;
      let sum = 0, changed = 0;
      for (let i = start; i < end; i++) { sum += Math.abs(a[i]! - b[i]!); changed += Math.abs(b[i]! - c[i]!); }
      const mae = sum / (end-start), movedMae = changed / (end-start);
      t.diagnostic(`quadro ${frame}: MAE antes/depois=${mae.toFixed(4)}, após mover=${movedMae.toFixed(4)}`);
      // Duas codificações AV1 podem divergir: média abaixo de 2/255 tolera ruído sem ocultar mudança no card.
      assert.ok(mae < 2, `diferença excessiva no quadro ${frame}: ${mae}`);
      assert.ok(movedMae > 0.5, `fundo não alterou pixels no quadro ${frame}`);
    }
    assert.equal(await hash(video), originalHash); assert.equal(await hash(join(dir, 'source.mp4')), copyHash);
  } finally { await rm(dir, { recursive: true, force: true }); }
});




for (const variant of ['simples', 'folha', 'vidro', 'vidro-transladado', 'vidro-opaco', 'vidro-opaco-motion', 'vidro-percentual']) test(`aceite GPU: raio uniforme com borda e sombra sobre vídeo ${variant}`, { timeout: 240000 }, async t => {
  const video = process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if (!video) return t.skip('defina FRANKFRAMES_ACCEPTANCE_VIDEO para um vídeo existente');
  const dir = await mkdtemp(join(tmpdir(), 'ff-background-accept-'));
  try {
    const hash = async (p: string) => createHash('sha256').update(await readFile(p)).digest('hex');
    const originalHash = await hash(video);
    await copyFile(video, join(dir, 'source.mp4'));
    const copyHash = await hash(join(dir, 'source.mp4'));
    assert.equal(copyHash, originalHash);
    const glass = variant.startsWith('vidro');
    const paint = glass ? `background:rgba(15,27,45,.6);border-radius:12px;backdrop-filter:blur(8px)${variant === 'vidro-transladado' ? ';transform:translateX(5px)' : ''}${variant.startsWith('vidro-opaco') ? ';opacity:1' : ''}${variant === 'vidro-percentual' ? ';opacity:100%' : ''}` : variant === 'folha' ? 'background:rgba(15,27,45,.92);border:1px solid rgba(242,198,110,.30);border-radius:14px;box-shadow:inset 5px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42)' : 'z-index:0;background-color:#de4255;border:2px solid #112233;border-radius:12px;box-shadow:3px 4px 5px #000000';
    const classes = variant === 'folha' || glass ? 'card cost' : 'card';
    const source = `<!doctype html><body style="margin:0"><style>.video{position:absolute;inset:0;width:100vw;height:100vh;object-fit:cover}.card{position:absolute;left:30px;top:45px;width:180px;height:80px;${paint};color:white;font-size:24px}.cost{box-shadow:inset 8px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42)}@keyframes slide{from{transform:translateX(0px)}to{transform:translateX(20px)}}</style><main data-composition-id="accept" data-width="256" data-height="256" data-fps="6" data-duration="1"><video class="video" src="source.mp4" data-duration="1" data-has-audio="false"></video><div class="${classes}" data-ff-label="card" ${variant === 'vidro-opaco-motion' ? 'data-clip-id="card" data-start="0" data-duration="1" data-enter="surgir dur=0.5 curve=linear"' : ''}>Texto <strong>teste</strong></div></main>`;
    const ordinal = annotateStudioLayers(source).layers.findIndex(layer => layer.name === "card");
    const separated = separateStudioBackground(source, ordinal);
    const moved = editStudioLayer(separated, ordinal + 1, { style: 'position:absolute;left:15px;top:10px;width:120px;height:50px;z-index:-1;background-color:#de4255;border:2px solid #112233;border-radius:12px;box-shadow:3px 4px 5px #000000' });
    const chrome = await resolveChrome();
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'], defaultViewport: { width: 256, height: 256 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const geometry = async (html: string) => { await page.setContent(html); await page.evaluate(() => document.getAnimations().forEach(a => { a.pause(); a.currentTime = 0; })); return page.$eval('.card', el => { const r = el.getBoundingClientRect(); const range = document.createRange(); range.setStart(Array.from(el.childNodes).find(n => n.nodeType === Node.TEXT_NODE)!, 0); range.setEndAfter(el.querySelector("strong")!); const tr = range.getBoundingClientRect(); return { text: el.textContent, card: [r.x,r.y,r.width,r.height], textBox: [tr.x,tr.y,tr.width,tr.height] }; }); };
      const before = await geometry(source);
      assert.deepEqual(await geometry(separated), before);
      assert.deepEqual(await geometry(moved), before);
      const bg = await page.$eval('[data-ff-background]', el => { const r = el.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; });
      assert.deepEqual(bg, variant === 'folha' ? [46,56,124,54] : variant === 'vidro-transladado' ? [50,55,124,54] : glass ? [45,55,124,54] : [47,57,124,54]);
    } finally { await browser.close(); }
    const pair = await resolveFfmpeg();
    t.diagnostic(`FFmpeg vendor: ${pair.ffmpeg}`);
    const common = { ...pair, vram: true, strictVram: true, gpu: 'hardware' as const, codec: 'av1' as const, preset: 'high' as const, workers: 1, loudness: false as const };
    for (const [name, html] of [['before', source], ['after', separated], ['moved', moved]] as const) {
      const entry = join(dir, `${name}.html`); await writeFile(entry, html);
      const progress: string[] = [];
      const result = await renderComposition({ ...common, entry, outPath: join(dir, `${name}.mp4`), onProgress: (_stage, _percent, message) => { if (message) progress.push(message); } });
      t.diagnostic(`${name}: ${result.videoRoute}, ${result.frames} quadros; ${progress.filter(x => /CEF|Vulkan|VRAM/.test(x)).join('; ')}; avisos: ${result.warnings.join('; ')}`);
      assert.equal(result.videoRoute, 'cef-vulkan'); assert.equal(result.frames, 6);
      assert.ok(progress.some(message => /CEF em VRAM:.*0 software/.test(message)));
    }
    const pixels = (name: string) => execFileSync(pair.ffmpeg, ['-v','error','-hwaccel','cuda','-hwaccel_output_format','nv12','-i',join(dir, `${name}.mp4`),'-f','rawvideo','-pix_fmt','rgb24','pipe:1'], { maxBuffer: 6 * 256 * 256 * 3 + 4096 });
    const a = pixels('before'), b = pixels('after'), c = pixels('moved');
    assert.equal(a.length, 6*256*256*3); assert.equal(b.length,a.length); assert.equal(c.length,a.length);
    for (const frame of variant === 'vidro-opaco-motion' ? [0,1,2,3,5] : [0,3,5]) {
      const start = frame * 256 * 256 * 3, end = start + 256 * 256 * 3;
      let sum = 0, changed = 0;
      for (let i = start; i < end; i++) { sum += Math.abs(a[i]! - b[i]!); changed += Math.abs(b[i]! - c[i]!); }
      const mae = sum / (end-start), movedMae = changed / (end-start);
      t.diagnostic(`quadro ${frame}: MAE antes/depois=${mae.toFixed(4)}, após mover=${movedMae.toFixed(4)}`);
      // Duas codificações AV1 podem divergir: média abaixo de 2/255 tolera ruído sem ocultar mudança no card.
      let cornerSum = 0;
      for (let y = 38; y < 72; y++) for (let x = 23; x < 57; x++) for (let channel = 0; channel < 3; channel++) {
        const i = start + (y * 256 + x) * 3 + channel; cornerSum += Math.abs(a[i]! - b[i]!);
      }
      const cornerMae = cornerSum / (34 * 34 * 3);
      t.diagnostic(`quadro ${frame}: MAE canto com raio, borda e sombra=${cornerMae.toFixed(4)}`);
      assert.ok(cornerMae < 2, `diferença no canto: ${cornerMae}`);
      assert.ok(mae < 2, `diferença excessiva no quadro ${frame}: ${mae}`);
      if (variant === 'vidro-opaco-motion' && frame === 0) assert.ok(movedMae < 0.5, `fundo deveria estar invisível no quadro ${frame}`);
      else assert.ok(movedMae > 0.5, `fundo não alterou pixels no quadro ${frame}`);
    }
    assert.equal(await hash(video), originalHash); assert.equal(await hash(join(dir, 'source.mp4')), copyHash);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
