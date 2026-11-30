import { test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { isolateBlockCss } from "../src/isolated-css.ts";

test("CSS isolado renomeia keyframes e recusa dependências globais ambíguas", () => {
  const out = isolateBlockCss('.card{animation:spin 2s linear}@keyframes spin{from{opacity:0}to{opacity:1}}', 'copy-1');
  assert.match(out, /@scope/);
  assert.match(out, /animation:ff-copy-1-spin/);
  assert.match(out, /@keyframes ff-copy-1-spin/);
  for (const css of ['@import "a.css";', ':root{color:red}', 'body .card{color:red}', '.card{animation:var(--motion)}', '@font-face{font-family:x;src:url(x)}']) {
    assert.throws(() => isolateBlockCss(css, 'copy-1'));
  }
});

test("dois CSS isolados não cruzam cores ou animações no navegador", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    const first = isolateBlockCss('.card{color:red;animation:spin 5s linear}@keyframes spin{from{opacity:0.1}to{opacity:0.2}}', 'first');
    const second = isolateBlockCss('.card{color:blue;animation:spin 5s linear}@keyframes spin{from{opacity:0.8}to{opacity:0.9}}', 'second');
    await page.setContent(`<style>${first}${second}</style><div data-ff-css-scope="first"><span class="card">A</span></div><div data-ff-css-scope="second"><span class="card">B</span></div>`);
    const values = await page.$$eval('.card', elements => elements.map(el => ({ color: getComputedStyle(el).color, animation: getComputedStyle(el).animationName })));
    assert.deepEqual(values, [{ color: 'rgb(255, 0, 0)', animation: 'ff-first-spin' }, { color: 'rgb(0, 0, 255)', animation: 'ff-second-spin' }]);
    const frames = await page.$$eval('.card', elements => elements.map(el => (el.getAnimations()[0]?.effect as KeyframeEffect | undefined)?.getKeyframes().map(frame => frame.opacity)));
    assert.deepEqual(frames, [['0.1', '0.2'], ['0.8', '0.9']]);
  } finally { await browser.close(); }
});
