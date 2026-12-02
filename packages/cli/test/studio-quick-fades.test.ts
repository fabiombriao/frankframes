import { test } from "node:test";
import assert from "node:assert/strict";
import { quickAudioFades } from "../src/studio/inspector.js";

test("fades rápidos preservam um trecho central e respeitam clips curtos", () => {
  assert.equal(quickAudioFades(4), 0.5);
  assert.equal(quickAudioFades(0.4), 0.2);
  assert.equal(quickAudioFades(0), null);
  assert.equal(quickAudioFades(NaN), null);
});

import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("fades rápidos pela interface mudam o áudio e desfazem sem mover o clip", { timeout: 60000 }, async t => {
  const { resolveChrome } = await import("@frankframes/engine");
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const puppeteer = (await import("puppeteer-core")).default;
  await withTempDir("ff-quick-fade-", async dir => {
    const rate = 8000, samples = rate * 2;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
    await writeFile(join(dir, "tone.wav"), wav);
    const entry = join(dir, "index.html");
    const original = '<html><head></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3" data-audio-normalization="false"><audio data-clip-id="a" src="tone.wav" data-start="0.5" data-offset="0.2" data-duration="2"></audio></main></body></html>';
    await writeFile(entry, original);
    const studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    const post = (path: string) => fetch(new URL(path, studio.url), {method: "POST", headers: {"content-type":"application/json"}, body: "{}"});
    const audio = async () => {
      const html = await (await fetch(new URL("/preview", studio.url))).text();
      const match = /window\.__ffPreviewAudio=(\{[^;]*\});/.exec(html); assert.ok(match);
      const response = await fetch(new URL(JSON.parse(match[1]!).src, studio.url)); assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    };
    try {
      const before = await audio();
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.click('.clip-bar[data-clip-id="a"]');
      await page.waitForSelector('#quickAudioFades', {visible:true}); await page.click('#quickAudioFades');
      assert.equal(await page.$eval('#fieldFadeIn', e => (e as HTMLInputElement).value), '0.5');
      assert.equal(await readFile(entry, 'utf8'), original);
      const response = page.waitForResponse(r => r.url().includes('/api/clips/a') && r.request().method() === 'POST');
      await page.click('#applyButton'); assert.equal((await response).status(), 200);
      const changed = await readFile(entry, 'utf8');
      assert.match(changed, /data-fade-in="0.5"/); assert.match(changed, /data-fade-out="0.5"/);
      assert.match(changed, /data-start="0.5" data-offset="0.2" data-duration="2"/);
      const after = await audio(); assert.notDeepEqual(after, before);
      const energy = (data: Buffer, from: number, to: number) => {
        const fmt = data.indexOf("fmt ", 12, "ascii"), pos = data.indexOf("data", 12, "ascii");
        assert.ok(fmt > 0 && pos > 0);
        const channels = data.readUInt16LE(fmt + 10), sampleRate = data.readUInt32LE(fmt + 12);
        assert.equal(data.readUInt16LE(fmt + 22), 16);
        let sum = 0;
        for (let i = Math.floor(from * sampleRate) * channels; i < Math.floor(to * sampleRate) * channels; i++) sum += Math.abs(data.readInt16LE(pos + 8 + i * 2));
        return sum;
      };
      assert.ok(energy(after, 0.55, 0.7) < energy(before, 0.55, 0.7) * 0.5);
      assert.ok(energy(after, 2.3, 2.45) < energy(before, 2.3, 2.45) * 0.5);
      assert.equal(energy(after, 1.2, 1.4), energy(before, 1.2, 1.4));
      assert.equal((await post('/api/undo')).status, 200); assert.equal(await readFile(entry, 'utf8'), original); assert.deepEqual(await audio(), before);
      assert.equal((await post('/api/redo')).status, 200); assert.equal(await readFile(entry, 'utf8'), changed); assert.deepEqual(await audio(), after);
      await page.waitForFunction(() => (document.querySelector("#fieldFadeIn") as HTMLInputElement)?.value === "0.5");
      await page.waitForSelector("#fieldPreservePitch", { visible: true });
      assert.equal(await page.$eval("#fieldPreservePitch", element => (element as HTMLInputElement).checked), true);
      await page.locator("#fieldPreservePitch").click();
      const savedPitch = page.waitForResponse(reply => reply.url().endsWith("/api/clips/a") &&
        reply.request().postData()?.includes("data-preserve-pitch") === true);
      await page.locator("#applyButton").click();
      assert.equal((await savedPitch).status(), 200);
      assert.match(await readFile(entry, "utf8"), /data-preserve-pitch="false"/);
      assert.equal((await post("/api/undo")).status, 200);
      assert.equal(await readFile(entry, "utf8"), changed);
    } finally { await browser.close(); await studio.close(); }
  });
});
