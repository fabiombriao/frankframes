import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, copyFile, access } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { duplicateStudioLayer } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const html = '<!doctype html><style>.box { color: red }</style><main data-composition-id="x" data-width="100" data-height="100" data-fps="30" data-duration="5"><div class="box" style="position:absolute;left:4px;top:5px">Olá</div></main>';

test("duplicar camada conserva trecho e rejeita estruturas inseguras", () => {
  const copy = '<div class="box" style="position:absolute;left:4px;top:5px">Olá</div>';
  assert.equal(duplicateStudioLayer(html, 0), html.replace(copy, copy + copy));
  for (const input of [html.replace('.box {', '.box:nth-child(1) {'), html.replace('class="box"', 'id="x" class="box"'), html.replace('</main>', '<script></script></main>'), html.replace('position:absolute', 'position:relative')]) {
    assert.throws(() => duplicateStudioLayer(input, 0), { code: "E_LAYER_COPY_UNSUPPORTED" });
  }
});

test("duplicação usa revisão, histórico e persiste na reabertura", async () => {
  await withTempDir("ff-duplicate-layer-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, html);
    let studio = await startStudio({ entry });
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const layers = await (await fetch(studio.url + "api/layers")).json() as { layers: Array<{ id: string; revision: string }> };
      const layer = layers.layers[0]!;
      assert.equal((await post("api/layers/duplicate", { id: layer.id, revision: "stale" })).status, 409);
      assert.equal((await post("api/layers/duplicate", layer)).status, 200);
      const copied = await readFile(entry, "utf8");
      assert.equal(copied, duplicateStudioLayer(html, 0));
      assert.equal((await post("api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), html);
      assert.equal((await post("api/redo", {})).status, 200);
      await studio.close();
      studio = await startStudio({ entry });
      assert.equal(await readFile(entry, "utf8"), copied);
    } finally { await studio.close(); }
  });
});

test("duplicação rejeita CSS e HTML que podem alterar irmãos ou executar código", () => {
  for (const input of [
    html.replace('left:4px;top:5px', ''),
    html.replace('left:4px', 'left:1..2px'),
    html.replace('position:absolute', 'position:absolute;animation:spin 1s'),
    html.replace('color: red', 'background: url(javascript:alert(1))'),
    html.replace('color: red', 'p\\6fsition:relative'),
    html.replace('</main>', '<a href="javascript:alert(1)">x</a></main>'),
    html.replace('</main>', '<svg><animate onbegin="alert(1)"></animate></svg></main>'),
    html.replace('position:absolute', 'position:absolute;position:relative'),
  ]) assert.throws(() => duplicateStudioLayer(input, 0), { code: 'E_LAYER_COPY_UNSUPPORTED' });
});


test("API não grava documento inseguro ao duplicar", async () => {
  await withTempDir("ff-duplicate-unsafe-", async dir => {
    const entry = join(dir, "index.html");
    const unsafe = html.replace("</main>", '<a href="javascript:alert(1)">x</a></main>');
    await writeFile(entry, unsafe);
    const studio = await startStudio({ entry });
    try {
      const data = await (await fetch(studio.url + "api/layers")).json() as { layers: Array<{ id: string; revision: string }> };
      const response = await fetch(studio.url + "api/layers/duplicate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data.layers[0]) });
      assert.equal(response.status, 400);
      assert.equal(await readFile(entry, "utf8"), unsafe);
    } finally { await studio.close(); }
  });
});


test("vídeo irmão inerte preserva HTML, pixels e histórico", async t => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${String(error)}`); return; }
  const video = '<video src="assets/movie.mp4" muted playsinline></video>';
  // Use uma caixa opaca, cuja duplicação não altera a imagem.
  const scene = html.replace('<div class="box" style="position:absolute;left:4px;top:5px">Olá</div>', video + '<div class="box" style="position:absolute;left:4px;top:5px;width:20px;height:20px;background-color:red"></div>');
  const copy = duplicateStudioLayer(scene, 1);
  assert.equal(copy.replace(/(<div class="box"[^>]*><\/div>)\1/, '$1'), scene);
  for (const bad of [scene.replace('muted', 'onload="x"'), scene.replace('</video>', '<source src="x"></video>'), scene.replace('.box {', '.box + video {'), scene.replace('</main>', '<script></script></main>')])
    assert.throws(() => duplicateStudioLayer(bad, 1), { code: "E_LAYER_COPY_UNSUPPORTED" });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 100, height: 100 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setContent(scene);
    const before = await page.screenshot();
    await page.setContent(copy);
    assert.deepEqual(await page.screenshot(), before);
  } finally { await browser.close(); }
  const sample = process.env.FRANKFRAMES_TEST_VIDEO ?? "C:/Users/rober/Downloads/video-teste.mp4";
  if (!existsSync(sample)) { t.diagnostic("Histórico com vídeo não executado: defina FRANKFRAMES_TEST_VIDEO para uma amostra local."); return; }
  await withTempDir("ff-video-copy-", async dir => {
    const entry = join(dir, "index.html"); await writeFile(entry, scene);
    await mkdir(join(dir, "assets"));
    await copyFile(sample, join(dir, "assets", "movie.mp4"));
    const studio = await startStudio({ entry });
    try {
      const data = await (await fetch(studio.url + "api/layers")).json() as { layers: Array<{ id: string; revision: string }> };
      const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal((await post("api/layers/duplicate", data.layers[1])).status, 200);
      assert.equal(await readFile(entry, "utf8"), copy);
      assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), scene);
      assert.equal((await post("api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), copy);
    } finally { await studio.close(); }
  });
});

test("Studio: duplicação pelo navegador preserva pixels e undo", { timeout: 60000 }, async t => {
  const video = false;
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const videoPath = process.env.FRANKFRAMES_TEST_VIDEO ?? "C:/Users/rober/Downloads/video-teste.mp4";
  if (video && !(await access(videoPath).then(() => true, () => false))) return t.skip("Defina FRANKFRAMES_TEST_VIDEO para um vídeo real");
  await withTempDir("ff-duplicate-browser-", async dir => {
    if (video) await copyFile(videoPath, join(dir, "video.mp4"));
    const original = `<!doctype html><main data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="5"><div class="target" style="position:absolute;left:20px;top:20px;width:80px;height:80px;background-color:red">Alvo</div><div class="sibling" style="position:absolute;left:200px;top:20px;width:80px;height:80px;background-color:blue">Irmão</div>${video ? '<video src="video.mp4" data-start="0" data-duration="5"></video>' : ''}</main>`;
    const entry = join(dir, "index.html"); await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.includes('Alvo')));
      const id = await page.$eval('#layerPicker', el => Array.from((el as HTMLSelectElement).options).find(o => o.textContent?.includes('Alvo'))!.value);
      await page.select('#layerPicker', id);
      await page.waitForSelector('#layerDuplicate:not([disabled])');
      const frame = page.frames().find(f => f.url().includes('/preview'))!;
      await frame.waitForSelector('.sibling');
      const before = await (await frame.$('.sibling'))!.screenshot();
      const response = page.waitForResponse(r => r.url().endsWith('/api/layers/duplicate') && r.request().method() === 'POST');
      await page.click('#layerDuplicate');
      assert.equal((await response).status(), video ? 400 : 200);
      if (video) { assert.equal(await readFile(entry, 'utf8'), original); return; }
      assert.equal(await readFile(entry, 'utf8'), duplicateStudioLayer(original, 0));
      await page.waitForSelector('#undoButton:not([disabled])');
      await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement).contentDocument?.querySelectorAll('.target').length === 2);
      const afterFrame = page.frames().find(f => f.url().includes('/preview'))!;
      assert.deepEqual(await (await afterFrame.$('.sibling'))!.screenshot(), before);
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), original);
    } finally { await browser.close(); await studio.close(); }
  });
});
