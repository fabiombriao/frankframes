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
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setContent(`<style>${isolateBlockCss(expanded, 'supports')}</style><div data-ff-css-scope="supports"><span class="card">Olá</span></div>`);
    const color = await page.$eval('.card', node => getComputedStyle(node).color);
    assert.equal(color, 'rgb(255, 0, 0)');
  } finally { await browser.close(); }
});

test("camadas de importação preservam ordem independente entre instâncias", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const first = await expandCssImports('@import "a.css" layer(base);@import "b.css" layer(theme);', 'main.css', 'index.html', async path => path === 'a.css' ? '.x{color:red}' : '.x{color:blue}');
  const second = await expandCssImports('@import "b.css" layer(theme);@import "a.css" layer(base);', 'main.css', 'index.html', async path => path === 'a.css' ? '.x{color:red}' : '.x{color:blue}');
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setContent(`<style>${isolateBlockCss(first, 'first')}${isolateBlockCss(second, 'second')}</style><div data-ff-css-scope="first"><span class="x">A</span></div><div data-ff-css-scope="second"><span class="x">B</span></div>`);
    assert.deepEqual(await page.$$eval('.x', nodes => nodes.map(node => getComputedStyle(node).color)), ['rgb(0, 0, 255)', 'rgb(255, 0, 0)']);
  } finally { await browser.close(); }
});

test("camadas aninhadas e pontuadas preservam a mesma prioridade", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const css = '@layer base{@layer one{.x{color:red}}@layer two{.x{color:blue}}}@layer base.one{.x{color:green}}';
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setContent(`<style>${css}</style><span class="x">A</span>`);
    const original = await page.$eval('.x', node => getComputedStyle(node).color);
    await page.setContent(`<style>${isolateBlockCss(css, 'nested')}</style><div data-ff-css-scope="nested"><span class="x">A</span></div>`);
    assert.equal(await page.$eval('.x', node => getComputedStyle(node).color), original);
    assert.equal(original, 'rgb(0, 0, 255)');
  } finally { await browser.close(); }
});

test("camada condicional segue a ordem nativa do Chrome", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    for (const condition of ['supports(display:invalid-value)', 'print']) {
      const css = `@import "a.css" layer(first) ${condition};@import "b.css" layer(second);@layer first{.x{color:red}}`;
      const expanded = await expandCssImports(css, 'main.css', 'index.html', async path => path === 'a.css' ? '.x{color:green}' : '.x{color:blue}');
      const native = `@import url("data:text/css,.x%7Bcolor:green%7D") layer(first) ${condition};@import url("data:text/css,.x%7Bcolor:blue%7D") layer(second);@layer first{.x{color:red}}`;
      await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(`<style>${native}</style><span class="x">A</span>`)}`, { waitUntil: 'networkidle0', timeout: 8_000 });
      const expected = await page.$eval('.x', node => getComputedStyle(node).color);
      await page.setContent(`<style>${isolateBlockCss(expanded, 'disabled')}</style><div data-ff-css-scope="disabled"><span class="x">A</span></div>`);
      assert.equal(await page.$eval('.x', node => getComputedStyle(node).color), expected, condition);
    }
  } finally { await browser.close(); }
});
