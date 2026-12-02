import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { loadComposition } from "@frankframes/contract";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { inlineCopyStyles } from "../src/studio-copy-styles.ts";

test("snapshot de bloco congela conteúdo e CSS antes de excluir o original", async t => {
  const dir = await tempDir(t, "ff-block-snapshot-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html"), cssPath = join(dir, "block.css");
  const root = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const empty = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"></main>';
  const block = '<link rel="stylesheet" href="block.css"><main data-composition-id="sub" data-duration="3"><div class="card" data-clip-id="card" data-start="0" data-duration="3">Antes</div></main>';
  await writeFile(entry, root); await writeFile(blockPath, block); await writeFile(cssPath, '.card{color:red}');
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: object = {}) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const response = await post('/api/clipboard/host/copy');
    assert.equal(response.status, 200, await response.clone().text());
    const copied = await response.json() as { mode: string; token: string };
    assert.equal(copied.mode, 'snapshot');
    await writeFile(blockPath, block.replace('Antes', 'Depois'));
    await writeFile(cssPath, '.card{color:blue}');
    await writeFile(entry, empty);
    const pasted = await post('/api/clipboard/paste', { at: 4, token: copied.token });
    assert.equal(pasted.status, 200, await pasted.clone().text());
    const result = await pasted.json() as { id: string };
    const saved = await readFile(entry, 'utf8');
    const clip = loadComposition(saved).clips.find(item => item.id === result.id); assert.ok(clip?.src);
    const file = join(dir, clip.src);
    const content = await readFile(file, 'utf8');
    assert.match(content, /Antes/); assert.match(content, /color:red/); assert.doesNotMatch(content, /<link/);
    assert.notEqual(file, blockPath);
    assert.equal((await post('/api/undo')).status, 200); assert.equal(await readFile(entry, 'utf8'), empty); await assert.rejects(access(file));
    assert.equal((await post('/api/redo')).status, 200); assert.equal(await readFile(file, 'utf8'), content);
    assert.equal(await readFile(blockPath, 'utf8'), block.replace('Antes', 'Depois'));
    assert.equal(await readFile(cssPath, 'utf8'), '.card{color:blue}');
    await writeFile(file, content.replace('Antes', 'Editado externamente'));
    assert.equal((await post('/api/undo')).status, 409);
    assert.match(await readFile(file, 'utf8'), /Editado externamente/);
    assert.equal(await readFile(entry, 'utf8'), saved);
  } finally { await studio.close(); }
});

test("Studio copia e cola snapshot de bloco com CSS pelo teclado", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-block-snapshot-ui-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html"), cssPath = join(dir, "block.css");
  const root = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const block = '<link rel="stylesheet" href="block.css"><main data-composition-id="sub" data-duration="3"><div class="card" data-clip-id="card" data-start="0" data-duration="3">Antes</div></main>';
  await writeFile(entry, root); await writeFile(blockPath, block); await writeFile(cssPath, '.card{color:red}');
  const studio = await startStudio({ entry, rememberProject: false });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(5000); await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.clip-bar[data-clip-id="host"]'); await page.click('.clip-bar[data-clip-id="host"]');
    const copiedResponse = page.waitForResponse(r => r.url().endsWith('/api/clipboard/host/copy') && r.request().method() === 'POST', { timeout: 5000 });
    await page.keyboard.down('Control'); await page.keyboard.press('KeyC'); await page.keyboard.up('Control');
    const copied = await copiedResponse; assert.equal(copied.status(), 200, await copied.text());
    assert.equal((await copied.json() as {mode:string}).mode, 'snapshot');
    await writeFile(cssPath, '.card{color:blue}'); await writeFile(blockPath, block.replace('Antes', 'Depois'));
    const pastedResponse = page.waitForResponse(r => r.url().endsWith('/api/clipboard/paste') && r.request().method() === 'POST', { timeout: 5000 });
    await page.keyboard.down('Control'); await page.keyboard.press('KeyV'); await page.keyboard.up('Control');
    const pasted = await pastedResponse; assert.equal(pasted.status(), 200, await pasted.text());
    const clips = loadComposition(await readFile(entry, 'utf8')).clips;
    const copy = clips.find(item => item.id !== 'host'); assert.ok(copy?.src);
    const html = await readFile(join(dir, copy.src), 'utf8');
    assert.match(html, /Antes/); assert.match(html, /color:red/);
    await page.waitForSelector(`.clip-bar[data-clip-id="${copy.id}"]`);
    await page.keyboard.down('Control'); await page.keyboard.press('KeyZ'); await page.keyboard.up('Control');
    await page.waitForFunction(id => !document.querySelector(`.clip-bar[data-clip-id="${id}"]`), {}, copy.id);
    await assert.rejects(access(join(dir, copy.src)));
  } finally { await browser.close(); await studio.close(); }
});

