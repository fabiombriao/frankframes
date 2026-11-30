import { test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { isolateBlockCss, isolateBlockCssBundle } from "../src/isolated-css.ts";

test("CSS isolado renomeia keyframes e recusa dependências globais ambíguas", () => {
  const out = isolateBlockCss('.card{animation:spin 2s linear}@keyframes spin{from{opacity:0}to{opacity:1}}', 'copy-1');
  assert.match(out, /@scope/);
  assert.match(out, /animation:ff-copy-1-spin/);
  assert.match(out, /@keyframes ff-copy-1-spin/);
  for (const css of ['@import "a.css";', ':root{color:red}', 'body .card{color:red}', '.card{animation:var(--motion)}', '@font-face{font-family:x;src:url(x)}']) {
    assert.throws(() => isolateBlockCss(css, 'copy-1'));
  }
});

test("CSS em várias folhas e estilos inline compartilham as animações da instância", () => {
  const result = isolateBlockCssBundle(['.card{animation:spin 2s linear}', '@keyframes spin{from{opacity:0}to{opacity:1}}'], ['animation-name:spin; color:red', 'animation:spin 1s ease-in'], 'copy-2');
  assert.match(result.sheets[0]!, /animation:ff-copy-2-spin/);
  assert.match(result.sheets[1]!, /@keyframes ff-copy-2-spin/);
  assert.match(result.inlineStyles[0]!, /animation-name:ff-copy-2-spin/);
  assert.match(result.inlineStyles[1]!, /animation:ff-copy-2-spin/);
  assert.throws(() => isolateBlockCssBundle(['@keyframes spin{from{opacity:0}to{opacity:1}}'], ['animation:var(--motion)'], 'copy-2'));
});

test("dois CSS isolados não cruzam cores ou animações no navegador", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    const first = isolateBlockCssBundle(['.card{color:red}', '@keyframes spin{from{opacity:0.1}to{opacity:0.2}}'], ['animation:spin 5s linear'], 'first');
    const second = isolateBlockCssBundle(['.card{color:blue}', '@keyframes spin{from{opacity:0.8}to{opacity:0.9}}'], ['animation:spin 5s linear'], 'second');
    await page.setContent(`<style>${first.sheets.join('')}${second.sheets.join('')}</style><div data-ff-css-scope="first"><span class="card" style="${first.inlineStyles[0]}">A</span></div><div data-ff-css-scope="second"><span class="card" style="${second.inlineStyles[0]}">B</span></div>`);
    const values = await page.$$eval('.card', elements => elements.map(el => ({ color: getComputedStyle(el).color, animation: getComputedStyle(el).animationName })));
    assert.deepEqual(values, [{ color: 'rgb(255, 0, 0)', animation: 'ff-first-spin' }, { color: 'rgb(0, 0, 255)', animation: 'ff-second-spin' }]);
    const frames = await page.$$eval('.card', elements => elements.map(el => (el.getAnimations()[0]?.effect as KeyframeEffect | undefined)?.getKeyframes().map(frame => frame.opacity)));
    assert.deepEqual(frames, [['0.1', '0.2'], ['0.8', '0.9']]);
  } finally { await browser.close(); }
});
