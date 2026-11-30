import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("separa fundo em subcomposição exclusiva e protege definição compartilhada", async t => {
  const dir = await tempDir(t, "ff-separate-sub-");
  const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
  const host = (id: string) => `<div data-clip-id="${id}" data-composition-id="sub" data-composition-src="sub.html" data-start="0" data-duration="5"></div>`;
  const root = (hosts: string) => `<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="5">${hosts}</main>`;
  const original = '<main data-composition-id="sub" data-duration="5"><div data-clip-id="card" data-start="0" data-duration="5" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255;color:#fff">Olá</div></main>';
  await writeFile(entry, root(host("a"))); await writeFile(sub, original);
  const studio = await startStudio({ entry });
  const post = (path: string, body: object) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const card = async () => {
    const payload = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; revision: string }> };
    const layer = payload.layers.find(item => item.clipId === "card"); assert.ok(layer); return layer;
  };
  try {
    const selected = await card();
    assert.equal((await post("/api/layers/separate-background", { id: selected.id, revision: selected.revision })).status, 200);
    assert.match(await readFile(sub, "utf8"), /data-ff-background/);
    assert.equal(await readFile(entry, "utf8"), root(host("a")));
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(sub, "utf8"), original);
    assert.equal((await post("/api/redo", {})).status, 200);
    assert.match(await readFile(sub, "utf8"), /data-ff-background/);
    assert.equal((await post("/api/undo", {})).status, 200);
    const stale = await card();
    const changed = original.replace("Olá", "Texto alterado");
    await writeFile(sub, changed);
    assert.equal((await post("/api/layers/separate-background", { id: stale.id, revision: stale.revision })).status, 409);
    assert.equal(await readFile(sub, "utf8"), changed);
    await writeFile(sub, original);
    await writeFile(entry, root(host("a") + host("b")));
    const shared = await card();
    const denied = await post("/api/layers/separate-background", { id: shared.id, revision: shared.revision });
    assert.equal(denied.status, 400);
    assert.equal((await denied.json() as { code: string }).code, "E_LAYER_SHARED");
    assert.equal(await readFile(sub, "utf8"), original);
  } finally { await studio.close(); }
});

test("duplica camada estática apenas em subcomposição exclusiva", async t => {
  const dir = await tempDir(t, "ff-duplicate-sub-");
  const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
  const host = (id: string) => `<div data-clip-id="${id}" data-composition-id="sub" data-composition-src="sub.html" data-start="0" data-duration="5"></div>`;
  const root = (hosts: string) => `<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="5">${hosts}</main>`;
  const original = '<main data-composition-id="sub" data-duration="5"><div style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255">Olá</div></main>';
  await writeFile(entry, root(host("a"))); await writeFile(sub, original);
  const studio = await startStudio({ entry });
  const post = (path: string, body: object) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const layer = async () => {
    const payload = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; label: string; revision: string }> };
    const found = payload.layers.find(item => item.label === "Olá"); assert.ok(found); return found;
  };
  try {
    const selected = await layer();
    assert.equal((await post("/api/layers/duplicate", { id: selected.id, revision: selected.revision })).status, 200);
    assert.equal((await readFile(sub, "utf8")).match(/Olá/g)?.length, 2);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(sub, "utf8"), original);
    await writeFile(entry, root(host("a") + host("b")));
    const shared = await layer();
    const denied = await post("/api/layers/duplicate", { id: shared.id, revision: shared.revision });
    assert.equal(denied.status, 400);
    assert.equal((await denied.json() as { code: string }).code, "E_LAYER_SHARED");
    assert.equal(await readFile(sub, "utf8"), original);
  } finally { await studio.close(); }
});

test("separação de fundo valida revisão, recusa CSS incompatível e desfaz", async (t) => {
  const dir = await tempDir(t, "ff-separate-api-");
  const entry = join(dir, "index.html");
  const original = '<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="card" data-start="0" data-duration="5" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255;color:#fff">Olá</div></main>';
  await writeFile(entry, original);
  const studio = await startStudio({ entry });
  const post = (path: string, body: object) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const payload = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; revision: string }> };
    const layer = payload.layers.find((item) => item.clipId === "card"); assert.ok(layer);
    assert.equal((await post("/api/layers/separate-background", { id: layer.id, revision: "antiga" })).status, 409);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal((await post("/api/layers/separate-background", { id: layer.id, revision: layer.revision })).status, 200);
    assert.match(await readFile(entry, "utf8"), /data-ff-background/);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
    const unsupported = original.replace("</main>", "</main><style>.x{color:red}</style>");
    await writeFile(entry, unsupported);
    const updated = await (await fetch(new URL("/api/layers", studio.url))).json() as typeof payload;
    const current = updated.layers.find((item) => item.clipId === "card"); assert.ok(current);
    const denied = await post("/api/layers/separate-background", { id: current.id, revision: current.revision });
    assert.equal(denied.status, 400);
    assert.equal((await denied.json() as { code: string }).code, "E_BACKGROUND_UNSUPPORTED");
    assert.equal(await readFile(entry, "utf8"), unsupported);
  } finally { await studio.close(); }
});

