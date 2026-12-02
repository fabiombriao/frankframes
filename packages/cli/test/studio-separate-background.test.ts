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
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#layersButton");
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
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.click("#layersButton");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((e) => e.textContent?.includes("card")));
    const id = await page.$$eval("#layerPicker option", (items) => (items.find((e) => e.textContent?.includes("card")) as HTMLOptionElement).value);
    await page.select("#layerPicker", id);
    const response = page.waitForResponse((r) => r.url().endsWith("/api/layers/separate-background"));
    await page.click("#layerSeparateBackground");
    assert.equal((await response).status(), 200);
    await page.waitForFunction(() => (document.querySelector("#layerPicker") as HTMLSelectElement).selectedOptions[0]?.textContent?.includes("Fundo"));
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
    await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument?.querySelector('[data-ff-background]'));
    assert.equal(await frame.$eval('strong', el => el.textContent), 'mundo');
  } finally { await browser.close(); await studio.close(); }
});


for (const variant of ["simples", "folha", "vidro", "vidro-transladado", "vidro-opaco"]) test(`Studio arrasta fundo de card CSS ${variant} sem mover filhos ou irmão`, { timeout: 120000 }, async (t) => {
  // Aceite de gesto no Chrome: cinco variantes, cada uma com arrasto, resize, undo/redo e reload.
  // Sob carga, a prévia recarrega entre etapas e a suíte fica instável; rode com uma máquina ociosa.
  if (process.env.FRANKFRAMES_UI_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_UI_ACCEPTANCE=1 para o gesto completo no Chrome");
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-card-drag-"); const entry = join(dir, "index.html");
  const glass = variant.startsWith("vidro");
  const paintCss = glass ? `background:rgba(15,27,45,.6);border-radius:12px;backdrop-filter:blur(8px)${variant === "vidro-transladado" ? ";transform:translateX(5px)" : ""}${variant === "vidro-opaco" ? ";opacity:1" : ""}` : variant === "folha" ? 'background:rgba(15,27,45,.92);border:1px solid rgba(242,198,110,.30);border-radius:14px;box-shadow:inset 5px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42)' : 'z-index:0;background-color:#de4255;border:2px solid #112233;border-radius:12px;box-shadow:2px 3px 4px #000000';
  const classes = variant === "folha" || glass ? 'card cost' : 'card';
  const source = `<!doctype html><html><head><style>.card{position:absolute;left:20px;top:30px;width:150px;height:70px;${paintCss};color:#ffffff}.cost{box-shadow:inset 8px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42)}.sibling{position:absolute;left:250px;top:30px}</style></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div class="${classes}" data-clip-id="card" data-start="0" data-duration="5"><span>Gestão</span></div><div class="sibling">irmão</div></main></body></html>`;
  await writeFile(entry, source); const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  let stage = 'abrir e selecionar';
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); // Sob carga, o arrasto/redimensionamento e a resposta da API podem passar de 4 s.
    page.setDefaultTimeout(15000); await page.goto(studio.url); await page.click('#layersButton');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(e => e.textContent?.includes('card')));
    const id = await page.$$eval('#layerPicker option', es => (es.find(e => e.textContent?.includes('card')) as HTMLOptionElement).value); await page.select('#layerPicker', id);
    await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument?.querySelector('.card'));
    const screenshot = async () => {
      for (let attempt = 0; ; attempt++) {
        const frame = await (await page.waitForSelector('#player'))!.contentFrame();
        if (!frame) throw new Error('preview ausente');
        try { const card = await frame.$('.card'); if (!card) throw new Error('card ausente'); return Buffer.from(await card.screenshot()); }
        catch (error) { if (attempt >= 2) throw error; await new Promise(resolve => setTimeout(resolve, 150)); }
      }
    };
    const originalPixels = await screenshot();
    stage = 'separar'; const sep = page.waitForResponse(r => r.url().endsWith('/api/layers/separate-background')); await page.click('#layerSeparateBackground'); assert.equal((await sep).status(), 200);
    await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument?.querySelector('[data-ff-background]'));
    await page.waitForFunction(() => (document.querySelector('#layerPicker') as HTMLSelectElement)?.selectedOptions[0]?.textContent?.includes('Fundo') && !(document.querySelector('#layerOutline') as HTMLElement)?.hidden && !(document.querySelector('#layerPositionLock') as HTMLInputElement)?.disabled).catch(async error => {
      const state = await page.evaluate(() => ({ selection: (document.querySelector('#layerPicker') as HTMLSelectElement)?.selectedOptions[0]?.textContent, value: (document.querySelector('#layerPicker') as HTMLSelectElement)?.value, hidden: (document.querySelector('#layerOutline') as HTMLElement)?.hidden, options: Array.from(document.querySelectorAll('#layerPicker option'), item => item.textContent), diagnostics: document.querySelector('#layerDiagnostics')?.textContent }));
      throw new Error(`fundo não selecionado: ${JSON.stringify(state)}`, { cause: error });
    });
    if (!glass) assert.deepEqual(await screenshot(), originalPixels);
    // A separação é gravada de forma assíncrona; o gesto não pode começar com salvamento pendente.
    await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement)?.disabled &&
      !(document.querySelector('#layerPanel') as HTMLElement)?.hasAttribute('aria-busy'));
    // O evento de mudança pode recarregar a prévia depois da separação; espere o estado ocioso.
    await page.waitForFunction(() => !(document.querySelector('#layerPositionLock') as HTMLInputElement)?.disabled);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const boxes = () => page.evaluate(() => {
      const doc = (document.querySelector('#player') as HTMLIFrameElement).contentDocument!;
      return Array.from(doc.querySelectorAll('.card span,.sibling,[data-ff-background]'), element => { const r = element.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    });
    const before = await boxes(); const overlay = await (await page.$('#layerOverlay'))!.boundingBox(); assert.ok(overlay);
    stage = 'arrastar'; const pending = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST', { timeout: 5000 });
    await page.mouse.move(overlay.x + 140 * overlay.width / 640, overlay.y + 85 * overlay.height / 360); await page.mouse.down(); await page.mouse.move(overlay.x + 160 * overlay.width / 640, overlay.y + 95 * overlay.height / 360, { steps: 4 }); await page.mouse.up();
    const response = await pending.catch(async error => {
      const state = await page.evaluate(() => ({ selected: (document.querySelector('#layerPicker') as HTMLSelectElement)?.selectedOptions[0]?.textContent, value: (document.querySelector('#layerPicker') as HTMLSelectElement)?.value, lockDisabled: (document.querySelector('#layerPositionLock') as HTMLInputElement)?.disabled, messages: document.body.textContent?.slice(-2500) }));
      const hits = await page.evaluate(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument!.elementsFromPoint(140, 85).map(element => ({ tag: element.tagName, marker: element.getAttribute('data-ff-layer'), background: element.hasAttribute('data-ff-background') })));
      throw new Error(`arraste não gravado: ${JSON.stringify({ state, hits })}`, { cause: error });
    });
    assert.equal(response.status(), 200);
    await page.waitForFunction(x => (document.querySelector('#player') as HTMLIFrameElement).contentDocument!.querySelector('[data-ff-background]')!.getBoundingClientRect().x > x + 5, {}, before[0]![0]!);
    const after = await boxes(); assert.deepEqual(after.slice(1), before.slice(1));
    assert.notDeepEqual(await screenshot(), originalPixels);
    const paint = await page.evaluate(() => {
      const el = (document.querySelector('#player') as HTMLIFrameElement).contentDocument!.querySelector('[data-ff-background]')!;
      return [getComputedStyle(el).borderTopStyle, getComputedStyle(el).boxShadow, getComputedStyle(el.parentElement!).boxShadow];
    });
    if (!glass) assert.equal(paint[0], 'solid'); assert.notEqual(paint[1], 'none'); assert.equal(paint[2], 'none');
    if (glass) assert.equal(await page.evaluate(() => getComputedStyle((document.querySelector('#player') as HTMLIFrameElement).contentDocument!.querySelector('[data-ff-background]')!).backdropFilter), 'blur(8px)');
    // A prévia pode recarregar depois da gravação; espere e leia a alça por coordenadas (sem handle obsoleto).
    await page.waitForFunction(() => !(document.querySelector('#layerPositionLock') as HTMLInputElement)?.disabled);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    stage = 'redimensionar';
    const handleBox = await page.$eval('[data-corner="se"]', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
    const resize = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2); await page.mouse.down(); await page.mouse.move(handleBox.x + handleBox.width / 2 + 20, handleBox.y + handleBox.height / 2 + 10, { steps: 4 }); await page.mouse.up(); assert.equal((await resize).status(), 200);
    await page.waitForFunction(width => (document.querySelector('#player') as HTMLIFrameElement).contentDocument!.querySelector('[data-ff-background]')!.getBoundingClientRect().width > width + 5, {}, after[0]![2]!);
    const resized = await boxes(); assert.deepEqual(resized.slice(1), before.slice(1));
    stage = 'desfazer'; for (let i = 0; i < 2; i++) { const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); }
    await page.waitForFunction(x => Math.abs((document.querySelector('#player') as HTMLIFrameElement).contentDocument!.querySelector('[data-ff-background]')!.getBoundingClientRect().x - x) < 0.1, {}, before[0]![0]!);
    stage = 'refazer'; for (let i = 0; i < 2; i++) { const redo = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await redo).status(), 200); }
    await page.reload();
    await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument?.querySelector('[data-ff-background]'));
    const reopenedBox = await page.evaluate(() => {
      const r = (document.querySelector('#player') as HTMLIFrameElement).contentDocument!.querySelector('[data-ff-background]')!.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    }); assert.deepEqual(reopenedBox, resized[0]);
    if (variant === 'folha') {
      await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(e => e.textContent?.includes('Fundo')));
      const backgroundId = await page.$$eval('#layerPicker option', es => (es.find(e => e.textContent?.includes('Fundo')) as HTMLOptionElement).value);
      await page.select('#layerPicker', backgroundId);
      await page.$eval('[data-layer-property="background-color"]', el => { (el as HTMLInputElement).value = '#cc4455'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.$eval('[data-layer-property="opacity"]', el => { (el as HTMLInputElement).value = '0.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      const saved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerApply'); assert.equal((await saved).status(), 200);
      await page.waitForFunction(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement).contentDocument!;
        const css = getComputedStyle(doc.querySelector('[data-ff-background]')!);
        return css.backgroundColor === 'rgb(204, 68, 85)' && css.opacity === '0.5';
      });
      assert.deepEqual(await page.evaluate(() => {
        const doc = (document.querySelector('#player') as HTMLIFrameElement).contentDocument!;
        return Array.from(doc.querySelectorAll('.card span,.sibling'), element => { const r = element.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
      }), before.slice(1));
      await page.reload();
      await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument?.querySelector('[data-ff-background]'));
      assert.deepEqual(await page.evaluate(() => {
        const el = (document.querySelector('#player') as HTMLIFrameElement).contentDocument!.querySelector('[data-ff-background]')!;
        return [getComputedStyle(el).backgroundColor, getComputedStyle(el).opacity];
      }), ['rgb(204, 68, 85)', '0.5']);
    }
  } catch (error) { throw new Error(`Falha no teste ${variant}, etapa ${stage}`, { cause: error }); } finally { await browser.close(); await studio.close(); }
});

test("Studio preserva card com gradiente e animação ao separar, desfazer e reabrir", { timeout: 30000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-gradient-"); const entry = join(dir, "index.html");
  const source = `<!doctype html><style>@keyframes slide{from{transform:translateX(0px)}to{transform:translateX(20px)}}.card{position:absolute;z-index:0;left:20px;top:30px;width:150px;height:70px;background:linear-gradient(90deg,#ff0000,#0000ff);border:2px solid #112233;opacity:0.8;animation:slide 2s linear paused;color:#ffffff}</style><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div class="card" data-clip-id="card" data-start="0" data-duration="5"><span>Texto</span></div></main>`;
  await writeFile(entry, source); const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click('#layersButton');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(e => e.textContent?.includes('card')));
    const id = await page.$$eval('#layerPicker option', es => (es.find(e => e.textContent?.includes('card')) as HTMLOptionElement).value); await page.select('#layerPicker', id);
    const frame = (await (await page.waitForSelector('#player'))!.contentFrame())!; await frame.waitForSelector('.card');
    const state = async () => frame.$eval('.card span', e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    const sample = async () => {
      const preview = await browser.newPage(); preview.setDefaultTimeout(60_000);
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
