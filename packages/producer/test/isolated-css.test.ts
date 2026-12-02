import { test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { isolateBlockCss, isolateBlockCssBundle, relocateStylesheetUrls } from "../src/isolated-css.ts";
import { compileComposition } from "../src/compile.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

test("CSS isolado renomeia keyframes e recusa dependências globais ambíguas", () => {
  const out = isolateBlockCss('.card{animation:spin 2s linear}@keyframes spin{from{opacity:0}to{opacity:1}}', 'copy-1');
  assert.match(out, /@scope/);
  assert.match(out, /animation:ff-copy-1-spin/);
  assert.match(out, /@keyframes ff-copy-1-spin/);
  for (const css of ['@import "a.css";', ':root{color:red}', 'body .card{color:red}', '.card{animation:var(--motion)}', '@font-face{font-family:sans-serif;src:url(x)}']) {
    assert.throws(() => isolateBlockCss(css, 'copy-1'));
  }
});

test("fontes incorporadas recebem nomes exclusivos, inclusive em estilos inline", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const first = isolateBlockCssBundle(['@font-face{font-family:"My Font";src:local("Arial")} .card{font-family:"My Font",sans-serif}'], [], 'font-a');
  const second = isolateBlockCssBundle(['@font-face{font-family:"My Font";src:local("Arial")}'], ['font:italic 700 12px/1.5 "My Font",sans-serif'], 'font-b');
  const shorthand = isolateBlockCssBundle(['@font-face{font-family:Demo Font;src:local(Arial)} .card{font:italic 700 12px/1.5 Demo Font,serif}'], ['font:12px Demo Font'], 'font-c');
  assert.match(shorthand.sheets[0]!, /font:italic 700 12px\/1\.5 ff-font-c-font-[a-f0-9]+,serif/);
  assert.match(shorthand.inlineStyles[0]!, /font:12px ff-font-c-font-/);
  assert.throws(() => isolateBlockCssBundle(['@font-face{font-family:Demo;src:local(Arial)} .card{font:var(--font)}'], [], 'font-a'), /dinâmica/);
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setContent(`<style>${first.sheets[0]}${second.sheets[0]}</style><div data-ff-css-scope="font-a"><span class="card">A</span></div><div data-ff-css-scope="font-b"><span class="card" style='${second.inlineStyles[0]}'>B</span></div>`);
    const families = await page.$$eval('.card', nodes => nodes.map(node => getComputedStyle(node).fontFamily));
    assert.match(families[0]!, /ff-font-a-font-/);
    assert.match(families[1]!, /ff-font-b-font-/);
    assert.notEqual(families[0], families[1]);
    const inline = await page.$eval('[data-ff-css-scope="font-b"] .card', node => ({ size: getComputedStyle(node).fontSize, weight: getComputedStyle(node).fontWeight, style: getComputedStyle(node).fontStyle, lineHeight: getComputedStyle(node).lineHeight }));
    assert.deepEqual(inline, { size: '12px', weight: '700', style: 'italic', lineHeight: '18px' });
    const registered = await page.evaluate(() => { const names: string[] = []; document.fonts.forEach(font => names.push(font.family)); return names; });
    assert.ok(registered.some(name => name.startsWith('ff-font-a-font-')));
    assert.ok(registered.some(name => name.startsWith('ff-font-b-font-')));
  } finally { await browser.close(); }
});

