// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { annotateStudioLayers, separateStudioBackground, editStudioLayer } from "../src/edit.ts";
import { StudioHistory } from "../../cli/src/studio-history.ts";

const original = `<!doctype html><div data-composition-id="main" data-root="true"><div class="title" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255;color:#fff;font-size:24px;animation:fade 2s">Olá <strong>mundo</strong></div></div>`;

test("edição combinada de nome, estilo e trava preserva elementos vizinhos", () => {
  const source = '<div data-composition-id="main" data-root="true"><div>Texto</div><p>Vizinho</p></div>';
  const changed = editStudioLayer(source, 0, { name: "Título", style: "color: red", positionLocked: true });
  const layers = annotateStudioLayers(changed).layers;
  assert.equal(layers[0]!.name, "Título");
  assert.equal(layers[0]!.style, "color: red");
  assert.equal(layers[0]!.positionLocked, true);
  assert.match(changed, /<p>Vizinho<\/p>/);
});

test("separa pintura, permite mover e dimensionar sem mover texto e desfaz a transformação", async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch { return t.skip("Chrome não encontrado"); }
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 300, height: 180, deviceScaleFactor: 1 } });
  try {
    const page = await browser.newPage();
    const snapshot = async (html: string) => {
      await page.setContent(html);
      const boxes = await page.evaluate(() => {
        const el = document.querySelector(".title")!;
        const range = document.createRange(); range.selectNodeContents(el.lastChild!);
        const rect = (r: DOMRect) => [r.x, r.y, r.width, r.height];
        return { container: rect(el.getBoundingClientRect()), text: rect(range.getBoundingClientRect()), animation: getComputedStyle(el).animationName };
      });
      return { boxes, pixels: Buffer.from(await page.screenshot()) };
    };
    const before = await snapshot(original);
    const separated = separateStudioBackground(original, 0);
    const after = await snapshot(separated);
    assert.deepEqual(after, before);
    const changed = editStudioLayer(separated, 1, { style: "position:absolute;left:15px;top:10px;width:80px;height:40px;z-index:-1;background-color:#de4255" });
    const moved = await snapshot(changed);
    const backgroundBox = await page.$eval("[data-ff-background]", (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    assert.deepEqual(backgroundBox, [35, 40, 80, 40]);
    assert.deepEqual(moved.boxes, before.boxes);
    assert.notDeepEqual(moved.pixels, before.pixels);
    const history = new StudioHistory(); history.record("transformar fundo", "index.html", separated, changed);
    assert.deepEqual(await snapshot(history.undo(changed)!), before);
    assert.equal(original.includes("data-ff-background"), false);
  } finally { await browser.close(); }
});

test("recusa CSS ou conteúdo fora do subconjunto", () => {
  for (const source of [original.replace("background-color:#de4255", "background:linear-gradient(red,blue)"), original.replace("<strong>", "<strong class='x'>"), original.replace("<!doctype html>", "<!doctype html><style>.title{padding:2px}</style>"), original.replace("font-size:24px", "padding:5px")]) {
    assert.throws(() => separateStudioBackground(source, 0), { code: "E_BACKGROUND_UNSUPPORTED" });
  }
});