test("API duplica bloco em arquivo independente e desfaz/refaz", async t => {
  const dir = await tempDir(t, "ff-independent-api-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html");
  const original = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-id="sub" data-composition-src="block.html" data-start="0" data-duration="3"></div></main>';
  const block = '<main data-composition-id="sub" data-duration="3"><div data-clip-id="card" data-start="0" data-duration="3">Olá</div></main>';
  await writeFile(entry, original); await writeFile(blockPath, block);
  const studio = await startStudio({ entry });
  const post = (path: string, body: object = {}) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const response = await post("/api/clips/host/duplicate");
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json() as { id: string };
    const copied = loadComposition(await readFile(entry, "utf8")).clips.find(c => c.id === body.id); assert.ok(copied?.src);
    assert.notEqual(copied.src, "block.html");
    const copy = join(dir, copied.src);
    assert.equal(await readFile(copy, "utf8"), block);
    const payload = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; sourceId: string; revision: string }> };
    const layer = payload.layers.find(item => item.clipId === "card" && item.sourceId === createHash("sha256").update(copy).digest("hex"));
    assert.ok(layer);
    const edit = await post("/api/layers", { id: layer.id, revision: layer.revision, text: [{ index: 0, original: "Olá", text: "Editado" }] });
    assert.equal(edit.status, 200, await edit.clone().text());
    assert.match(await readFile(copy, "utf8"), /Editado/);
    assert.equal(await readFile(blockPath, "utf8"), block);
    assert.equal((await post("/api/undo")).status, 200);
    assert.equal(await readFile(copy, "utf8"), block);
    assert.equal((await post("/api/undo")).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
    await assert.rejects(access(copy));
    assert.equal((await post("/api/redo")).status, 200);
    assert.equal(await readFile(copy, "utf8"), block);
    assert.equal((await post("/api/redo")).status, 200);
    assert.match(await readFile(copy, "utf8"), /Editado/);
    assert.equal(await readFile(blockPath, "utf8"), block);
  } finally { await studio.close(); }
});

test("API recusa bloco com CSS compartilhado sem alterar arquivos", async t => {
  const dir = await tempDir(t, "ff-independent-css-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html");
  const original = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-id="sub" data-composition-src="block.html" data-start="0" data-duration="3"></div></main>';
  const block = '<style>.card { color:red }</style><main data-composition-id="sub" data-duration="3"><div class="card" data-start="0" data-duration="3">Olá</div></main>';
  await writeFile(entry, original); await writeFile(blockPath, block);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(new URL("/api/clips/host/duplicate", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, "E_COPY_UNSUPPORTED");
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal(await readFile(blockPath, "utf8"), block);
  } finally { await studio.close(); }
});

test("API explica CSS isolado incompatível sem gravar cópia", async t => {
  const dir = await tempDir(t, "ff-independent-unsupported-css-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html");
  const original = '<main data-composition-id="root" data-duration="10"><div data-clip-id="host" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const block = '<style>body{color:red}</style><main data-composition-id="sub" data-duration="3"><div data-start="0" data-duration="3">Olá</div></main>';
  await writeFile(entry, original); await writeFile(blockPath, block);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(new URL('/api/clips/host/duplicate', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 400);
    const error = await response.json() as { code: string; message: string };
    assert.equal(error.code, 'E_COPY_UNSUPPORTED'); assert.match(error.message, /html\/body/);
    assert.equal(await readFile(entry, 'utf8'), original); assert.equal(await readFile(blockPath, 'utf8'), block);
  } finally { await studio.close(); }
});

