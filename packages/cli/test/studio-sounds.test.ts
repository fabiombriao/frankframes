import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("catálogo de sons lista e importa o WAV no playhead", () => withTempDir("ff-sounds-", async dir => {
  const entry = join(dir, "index.html");
  await writeFile(entry, '<!doctype html><html><body><div data-composition-id="main" data-root="true" data-width="1920" data-height="1080" data-fps="30" data-duration="4"></div></body></html>');
  const server = await startStudio({ entry });
  try {
    const response = await fetch(server.url + "api/sounds");
    assert.equal(response.status, 200);
    const sounds = await response.json() as Array<{name:string;file:string;category:string}>;
    assert.ok(sounds.length >= 8);
    const sound = sounds.find(s => s.name === "Clique suave")!;
    assert.ok(sound);
    const wav = await fetch(server.url + "sounds/" + sound.file);
    assert.equal(wav.status, 200);
    const bytes = await wav.arrayBuffer();
    const invalid = await fetch(server.url + "api/media?name=" + sound.file + "&volume=2", { method: "POST", body: bytes });
    assert.equal(invalid.status, 400);
    assert.doesNotMatch(await readFile(entry, "utf8"), /clique-suave/);
    const imported = await fetch(server.url + "api/media?name=" + sound.file + "&start=1.5", { method:"POST", body:bytes });
    const result = await imported.json() as {src:string;message?:string};
    assert.equal(imported.status, 200, result.message ?? "falha ao importar");
    assert.deepEqual(await readFile(join(dir, result.src)), Buffer.from(bytes));
    assert.match(await readFile(entry, "utf8"), /data-start="1.5"/);
  } finally { await server.close(); }
}));

test("busca e inserção pela interface do Studio", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  return withTempDir("ff-sounds-ui-", async dir => {
  const entry = join(dir, "index.html");
  await writeFile(entry, '<!doctype html><html><body><div data-composition-id="main" data-root="true" data-width="1920" data-height="1080" data-fps="30" data-duration="4"></div></body></html>');
  const server = await startStudio({ entry });
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, defaultViewport: { width: 1600, height: 900 }, args: ["--disable-gpu", "--no-sandbox"] });
    const page = await browser.newPage();
    await page.goto(server.url);
    await page.waitForSelector('#soundList li');
    await page.click('.blocks-panel > details > summary');
    assert.match(await page.$eval('#soundLicense', el => el.textContent), /uso livre, inclusive comercial/i);
    assert.equal(await page.$eval('#soundLoop', el => (el as HTMLInputElement).checked), false);
    await page.click('#soundLoop');
    assert.equal(await page.$eval('#soundList audio', el => el.loop), true);
    await page.select('#soundCategory', 'clique');
    assert.equal(await page.$eval('#soundList audio', el => el.loop), true);
    await page.click('#soundLoop');
    assert.equal(await page.$eval('#soundList audio', el => el.loop), false);
    assert.equal(await page.$$eval('#soundList li', items => items.length), 2);
    await page.type('#soundSearch', 'suave');
    assert.equal(await page.$$eval('#soundList li', items => items.length), 1);
    await page.select('#soundCategory', 'impacto');
    assert.equal(await page.$eval('#soundStatus', el => el.textContent), 'Nenhum efeito encontrado.');
    await page.select('#soundCategory', 'clique');
    await page.$eval('#soundSearch', el => { (el as HTMLInputElement).value = '  SUAVE   clique  '; el.dispatchEvent(new Event('input')); });
    assert.equal(await page.$$eval('#soundList li', items => items.length), 1);
    const audio = await page.$('audio[aria-label="Pré-escutar Clique suave"]');
    assert.ok(audio);
    assert.equal(await audio.evaluate(async el => { el.load(); await new Promise((resolve, reject) => { el.onloadeddata = resolve; el.onerror = reject; }); return el.duration > 0; }), true);
    assert.equal(await page.$$eval('#soundList li', items => items.length), 1);
    await page.$eval('#soundVolume', el => { (el as HTMLInputElement).value = '0.4'; el.dispatchEvent(new Event('input')); });
    assert.equal(await audio.evaluate(el => el.volume), 0.4);
    await page.click('[aria-label="Inserir Clique suave no playhead"]');
    await page.waitForFunction(() => document.querySelector('#toolDiagnostics')?.textContent?.includes('clique-suave.wav →')) ;
    assert.match(await readFile(entry, 'utf8'), /data-volume="0\.4"/);
    await page.reload();
    await page.waitForSelector('#soundList li');
    assert.match(await readFile(entry, 'utf8'), /data-volume="0\.4"/);
    assert.deepEqual(await readFile(join(dir, 'assets', 'clique-suave.wav')), await readFile('packages/cli/src/studio/sounds/clique-suave.wav'));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#undoButton')?.disabled);
    await page.click('#undoButton');
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#redoButton')?.disabled);
    assert.doesNotMatch(await readFile(entry, 'utf8'), /clique-suave\.wav/);
    await page.click('#redoButton');
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#undoButton')?.disabled);
    assert.match(await readFile(entry, 'utf8'), /data-volume="0\.4"/);
    await page.setViewport({ width: 430, height: 900 });
    await page.click('.panel-switcher [data-panel="blocks"]');
    assert.equal(await page.$eval("#soundSearch", (element) => element.getBoundingClientRect().width > 0), true);
  } finally { await browser?.close(); await server.close(); }
});
});

