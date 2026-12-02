import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("silêncio pela interface respeita automação, prévia e histórico", { timeout: 60000 }, async t => {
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
    const original = '<html><head></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3" data-audio-normalization="false"><audio data-clip-id="a" src="tone.wav" data-start="0.5" data-offset="0.2" data-duration="2" data-keyframes="[ {&quot;time&quot;:0,&quot;volume&quot;:0.8} ]"></audio></main></body></html>';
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
      await page.waitForSelector('#silenceClip', {visible:true});
      await page.$eval('#fieldGainDb', e => { (e as HTMLInputElement).value = '-6'; e.dispatchEvent(new Event('input', {bubbles:true})); });
      await page.click('#silenceClip');
      assert.equal(await page.$eval('#fieldVolume', e => (e as HTMLInputElement).value), '0');
      assert.equal(await readFile(entry, 'utf8'), original);
      const response = page.waitForResponse(r => r.url().includes('/api/clips/a') && r.request().method() === 'POST');
      await page.click('#applyButton'); assert.equal((await response).status(), 200);
      const changed = await readFile(entry, 'utf8');
      assert.match(changed, /data-volume="0"/);
      assert.match(changed, /data-keyframes=/);
      const after = await audio(); assert.notDeepEqual(after, before);
      // O WAV do preview tem chunk LIST antes de data; use o tamanho declarado do chunk.
      let pos = -1, size = 0;
      for (let off = 12; off + 8 <= after.length;) {
        const id = after.toString('ascii', off, off + 4), chunk = after.readUInt32LE(off + 4);
        if (id === 'data') { pos = off + 8; size = chunk; break; }
        off += 8 + chunk + (chunk % 2);
      }
      assert.ok(pos > 0, 'chunk data ausente');
      assert.ok(after.subarray(pos, pos + size).every(value => value === 0));
      assert.equal((await post('/api/undo')).status, 200); assert.equal(await readFile(entry, 'utf8'), original); assert.deepEqual(await audio(), before);
      assert.equal((await post('/api/redo')).status, 200); assert.equal(await readFile(entry, 'utf8'), changed); assert.deepEqual(await audio(), after);
    } finally { await browser.close(); await studio.close(); }
  });
});