test("Studio duplica bloco com CSS previamente isolado sem cruzar estilos e animações", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-independent-styled-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html");
  const original = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-id="sub" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const block = '<html><head><style>.card{color:red;animation:pulse 5s linear}@keyframes pulse{from{opacity:0.1}to{opacity:0.2}}</style></head><body><main data-composition-id="sub" data-duration="3"><div class="card" data-clip-id="card" data-start="0" data-duration="3">Olá</div></main></body></html>';
  await writeFile(entry, original); await writeFile(blockPath, block);
  const studio = await startStudio({ entry });
  const post = (path: string) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  try {
    const response = await post('/api/clips/host/duplicate');
    assert.equal(response.status, 200, await response.clone().text());
    const { id } = await response.json() as { id: string };
    const copySrc = loadComposition(await readFile(entry, 'utf8')).clips.find(clip => clip.id === id)?.src; assert.ok(copySrc);
    const copyPath = join(dir, copySrc);
    await writeFile(copyPath, block.replace('color:red', 'color:blue').replace('opacity:0.1', 'opacity:0.8').replace('opacity:0.2', 'opacity:0.9'));
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
      await frame.waitForFunction(() => document.querySelectorAll('.card').length === 2);
      const values = await frame.$$eval('.card', nodes => nodes.map(node => ({ color: getComputedStyle(node).color, frames: (node.getAnimations()[0]?.effect as KeyframeEffect | undefined)?.getKeyframes().map(frame => frame.opacity) })));
      assert.deepEqual(values, [{ color: 'rgb(255, 0, 0)', frames: ['0.1', '0.2'] }, { color: 'rgb(0, 0, 255)', frames: ['0.8', '0.9'] }]);
    } finally { await browser.close(); }
    assert.equal(await readFile(blockPath, 'utf8'), block);
    const denied = await post('/api/undo');
    assert.equal(denied.status, 409, 'alteração externa protege a cópia do desfazer');
    assert.match(await readFile(copyPath, 'utf8'), /color:blue/);
  } finally { await studio.close(); }
});

test("Studio incorpora folha local na cópia e preserva sua independência", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, 'ff-independent-linked-');
  await mkdir(join(dir, 'cards', 'css'), { recursive: true });
  const entry = join(dir, 'index.html'), blockPath = join(dir, 'cards', 'block.html'), cssPath = join(dir, 'cards', 'css', 'block.css');
  const root = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-src="cards/block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const block = '<html><head><link rel="stylesheet" href="css/block.css"></head><body><main data-composition-id="sub" data-duration="3"><div class="card" data-clip-id="card" data-start="0" data-duration="3">Olá</div></main></body></html>';
  const css = '.card{color:red;animation:pulse 5s linear;background-image:url(../img/a.png)}@keyframes pulse{from{opacity:0.1}to{opacity:0.2}}';
  await writeFile(entry, root); await writeFile(blockPath, block); await writeFile(cssPath, css);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(new URL('/api/clips/host/duplicate', studio.url), { method:'POST', headers:{'content-type':'application/json'}, body:'{}' });
    assert.equal(response.status, 200, await response.clone().text());
    const { id } = await response.json() as { id: string };
    const copySrc = loadComposition(await readFile(entry, 'utf8')).clips.find(clip => clip.id === id)?.src; assert.ok(copySrc);
    const copy = join(dir, copySrc), content = await readFile(copy, 'utf8');
    assert.match(content, /<style>/); assert.match(content, /url\(img\/a.png\)/); assert.doesNotMatch(content, /<link/);
    assert.equal(await readFile(blockPath, 'utf8'), block); assert.equal(await readFile(cssPath, 'utf8'), css);
    await writeFile(cssPath, css.replace('color:red', 'color:blue').replace('opacity:0.1', 'opacity:0.8').replace('opacity:0.2', 'opacity:0.9'));
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
      await frame.waitForFunction(() => document.querySelectorAll('.card').length === 2);
      const colors = await frame.$$eval('.card', nodes => nodes.map(node => getComputedStyle(node).color));
      assert.deepEqual(colors, ['rgb(0, 0, 255)', 'rgb(255, 0, 0)']);
    } finally { await browser.close(); }
  } finally { await studio.close(); }
});