test("compilador isola CSS e animações de subcomposições marcadas", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-isolated-css-compile-");
  const block = (color: string, from: number, to: number) => `<html><head><style>.card{color:${color}}@keyframes pulse{from{opacity:${from}}to{opacity:${to}}}</style></head><body><main data-composition-id="sub" data-duration="3"><div class="card" data-clip-id="item" data-start="0" data-duration="3" style="animation:pulse 5s linear">texto</div></main></body></html>`;
  await writeFile(join(dir, "a.html"), block("red", 0.1, 0.2));
  await writeFile(join(dir, "b.html"), block("blue", 0.8, 0.9));
  const entry = '<main data-composition-id="root" data-duration="8"><div data-clip-id="a" data-composition-src="a.html" data-ff-isolate-css="true" data-start="0" data-duration="3"></div><div data-clip-id="b" data-composition-src="b.html" data-ff-isolate-css="true" data-ff-independent-scope="true" data-start="3" data-duration="3"></div></main>';
  const compiled = await compileComposition({ entryDir: dir, entryHtml: entry });
  assert.equal(compiled.composition.ok, true, JSON.stringify(compiled.composition.diagnostics));
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setContent(compiled.html);
    const values = await page.$$eval('.card', nodes => nodes.map(node => ({ color: getComputedStyle(node).color, frames: (node.getAnimations()[0]?.effect as KeyframeEffect | undefined)?.getKeyframes().map(frame => frame.opacity) })));
    assert.deepEqual(values, [{ color: 'rgb(255, 0, 0)', frames: ['0.1', '0.2'] }, { color: 'rgb(0, 0, 255)', frames: ['0.8', '0.9'] }]);
  } finally { await browser.close(); }
  await writeFile(join(dir, "b.html"), '<link rel="stylesheet" href="https://example.com/other.css"><main data-composition-id="sub" data-duration="3"></main>');
  await assert.rejects(() => compileComposition({ entryDir: dir, entryHtml: entry }), /folha externa/);
});