test("Studio seleciona fundo separado em subcomposição exclusiva", { timeout: 30_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-separate-sub-ui-"); const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
  await writeFile(entry, '<!doctype html><html><head></head><body><main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="host" data-composition-id="sub" data-composition-src="sub.html" data-start="0" data-duration="5"></div></main></body></html>');
  await writeFile(sub, '<main data-composition-id="sub" data-duration="5"><div data-clip-id="card" data-start="0" data-duration="5" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255;color:#fff">Olá</div></main>');
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); await page.goto(studio.url); await page.click("#layersButton");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(e => e.textContent?.includes("card")));
    const id = await page.$$eval("#layerPicker option", items => (items.find(e => e.textContent?.includes("card")) as HTMLOptionElement).value);
    await page.select("#layerPicker", id);
    const response = page.waitForResponse(r => r.url().endsWith("/api/layers/separate-background"));
    await page.click("#layerSeparateBackground"); assert.equal((await response).status(), 200);
    const expected = id.replace(/\d+$/, n => String(Number(n) + 1));
    await page.waitForFunction(value => (document.querySelector("#layerPicker") as HTMLSelectElement).value === value, { timeout: 5000 }, expected);
    const frame = await (await page.waitForSelector("#player"))!.contentFrame(); assert.ok(frame);
    await frame.waitForSelector(`[data-ff-background][data-ff-studio-layer="${expected}"]`);
    await page.$eval('[data-layer-property="background-color"]', el => {
      (el as HTMLInputElement).value = "#648b24";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
    await page.click("#layerApply"); assert.equal((await save).status(), 200);
    await frame.waitForFunction(() => getComputedStyle(document.querySelector("[data-ff-background]")!).backgroundColor === "rgb(100, 139, 36)");
    assert.equal(await frame.$eval('[data-clip-id="card"]', el => el.textContent), "Olá");
    assert.match(await readFile(sub, "utf8"), /#648b24/i);
    await page.reload();
    const reopened = await (await page.waitForSelector("#player"))!.contentFrame(); assert.ok(reopened);
    await reopened.waitForFunction(() => {
      const background = document.querySelector("[data-ff-background]");
      return !!background && getComputedStyle(background).backgroundColor === "rgb(100, 139, 36)" && document.querySelector('[data-clip-id="card"]')?.textContent === "Olá";
    });
  } finally { await browser.close(); await studio.close(); }
});

test("Studio separa fundo RGBA simples e permite desfazer", { timeout: 30_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-separate-ui-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><html><head></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="card" data-start="0" data-duration="5" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:rgba(15,27,45,0.92);color:#fff">Olá <strong>mundo</strong></div></main></body></html>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage();
    await page.goto(studio.url);
    await page.click("#layersButton");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((e) => e.textContent?.includes("card")));
    const id = await page.$$eval("#layerPicker option", (items) => (items.find((e) => e.textContent?.includes("card")) as HTMLOptionElement).value);
    await page.select("#layerPicker", id);
    const response = page.waitForResponse((r) => r.url().endsWith("/api/layers/separate-background"));
    await page.click("#layerSeparateBackground");
    assert.equal((await response).status(), 200);
    await page.waitForFunction(() => (document.querySelector("#layerPicker") as HTMLSelectElement).selectedOptions[0]?.textContent?.includes("div"));
    assert.match(await readFile(entry, "utf8"), /data-ff-background/);
    await page.waitForSelector("#undoButton:not([disabled])");
    const undo = page.waitForResponse((r) => r.url().endsWith("/api/undo"));
    await page.click("#undoButton");
    assert.equal((await undo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), source);
    const redo = page.waitForResponse((r) => r.url().endsWith("/api/redo"));
    await page.click("#redoButton");
    assert.equal((await redo).status(), 200);
    assert.match(await readFile(entry, "utf8"), /data-ff-background/);
    await page.reload();
    const frame = await (await page.waitForSelector('#player'))!.contentFrame();
    assert.ok(frame);
    await frame.waitForSelector('[data-ff-background]');
    assert.equal(await frame.$eval('strong', el => el.textContent), 'mundo');
  } finally { await browser.close(); await studio.close(); }
});