test("prévia de efeitos é exclusiva e para ao filtrar", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  return withTempDir("ff-sounds-preview-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<!doctype html><html><body><div data-composition-id="main" data-root="true" data-width="1920" data-height="1080" data-fps="30" data-duration="4"></div></body></html>');
    const server = await startStudio({ entry });
    let browser;
    try {
      browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, defaultViewport: { width: 1600, height: 900 }, args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });
      const page = await browser.newPage();
      const wav = Buffer.alloc(44 + 8000 * 2 * 5);
      wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
      for (let i = 0; i < 40000; i++) wav.writeInt16LE(Math.round(10000 * Math.sin(i * 0.2)), 44 + i * 2);
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (request.url().includes('/api/sounds')) void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify([{ name: 'Primeiro', category: 'teste', file: 'primeiro.wav' }, { name: 'Segundo', category: 'teste', file: 'segundo.wav' }]) });
        else if (request.url().includes('/sounds/')) void request.respond({ status: 200, contentType: 'audio/wav', body: wav });
        else void request.continue();
      });
      await page.goto(server.url);
      await page.waitForSelector('#soundList audio');
      const result = await page.evaluate(async () => {
        const [first, second] = Array.from(document.querySelectorAll<HTMLAudioElement>('#soundList audio'));
        if (!first || !second) throw new Error('As duas prévias de áudio devem estar disponíveis');
        await first.play(); await second.play();
        const exclusive = first.paused && !second.paused;
        const search = document.querySelector<HTMLInputElement>('#soundSearch')!;
        search.value = 'Primeiro'; search.dispatchEvent(new Event('input'));
        return { exclusive, stopped: second.paused };
      });
      assert.deepEqual(result, { exclusive: true, stopped: true });
      await page.click('.blocks-panel > details > summary');
      await page.evaluate(async () => { await document.querySelector<HTMLAudioElement>('#soundList audio')!.play(); });
      await page.click('.blocks-panel > details > summary');
      await page.waitForFunction(() => document.querySelector<HTMLAudioElement>('#soundList audio')!.paused);
      assert.equal(await page.$eval('#soundList audio', el => el.paused), true);
      assert.doesNotMatch(await readFile(entry, 'utf8'), /data-volume|<audio/);
    } finally { await browser?.close(); await server.close(); }
  });
});