test("card de classe com filhos e irmão preserva pixels e permite mover fundo", async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const source = `<!doctype html><style>.card{position:absolute;z-index:0;left:20.5px;top:20.5px;width:150px;height:70px;padding:5px;background-color:#de4255;border:2px solid #112233;border-radius:12px;box-shadow:3px 4px 5px #000000;color:#ffffff;opacity:0.8}.label{font-size:20px}.sibling{position:absolute;left:210px;top:30px;background-color:#00ff00}</style><main data-composition-id="c"><div class="card"><span class="label">Gestão</span><b> do Vídeo</b></div><div class="sibling">irmão</div></main>`;
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 320, height: 180 } });
  try {
    const page = await browser.newPage();
    const snapshot = async (html: string) => { await page.setContent(html); return { pixels: Buffer.from(await page.screenshot()), boxes: await page.$$eval('.card,.label,.sibling', els => els.map(el => { const r = el.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; })) }; };
    const before = await snapshot(source);
    const separated = separateStudioBackground(source, 0);
    assert.deepEqual(await snapshot(separated), before);
    const paint = await page.$eval('[data-ff-background]', el => ({ border: getComputedStyle(el).borderTopStyle, shadow: getComputedStyle(el).boxShadow, parentBorder: getComputedStyle(el.parentElement!).borderTopColor, parentShadow: getComputedStyle(el.parentElement!).boxShadow }));
    assert.equal(paint.border, 'solid');
    assert.notEqual(paint.shadow, 'none');
    assert.equal(paint.parentBorder, 'rgba(0, 0, 0, 0)');
    assert.equal(paint.parentShadow, 'none');
    const moved = editStudioLayer(separated, 1, { style: 'position:absolute;left:15px;top:10px;width:100px;height:50px;box-sizing:border-box;z-index:-1;background-color:#de4255;border:2px solid #112233;box-shadow:3px 4px 5px #000000' });
    const afterMove = await snapshot(moved);
    assert.deepEqual(afterMove.boxes, before.boxes);
    assert.notDeepEqual(afterMove.pixels, before.pixels);
    assert.deepEqual(await page.$eval('[data-ff-background]', el => [getComputedStyle(el).borderTopStyle, getComputedStyle(el).boxShadow === 'none']), ['solid', false]);
    const history = new StudioHistory(); history.record('mover', 'index.html', separated, moved);
    assert.deepEqual(await snapshot(history.undo(moved)!), before);
    assert.throws(() => separateStudioBackground(source.replace('.label{', '.card span{'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
    for (const css of ["border-radius:12%", "border-radius:12.5px", "border-radius:12px 4px", "border-radius:12px;transform:translateX(0px)", "border-radius:12px;animation:slide 2s"]) assert.throws(() => separateStudioBackground(source.replace("border-radius:12px", css), 0), { code: "E_BACKGROUND_UNSUPPORTED" });
    assert.throws(() => separateStudioBackground(source.replace('2px solid', '1.5px solid'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
    assert.throws(() => separateStudioBackground(source.replace('3px 4px 5px #000000', 'inset 3px 4px 5px #000000'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
  } finally { await browser.close(); }
});

test("painel sintético com vidro sobre imagem é recusado sem alterar a entrada", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./fixtures/panel-video-3.html", import.meta.url), "utf8");
  assert.throws(() => separateStudioBackground(source, 0), { code: "E_BACKGROUND_UNSUPPORTED" });
  assert.ok(!source.includes("data-ff-background"));
});

test("separa fundo inline de texto com marcação simples e recusa filhos estilizados", () => {
  const source = original;
  const result = separateStudioBackground(source, 0);
  assert.match(result, /data-ff-background/);
  assert.match(result, /Olá <strong>mundo<\/strong>/);
  assert.throws(() => separateStudioBackground(source.replace('<strong>', '<strong style="position:relative;z-index:-2">'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
});

 test("gradiente complexo e keyframes de pintura são recusados", () => {
  const base = `<style>@keyframes slide{from{transform:translateX(0px)}to{transform:translateX(20px)}}.card{position:absolute;z-index:0;background:linear-gradient(90deg,#ff0000,#0000ff);animation:slide 2s}</style><main data-composition-id="c"><div class="card">Texto</div></main>`;
  assert.match(separateStudioBackground(base, 0), /data-ff-background/);
  for (const source of [base.replace("#ff0000", "rgba(255,0,0,0.5)"), base.replace("transform:translateX(20px)", "background:red"), base.replace("#0000ff)", "#0000ff,#ffffff)")]) {
    assert.throws(() => separateStudioBackground(source, 0), { code: "E_BACKGROUND_UNSUPPORTED" });
  }
});
