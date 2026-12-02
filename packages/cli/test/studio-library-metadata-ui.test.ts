import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("metadados da prévia acompanham a fonte e não alteram o projeto", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-library-metadata-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><img data-clip-id="missing" src="assets/ausente.png" data-start="0" data-duration="1"></main>';
    await writeFile(entry, original); await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "assets", "imagem.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#libraryButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#librarySelect option')).some(o => o.textContent?.includes('imagem.png')));
      const selectSource = async (name: string) => { const value = await page.$$eval('#librarySelect option', (els, n) => (els.find(e => e.textContent?.includes(n)) as HTMLOptionElement).value, name); await page.select('#librarySelect', value); };
      await selectSource('imagem.png');
      await page.waitForFunction(() => document.querySelector('#libraryMetadata')?.textContent?.includes('1 × 1'));
      assert.equal(await page.$eval('#libraryMetadata', el => el.getAttribute('role')), 'status');
      await selectSource('ausente.png');
      assert.match(await page.$eval('#libraryStatus', el => el.textContent!), /ausente ou indisponível/);
      assert.doesNotMatch(await page.$eval('#libraryMetadata', el => el.textContent!), /1 × 1/);
      assert.equal(await readFile(entry, 'utf8'), original);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("áudio e vídeo exibem metadados reais e ignoram eventos de fontes anteriores", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const { resolveFfmpeg } = await import("@frankframes/producer");
  const { execFileSync } = await import("node:child_process");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-library-media-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><video data-clip-id="missing" src="assets/ausente.mp4" data-start="0" data-duration="1"></video></main>';
    await mkdir(join(dir, "assets"));
    await writeFile(entry, original);
    // PCM mono de dois segundos, com cabeçalho WAV válido.
    const wav = Buffer.alloc(44 + 8000 * 2 * 2);
    wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
    await writeFile(join(dir, "assets", "som.wav"), wav);
    try {
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=size=320x240:rate=10:duration=1", "-c:v", "h264_nvenc", "-y", join(dir, "assets", "video.mp4")], { stdio: "pipe" });
    } catch (error) {
      if (/No NVENC capable devices found|Cannot load nvcuda|Unknown encoder|No capable devices found/i.test(String(error))) return t.skip(`codificação NVENC indisponível: ${String(error)}`);
      throw error;
    }
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#libraryButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#librarySelect option")).some(o => o.textContent?.includes("video.mp4")));
      const select = async (name: string) => {
        const value = await page.$$eval("#librarySelect option", (options, n) => (options.find(o => o.textContent?.includes(n)) as HTMLOptionElement).value, name);
        await page.select("#librarySelect", value);
      };
      await select("som.wav");
      await page.waitForFunction(() => document.querySelector("#libraryMetadata")?.textContent?.includes("Duração: 2.000 s"));
      assert.equal(await page.$eval("#libraryPreview audio", el => (el as HTMLMediaElement).duration), 2);
      await page.$eval("#libraryPreview audio", async el => { const media = el as HTMLMediaElement; await media.play(); media.pause(); });
      await select("video.mp4");
      await page.waitForFunction(() => /Duração: 1\.000 s.*320 × 240 px/.test(document.querySelector("#libraryMetadata")?.textContent || ""));
      assert.equal(await page.$eval("#libraryPreview video", el => (el as HTMLVideoElement).videoWidth), 320);
      await page.$eval("#libraryPreview video", async el => { const media = el as HTMLMediaElement; await media.play(); media.pause(); });
      // Um evento atrasado da fonte removida não pode sobrescrever a seleção atual.
      await page.evaluate(() => { (window as any).__oldLibraryMedia = document.querySelector("#libraryPreview video"); });
      await select("som.wav");
      await page.waitForFunction(() => document.querySelector("#libraryMetadata")?.textContent?.includes("Duração: 2.000 s"));
      await page.evaluate(() => { (window as any).__oldLibraryMedia.dispatchEvent(new Event("loadedmetadata")); (window as any).__oldLibraryMedia.dispatchEvent(new Event("error")); });
      assert.match(await page.$eval("#libraryMetadata", el => el.textContent!), /Duração: 2\.000 s/);
      assert.doesNotMatch(await page.$eval("#libraryStatus", el => el.textContent!), /Não foi possível/);
      await page.$eval("#librarySelect", el => {
        const select = el as HTMLSelectElement;
        for (const name of ["video.mp4", "som.wav", "ausente.mp4"]) {
          select.value = Array.from(select.options).find(option => option.text.includes(name))!.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      await page.evaluate(() => { (window as any).__oldLibraryMedia.dispatchEvent(new Event("loadedmetadata")); });
      assert.match(await page.$eval("#libraryStatus", el => el.textContent!), /ausente ou indisponível/);
      assert.equal(await page.$eval("#libraryMetadata", el => el.textContent), "");
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});