test("compilador incorpora CSS local isolado com recursos relativos à própria folha", async t => {
  const dir = await tempDir(t, "ff-css-linked-");
  await mkdir(join(dir, "cards", "css"), { recursive: true });
  await writeFile(join(dir, "cards", "css", "block.css"), '.card{background:url(../img/a.png);animation:pulse 2s}@keyframes pulse{from{opacity:0}to{opacity:1}}');
  await writeFile(join(dir, "cards", "block.html"), '<html><head><link rel="stylesheet" href="css/block.css" media="screen"></head><body><main data-composition-id="sub" data-duration="2"><div class="card" data-clip-id="x" data-start="0" data-duration="2"></div></main></body></html>');
  const entryHtml = '<main data-composition-id="root" data-duration="3"><div data-clip-id="host" data-composition-src="cards/block.html" data-ff-isolate-css="true" data-start="0" data-duration="2"></div></main>';
  const compiled = await compileComposition({ entryDir: dir, entryHtml });
  assert.equal(compiled.composition.ok, true, JSON.stringify(compiled.composition.diagnostics));
  assert.match(compiled.html, /<style media="screen">/);
  assert.match(compiled.html, /url\(cards\/img\/a.png\)/);
  assert.match(compiled.html, /@keyframes ff-instance-0-pulse/);
  assert.doesNotMatch(compiled.html, /href="css\/block.css"/);
  await writeFile(join(dir, "cards", "block.html"), '<link rel="stylesheet" href="../../outside.css"><main data-composition-id="sub" data-duration="2"></main>');
  await assert.rejects(() => compileComposition({ entryDir: dir, entryHtml }), /fora da composição/);
  const outside = await tempDir(t, "ff-css-outside-");
  await writeFile(join(outside, "external.css"), '.x{color:red}');
  try { await symlink(join(outside, "external.css"), join(dir, "cards", "alias.css"), "file"); }
  catch (error) { if (["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) { t.diagnostic("link simbólico indisponível"); return; } throw error; }
  await writeFile(join(dir, "cards", "block.html"), '<link rel="stylesheet" href="alias.css"><main data-composition-id="sub" data-duration="2"></main>');
  await assert.rejects(() => compileComposition({ entryDir: dir, entryHtml }), /fora da composição/);
});

test("CSS em várias folhas e estilos inline compartilham as animações da instância", () => {
  const result = isolateBlockCssBundle(['.card{animation:spin 2s linear}', '@keyframes spin{from{opacity:0}to{opacity:1}}'], ['animation-name:spin; color:red', 'animation:spin 1s ease-in'], 'copy-2');
  assert.match(result.sheets[0]!, /animation:ff-copy-2-spin/);
  assert.match(result.sheets[1]!, /@keyframes ff-copy-2-spin/);
  assert.match(result.inlineStyles[0]!, /animation-name:ff-copy-2-spin/);
  assert.match(result.inlineStyles[1]!, /animation:ff-copy-2-spin/);
  assert.throws(() => isolateBlockCssBundle(['@keyframes spin{from{opacity:0}to{opacity:1}}'], ['animation:var(--motion)'], 'copy-2'));
});

test("folhas isoladas resolvem URLs em relação ao arquivo do bloco", () => {
  const result = isolateBlockCssBundle([
    '@font-face{font-family:Demo;src:url("fonts/a.woff2")} .a{background:url(../imagens/a.png)} .b{mask:url(#icone)} .c{background:url(https://example.com/a.png)} .d{background:url(?v=2)}',
  ], ['background:url(blocos/exemplo/local.png)'], 'urls', 'blocos/exemplo/index.html');
  assert.match(result.sheets[0]!, /url\(blocos\/exemplo\/fonts\/a\.woff2\)/);
  assert.match(result.sheets[0]!, /url\(blocos\/imagens\/a\.png\)/);
  assert.match(result.sheets[0]!, /url\(#icone\)/);
  assert.match(result.sheets[0]!, /url\(https:\/\/example\.com\/a\.png\)/);
  assert.match(result.sheets[0]!, /url\(blocos\/exemplo\/index\.html\?v=2\)/);
  assert.match(result.inlineStyles[0]!, /url\(blocos\/exemplo\/local\.png\)/);
});

test("incorporar folha preserva URLs em relação ao novo HTML", () => {
  const result = relocateStylesheetUrls('@font-face{font-family:Demo;src:url(../fonts/a.woff2)} .a{background:url(img/a.png?v=2#x)} .b{mask:url(#mark)}', 'cards/css/block.css', 'cards/copy.html');
  assert.match(result, /url\(fonts\/a\.woff2\)/);
  assert.match(result, /url\(css\/img\/a\.png\?v=2#x\)/);
  assert.match(result, /url\(#mark\)/);
  assert.throws(() => relocateStylesheetUrls('@import "other.css";', 'cards/a.css', 'cards/b.html'), /@import/);
});

test("dois CSS isolados não cruzam cores ou animações no navegador", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const first = isolateBlockCssBundle(['.card{color:red}', '@keyframes spin{from{opacity:0.1}to{opacity:0.2}}'], ['animation:spin 5s linear'], 'first');
    const second = isolateBlockCssBundle(['.card{color:blue}', '@keyframes spin{from{opacity:0.8}to{opacity:0.9}}'], ['animation:spin 5s linear'], 'second');
    await page.setContent(`<style>${first.sheets.join('')}${second.sheets.join('')}</style><div data-ff-css-scope="first"><span class="card" style="${first.inlineStyles[0]}">A</span></div><div data-ff-css-scope="second"><span class="card" style="${second.inlineStyles[0]}">B</span></div>`);
    const values = await page.$$eval('.card', elements => elements.map(el => ({ color: getComputedStyle(el).color, animation: getComputedStyle(el).animationName })));
    assert.deepEqual(values, [{ color: 'rgb(255, 0, 0)', animation: 'ff-first-spin' }, { color: 'rgb(0, 0, 255)', animation: 'ff-second-spin' }]);
    const frames = await page.$$eval('.card', elements => elements.map(el => (el.getAnimations()[0]?.effect as KeyframeEffect | undefined)?.getKeyframes().map(frame => frame.opacity)));
    assert.deepEqual(frames, [['0.1', '0.2'], ['0.8', '0.9']]);
  } finally { await browser.close(); }
});