test("duplicação recusa ciclo de importação CSS sem alterar o projeto", async t => {
  const dir = await tempDir(t, 'ff-independent-import-');
  const entry = join(dir, 'index.html'), blockPath = join(dir, 'block.html'), cssPath = join(dir, 'block.css');
  const root = '<main data-composition-id="root" data-duration="10"><div data-clip-id="host" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const block = '<link rel="stylesheet" href="block.css"><main data-composition-id="sub" data-duration="3"><div data-start="0" data-duration="3">Olá</div></main>';
  const css = '@import "block.css"; .card{color:red}';
  await writeFile(entry, root); await writeFile(blockPath, block); await writeFile(cssPath, css);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(new URL('/api/clips/host/duplicate', studio.url), { method:'POST', headers:{'content-type':'application/json'}, body:'{}' });
    assert.equal(response.status, 400);
    const error = await response.json() as { code:string; message:string };
    assert.equal(error.code, 'E_COPY_UNSUPPORTED'); assert.match(error.message, /ciclo de @import/);
    assert.equal(await readFile(entry, 'utf8'), root); assert.equal(await readFile(blockPath, 'utf8'), block); assert.equal(await readFile(cssPath, 'utf8'), css);
  } finally { await studio.close(); }
});

test("duplicação incorpora importações locais e preserva mídia e URLs", async t => {
  const dir = await tempDir(t, 'ff-independent-css-import-');
  await mkdir(join(dir, 'css', 'nested'), { recursive: true });
  const entry = join(dir, 'index.html'), blockPath = join(dir, 'block.html');
  const sheet = join(dir, 'css', 'base.css'), nested = join(dir, 'css', 'nested', 'theme.css');
  const root = '<main data-composition-id="root" data-duration="10"><div data-clip-id="host" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const block = '<link rel="stylesheet" href="css/base.css"><main data-composition-id="sub" data-duration="3"><div class="card" data-clip-id="item" data-start="0" data-duration="3">Olá</div></main>';
  const css = '@import "nested/theme.css" layer(theme) supports(display:grid) screen; .card{color:red}';
  const imported = '@layer detail{.card{background:url(img/fundo.png)}}';
  await writeFile(entry, root); await writeFile(blockPath, block); await writeFile(sheet, css); await writeFile(nested, imported);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(new URL('/api/clips/host/duplicate', studio.url), { method:'POST', headers:{'content-type':'application/json'}, body:'{}' });
    assert.equal(response.status, 200, await response.clone().text());
    const { id } = await response.json() as { id: string };
    const copySrc = loadComposition(await readFile(entry, 'utf8')).clips.find(clip => clip.id === id)?.src; assert.ok(copySrc);
    const copied = await readFile(join(dir, copySrc), 'utf8');
    assert.match(copied, /@supports \(display:grid\)/); assert.match(copied, /@media screen/); assert.match(copied, /@layer theme/); assert.match(copied, /@layer detail/); assert.match(copied, /url\(css\/nested\/img\/fundo.png\)/);
    assert.doesNotMatch(copied, /@import/);
    assert.equal(await readFile(blockPath, 'utf8'), block); assert.equal(await readFile(sheet, 'utf8'), css); assert.equal(await readFile(nested, 'utf8'), imported);
  } finally { await studio.close(); }
});

test("duplicação incorpora @import de uma folha inline", async t => {
  const dir = await tempDir(t, 'ff-independent-inline-import-');
  await mkdir(join(dir, 'css'));
  const entry = join(dir, 'index.html'), blockPath = join(dir, 'block.html'), sheet = join(dir, 'css', 'theme.css');
  const root = '<main data-composition-id="root" data-duration="10"><div data-clip-id="host" data-composition-src="block.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div></main>';
  const block = '<style>@import "css/theme.css"; .card{color:red}</style><main data-composition-id="sub" data-duration="3"><div class="card" data-clip-id="item" data-start="0" data-duration="3">Olá</div></main>';
  const css = '.card{background:url(img/fundo.png)}';
  await writeFile(entry, root); await writeFile(blockPath, block); await writeFile(sheet, css);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(new URL('/api/clips/host/duplicate', studio.url), { method:'POST', headers:{'content-type':'application/json'}, body:'{}' });
    assert.equal(response.status, 200, await response.clone().text());
    const { id } = await response.json() as { id:string };
    const copySrc = loadComposition(await readFile(entry, 'utf8')).clips.find(clip => clip.id === id)?.src; assert.ok(copySrc);
    const copied = await readFile(join(dir, copySrc), 'utf8');
    assert.doesNotMatch(copied, /@import/); assert.match(copied, /url\(css\/img\/fundo.png\)/);
    assert.equal(await readFile(blockPath, 'utf8'), block); assert.equal(await readFile(sheet, 'utf8'), css);
  } finally { await studio.close(); }
});