for (const variant of ["simples", "folha"]) test(`Studio arrasta fundo de card CSS ${variant} sem mover filhos ou irmão`, { timeout: 30000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-card-drag-"); const entry = join(dir, "index.html");
  const paintCss = variant === "folha" ? 'background:rgba(15,27,45,.92);border:1px solid rgba(242,198,110,.30);border-radius:14px;box-shadow:inset 5px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42)' : 'z-index:0;background-color:#de4255;border:2px solid #112233;border-radius:12px;box-shadow:2px 3px 4px #000000';
  const classes = variant === "folha" ? 'card cost' : 'card';
  const source = `<!doctype html><html><head><style>.card{position:absolute;left:20px;top:30px;width:150px;height:70px;${paintCss};color:#ffffff}.cost{box-shadow:inset 8px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42)}.sibling{position:absolute;left:250px;top:30px}</style></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div class="${classes}" data-clip-id="card" data-start="0" data-duration="5"><span>Gestão</span></div><div class="sibling">irmão</div></main></body></html>`;
  await writeFile(entry, source); const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(4000); await page.goto(studio.url); await page.click('#layersButton');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(e => e.textContent?.includes('card')));
    const id = await page.$$eval('#layerPicker option', es => (es.find(e => e.textContent?.includes('card')) as HTMLOptionElement).value); await page.select('#layerPicker', id);
    const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame); await frame.waitForSelector('.card');
    const screenshot = async () => Buffer.from(await (await frame.$('.card'))!.screenshot());
    const originalPixels = await screenshot();
    const sep = page.waitForResponse(r => r.url().endsWith('/api/layers/separate-background')); await page.click('#layerSeparateBackground'); assert.equal((await sep).status(), 200);
    await frame.waitForSelector('[data-ff-background]');
    assert.deepEqual(await screenshot(), originalPixels);
    const boxes = () => frame.$$eval('.card span,.sibling,[data-ff-background]', es => es.map(e => { const r = e.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; }));
    const before = await boxes(); const overlay = await (await page.$('#layerOverlay'))!.boundingBox(); assert.ok(overlay);
    const pending = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST', { timeout: 5000 });
    await page.mouse.move(overlay.x + 140 * overlay.width / 640, overlay.y + 85 * overlay.height / 360); await page.mouse.down(); await page.mouse.move(overlay.x + 160 * overlay.width / 640, overlay.y + 95 * overlay.height / 360, { steps: 4 }); await page.mouse.up(); assert.equal((await pending).status(), 200);
    await frame.waitForFunction(x => document.querySelector('[data-ff-background]')!.getBoundingClientRect().x > x + 5, {}, before[0]![0]!);
    const after = await boxes(); assert.deepEqual(after.slice(1), before.slice(1));
    assert.notDeepEqual(await screenshot(), originalPixels);
    const paint = await frame.$eval('[data-ff-background]', el => [getComputedStyle(el).borderTopStyle, getComputedStyle(el).boxShadow, getComputedStyle(el.parentElement!).boxShadow]);
    assert.equal(paint[0], 'solid'); assert.notEqual(paint[1], 'none'); assert.equal(paint[2], 'none');
    const handle = await page.$('[data-corner="se"]'); assert.ok(handle); const handleBox = await handle.boundingBox(); assert.ok(handleBox);
    const resize = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2); await page.mouse.down(); await page.mouse.move(handleBox.x + handleBox.width / 2 + 20, handleBox.y + handleBox.height / 2 + 10, { steps: 4 }); await page.mouse.up(); assert.equal((await resize).status(), 200);
    await frame.waitForFunction(width => document.querySelector('[data-ff-background]')!.getBoundingClientRect().width > width + 5, {}, after[0]![2]!);
    const resized = await boxes(); assert.deepEqual(resized.slice(1), before.slice(1));
    for (let i = 0; i < 2; i++) { const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); }
    await frame.waitForFunction(x => Math.abs(document.querySelector('[data-ff-background]')!.getBoundingClientRect().x - x) < 0.1, {}, before[0]![0]!);
    for (let i = 0; i < 2; i++) { const redo = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await redo).status(), 200); }
    await page.reload(); const reopened = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(reopened); await reopened.waitForSelector('[data-ff-background]');
    const reopenedBox = await reopened.$eval('[data-ff-background]', e => { const r = e.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; }); assert.deepEqual(reopenedBox, resized[0]);
    if (variant === 'folha') {
      await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(e => e.textContent?.includes('Fundo')));
      const backgroundId = await page.$$eval('#layerPicker option', es => (es.find(e => e.textContent?.includes('Fundo')) as HTMLOptionElement).value);
      await page.select('#layerPicker', backgroundId);
      await page.$eval('[data-layer-property="background-color"]', el => { (el as HTMLInputElement).value = '#cc4455'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.$eval('[data-layer-property="opacity"]', el => { (el as HTMLInputElement).value = '0.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      const saved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerApply'); assert.equal((await saved).status(), 200);
      await reopened.waitForFunction(() => { const css = getComputedStyle(document.querySelector('[data-ff-background]')!); return css.backgroundColor === 'rgb(204, 68, 85)' && css.opacity === '0.5'; });
      assert.deepEqual(await reopened.$$eval('.card span,.sibling', es => es.map(e => { const r=e.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; })), before.slice(1));
      await page.reload(); const again = (await (await page.waitForSelector('#player'))!.contentFrame())!;
      await again.waitForSelector('[data-ff-background]');
      assert.deepEqual(await again.$eval('[data-ff-background]', e => [getComputedStyle(e).backgroundColor, getComputedStyle(e).opacity]), ['rgb(204, 68, 85)', '0.5']);
    }
  } finally { await browser.close(); await studio.close(); }
});

