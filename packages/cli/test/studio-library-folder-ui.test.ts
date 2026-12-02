import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("biblioteca filtra pastas e subpastas junto com nome e tipo sem alterar o projeto", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-library-folder-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><img data-clip-id="missing" data-start="0" data-duration="2" src="assets/viagem/ausente.png"></main>';
    await writeFile(entry, original);
    await mkdir(join(dir, "assets", "viagem", "praia"), { recursive: true });
    await mkdir(join(dir, "assets", "trabalho"), { recursive: true });
    for (const name of ["viagem/foto.png", "viagem/praia/mar.png", "trabalho/foto.png", "viagem/som.mp3"]) await writeFile(join(dir, "assets", name), "fonte");
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#libraryButton");
      await page.waitForFunction(() => document.querySelectorAll('#libraryFolder option').length >= 4);
      assert.equal(await page.$eval("#libraryCount", el => el.textContent), "5 de 5 mídias");
      await page.select("#libraryFolder", "assets/viagem");
      const options = () => page.$$eval("#librarySelect option", els => els.map(el => el.textContent));
      assert.deepEqual((await options()).sort(), ["assets/viagem/foto.png", "assets/viagem/praia/mar.png", "assets/viagem/som.mp3", "assets/viagem/ausente.png (indisponível)"].sort());
      await page.select("#libraryType", "img"); await page.type("#librarySearch", "mar");
      assert.deepEqual(await options(), ["assets/viagem/praia/mar.png"]);
      assert.equal(await page.$eval("#libraryCount", el => el.textContent), "1 de 5 mídias");
      await page.type("#librarySearch", " inexistente");
      assert.equal(await page.$eval("#libraryCount", el => el.textContent), "0 de 5 mídias");
      await page.$eval("#librarySearch", el => { (el as HTMLInputElement).value = "mar"; el.dispatchEvent(new Event("input", { bubbles: true })); });
      const refreshed = page.waitForResponse(r => r.url().endsWith("/api/library") && r.status() === 200);
      await page.click("#libraryRefresh"); await refreshed;
      await page.waitForFunction(() => (document.querySelector('#libraryFolder') as HTMLSelectElement).value === 'assets/viagem' && document.querySelectorAll('#librarySelect option').length === 1);
      assert.deepEqual(await options(), ["assets/viagem/praia/mar.png"]);
      await page.$eval("#librarySearch", el => { (el as HTMLInputElement).value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.select("#libraryAvailability", "missing");
      assert.deepEqual(await options(), ["assets/viagem/ausente.png (indisponível)"]);
      const updated = page.waitForResponse(r => r.url().endsWith("/api/library") && r.status() === 200);
      await page.click("#libraryRefresh"); await updated;
      await page.waitForFunction(() => (document.querySelector('#libraryAvailability') as HTMLSelectElement).value === 'missing' && document.querySelectorAll('#librarySelect option').length === 1);
      assert.deepEqual(await options(), ["assets/viagem/ausente.png (indisponível)"]);
      await page.select("#libraryAvailability", "available");
      assert.deepEqual((await options()).sort(), ["assets/viagem/foto.png", "assets/viagem/praia/mar.png"].sort());
      await page.focus("#libraryClearFilters"); await page.keyboard.press("Enter");
      assert.deepEqual(await page.$eval("#librarySearch", el => (el as HTMLInputElement).value), "");
      assert.equal(await page.$eval("#libraryFolder", el => (el as HTMLSelectElement).value), "");
      assert.equal(await page.$eval("#libraryType", el => (el as HTMLSelectElement).value), "");
      assert.equal(await page.$eval("#libraryAvailability", el => (el as HTMLSelectElement).value), "");
      assert.equal((await options()).length, 5);
      assert.equal(await page.$eval("#libraryCount", el => el.textContent), "5 de 5 mídias");
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("busca flexível preserva a fonte e as marcas enquanto ela permanece visível", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-library-search-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>';
    await writeFile(entry, original); await mkdir(join(dir, "assets"));
    const wav = Buffer.alloc(44 + 32000); wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(32000, 40);
    await writeFile(join(dir, "assets", "Canção verão.wav"), wav);
    await writeFile(join(dir, "assets", "outro.wav"), wav);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const response = await fetch(new URL("/api/library", studio.url));
      assert.equal(response.status, 200);
      assert.ok((await response.json() as { src: string }[]).some(item => item.src === "assets/Canção verão.wav"));
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#libraryButton");
      await page.waitForFunction(() => document.querySelectorAll("#librarySelect option").length === 2);
      const value = await page.$$eval("#librarySelect option", els => (els.find(el => el.textContent?.includes("Canção")) as HTMLOptionElement).value);
      await page.select("#librarySelect", value);
      await page.waitForFunction(() => (document.querySelector("#libraryPreview audio") as HTMLAudioElement)?.duration === 2);
      await page.$eval("#libraryPreview audio", el => { (el as HTMLAudioElement).currentTime = 0.5; });
      await page.click("#libraryMarkIn");
      await page.type("#librarySearch", "verao cancao");
      assert.deepEqual(await page.$$eval("#librarySelect option", els => els.map(el => el.textContent)), ["assets/Canção verão.wav"]);
      assert.match(await page.$eval("#libraryRangeText", el => el.textContent!), /0\.500 s/);
      const refreshed = page.waitForResponse(r => r.url().endsWith("/api/library") && r.status() === 200);
      await page.click("#libraryRefresh"); await refreshed;
      await page.waitForFunction(() => document.querySelectorAll("#librarySelect option").length === 1);
      assert.match(await page.$eval("#libraryRangeText", el => el.textContent!), /0\.500 s/);
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("marcas da biblioteca sobrevivem à troca de fonte e aos filtros sem alterar projeto legado", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-library-marks-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="legacy" data-start="0" data-duration="1" src="assets/a.wav"></audio></main>';
    await writeFile(entry, original); await mkdir(join(dir, "assets"));
    const wav = Buffer.alloc(44 + 32000); wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(32000, 40);
    for (const name of ["a.wav", "b.wav"]) await writeFile(join(dir, "assets", name), wav);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#libraryButton");
      await page.waitForFunction(() => document.querySelectorAll("#librarySelect option").length === 2 && (document.querySelector("#libraryPreview audio") as HTMLAudioElement)?.duration === 2);
      await page.$eval("#libraryPreview audio", el => { (el as HTMLAudioElement).currentTime = 0.5; }); await page.click("#libraryMarkIn");
      await page.$eval("#libraryPreview audio", el => { (el as HTMLAudioElement).currentTime = 1.5; }); await page.click("#libraryMarkOut");
      await page.select("#librarySelect", "1"); await page.waitForFunction(() => (document.querySelector("#libraryPreview audio") as HTMLAudioElement)?.duration === 2);
      assert.match(await page.$eval("#libraryRangeText", el => el.textContent!), /Entrada: início/);
      await page.select("#librarySelect", "0");
      assert.match(await page.$eval("#libraryRangeText", el => el.textContent!), /Entrada: 0\.500 s · Saída: 1\.500 s/);
      await page.type("#librarySearch", "b.wav"); await page.$eval("#librarySearch", el => { (el as HTMLInputElement).value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.select("#librarySelect", "0"); assert.match(await page.$eval("#libraryRangeText", el => el.textContent!), /Entrada: 0\.500 s/);
      await page.click("#libraryClearRange"); await page.select("#librarySelect", "1"); await page.select("#librarySelect", "0");
      assert.match(await page.$eval("#libraryRangeText", el => el.textContent!), /Entrada: início/);
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});