test("cópia rejeita folha alterada entre leituras", async t => {
  const dir = await tempDir(t, 'ff-independent-changing-css-');
  const html = '<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="a.css"><main data-composition-id="sub" data-duration="1"></main>';
  let reads = 0;
  await assert.rejects(() => inlineCopyStyles(dir, join(dir, 'block.html'), html, async () => ++reads === 1 ? '.x{color:red}' : '.x{color:blue}'), /mudou durante a cópia/);
});

test("Studio duplica bloco pela timeline e desfaz/refaz pela interface", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-independent-ui-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html");
  const original = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-id="sub" data-composition-src="block.html" data-start="0" data-duration="3"></div></main>';
  const block = '<main data-composition-id="sub" data-duration="3"><div data-clip-id="card" data-start="0" data-duration="3">Olá</div></main>';
  await writeFile(entry, original); await writeFile(blockPath, block);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('.clip-bar[data-clip-id="host"]');
    await page.click('.clip-bar[data-clip-id="host"]');
    const duplicated = page.waitForResponse(r => r.url().endsWith('/api/clips/host/duplicate') && r.request().method() === 'POST');
    await page.keyboard.down("Control"); await page.keyboard.press("KeyD"); await page.keyboard.up("Control");
    const response = await duplicated; assert.equal(response.status(), 200, await response.text());
    const result = await response.json() as { id: string };
    await page.waitForSelector(`.clip-bar[data-clip-id="${result.id}"]`);
    await page.waitForSelector('#undoButton:not([disabled])');
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
    await page.click('#undoButton'); assert.equal((await undo).status(), 200);
    await page.waitForFunction(id => !document.querySelector(`.clip-bar[data-clip-id="${id}"]`), {}, result.id);
    assert.equal(await readFile(entry, "utf8"), original);
    await page.waitForSelector('#redoButton:not([disabled])');
    const redo = page.waitForResponse(r => r.url().endsWith('/api/redo') && r.request().method() === 'POST');
    await page.click('#redoButton'); assert.equal((await redo).status(), 200);
    await page.waitForSelector(`.clip-bar[data-clip-id="${result.id}"]`);
    const copySrc = loadComposition(await readFile(entry, "utf8")).clips.find(c => c.id === result.id)?.src;
    assert.ok(copySrc);
    const copyFile = join(dir, copySrc);
    const layers = await (await fetch(new URL('/api/layers', studio.url))).json() as { layers: Array<{ id: string; clipId: string; sourceId: string }> };
    const layer = layers.layers.find(item => item.clipId === "card" && item.sourceId === createHash("sha256").update(copyFile).digest("hex"));
    assert.ok(layer);
    await page.click('#layersButton');
    await page.waitForFunction(id => Array.from(document.querySelectorAll<HTMLOptionElement>('#layerPicker option')).some(option => option.value === id), {}, layer.id);
    await page.select('#layerPicker', layer.id);
    await page.waitForSelector('#layerTextFields textarea');
    await page.$eval('#layerTextFields textarea', element => {
      (element as HTMLTextAreaElement).value = 'Cópia editada';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
    await page.click('#layerApply');
    const savedResponse = await saved; assert.equal(savedResponse.status(), 200, await savedResponse.text());
    assert.match(await readFile(copyFile, 'utf8'), /Cópia editada/);
    assert.equal(await readFile(blockPath, "utf8"), block);
    await page.waitForSelector('#undoButton:not([disabled])');
    const undoEdit = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
    await page.click('#undoButton'); assert.equal((await undoEdit).status(), 200);
    assert.equal(await readFile(copyFile, 'utf8'), block);
    await page.waitForSelector('#redoButton:not([disabled])');
    const redoEdit = page.waitForResponse(r => r.url().endsWith('/api/redo') && r.request().method() === 'POST');
    await page.click('#redoButton'); assert.equal((await redoEdit).status(), 200);
    assert.match(await readFile(copyFile, 'utf8'), /Cópia editada/);
    assert.equal(await readFile(blockPath, 'utf8'), block);
  } finally { await browser.close(); await studio.close(); }
});