test("Studio preserva card com gradiente e animação ao separar, desfazer e reabrir", { timeout: 30000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-gradient-"); const entry = join(dir, "index.html");
  const source = `<!doctype html><style>@keyframes slide{from{transform:translateX(0px)}to{transform:translateX(20px)}}.card{position:absolute;z-index:0;left:20px;top:30px;width:150px;height:70px;background:linear-gradient(90deg,#ff0000,#0000ff);border:2px solid #112233;opacity:0.8;animation:slide 2s linear paused;color:#ffffff}</style><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div class="card" data-clip-id="card" data-start="0" data-duration="5"><span>Texto</span></div></main>`;
  await writeFile(entry, source); const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); await page.goto(studio.url); await page.click('#layersButton');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(e => e.textContent?.includes('card')));
    const id = await page.$$eval('#layerPicker option', es => (es.find(e => e.textContent?.includes('card')) as HTMLOptionElement).value); await page.select('#layerPicker', id);
    const frame = (await (await page.waitForSelector('#player'))!.contentFrame())!; await frame.waitForSelector('.card');
    const state = async () => frame.$eval('.card span', e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    const sample = async () => {
      const preview = await browser.newPage();
      try {
        await preview.setViewport({ width: 640, height: 360 });
        await preview.goto(new URL('/preview', studio.url).href, { waitUntil: 'load' });
        await preview.waitForSelector('.card');
        const samples = [];
        for (const time of [0, 1000, 1800, 1900]) {
          await preview.evaluate(async ms => { const ff = (window as any).__ff; ff.stopLive(); ff.seek(ms); await ff.settle(); }, time);
          const geometry = await preview.$eval('.card', e => { const rect = (el: Element) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }; return { clock: e.getAnimations()[0]!.currentTime, virtual: (window as any).__ff.now(), card: rect(e), box: rect(e.querySelector('span')!) }; });
          const png = Buffer.from(await (await preview.$('.card'))!.screenshot()).toString('base64');
          const pixels = Buffer.from(await preview.evaluate(async data => { const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height; const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); return Array.from(context.getImageData(0, 0, image.width, image.height).data); }, png));
          assert.equal(geometry.clock, time); assert.equal(geometry.virtual, time); samples.push({ pixels, ...geometry });
        }
        return samples;
      } finally { await preview.close(); }
    };
    const beforeSamples = await sample(); assert.notDeepEqual(beforeSamples[0]!.box, beforeSamples[1]!.box);
    const sep = page.waitForResponse(r => r.url().endsWith('/api/layers/separate-background')); await page.click('#layerSeparateBackground'); assert.equal((await sep).status(), 200); await frame.waitForSelector('[data-ff-background]'); assert.deepEqual(await sample(), beforeSamples);
    await frame.$eval('.card', el => { el.getAnimations()[0]!.currentTime = 0; }); const before = await state();
    const overlay = await (await page.$('#layerOverlay'))!.boundingBox(); assert.ok(overlay);
    const move = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
    await page.mouse.move(overlay.x + 140 * overlay.width / 640, overlay.y + 85 * overlay.height / 360); await page.mouse.down(); await page.mouse.move(overlay.x + 160 * overlay.width / 640, overlay.y + 95 * overlay.height / 360, { steps: 4 }); await page.mouse.up(); assert.equal((await move).status(), 200);
    await frame.waitForFunction(() => { const r = document.querySelector('[data-ff-background]')!.getBoundingClientRect(); return r.x > 25; });
    assert.deepEqual(await state(), before);
    const moved = await frame.$eval('[data-ff-background]', el => el.getAttribute('style'));
    const undoMove = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undoMove).status(), 200);
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); assert.equal(await readFile(entry, 'utf8'), source);
    const redo = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await redo).status(), 200);
    const redoMove = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await redoMove).status(), 200); await page.reload();
    const reopened = (await (await page.waitForSelector('#player'))!.contentFrame())!; await reopened.waitForSelector('[data-ff-background]'); assert.equal(await reopened.$eval('.card span', e => e.textContent), 'Texto'); assert.equal(await reopened.$eval('[data-ff-background]', e => (e as HTMLElement).style.cssText), moved);
  } finally { await browser.close(); await studio.close(); }
});
