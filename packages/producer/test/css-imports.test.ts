import { test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { expandCssImports } from "../src/css-imports.ts";
import { isolateBlockCss } from "../src/isolated-css.ts";

test("importações supports e mídia preservam condições no Chrome", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const files = new Map([['css/good.css', '.card{color:red}'], ['css/bad.css', '.card{color:blue}'], ['css/print.css', '.card{color:green}']]);
  const css = '@import "good.css" supports(display:grid) screen;@import "bad.css" supports(display:invalid-value);@import "print.css" supports(display:flex) print;';
  const expanded = await expandCssImports(css, 'css/main.css', 'index.html', async path => { const value = files.get(path); if (!value) throw new Error('ausente'); return value; });
  assert.match(expanded, /@supports \(display:grid\)/);
  assert.match(expanded, /@media screen/);
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>${isolateBlockCss(expanded, 'supports')}</style><div data-ff-css-scope="supports"><span class="card">Olá</span></div>`);
    const color = await page.$eval('.card', node => getComputedStyle(node).color);
    assert.equal(color, 'rgb(255, 0, 0)');
  } finally { await browser.close(); }
});

test("importações com camadas continuam recusadas", async () => {
  await assert.rejects(() => expandCssImports('@import "a.css" layer(theme);', 'main.css', 'index.html', async () => '.x{color:red}'), /opções de @import/);
});
