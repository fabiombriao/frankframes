import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { resolveFfmpeg } from "@frankframes/producer";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("mixer persiste pares distintos, valida, detecta conflito e desfaz/refaz", async () => {
  await withTempDir("ff-mixer-studio-", async dir => {
    const entry = join(dir, "index.html");
    const html = '<main data-composition-id="c" data-duration="2"><video data-clip-id="v" src="v.mp4" data-duration="2" data-volume="0.4"></video><audio data-clip-id="a" src="a.wav" data-duration="2" data-volume="0.7"></audio></main>';
    await writeFile(entry, html);
    let studio = await startStudio({ entry });
    try {
      const get = async () => await (await fetch(new URL('/api/composition', studio.url))).json() as any;
      const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const original = await get();
      const mixer = [{group:'visual',track:0,gain:0.5,mute:false},{group:'audio',track:0,gain:2,mute:true}];
      assert.equal((await post('/api/composition', {audioMixer:mixer,revision:original.revision})).status, 200);
      assert.deepEqual((await get()).audioMixer, mixer);
      assert.match(await readFile(entry, 'utf8'), /data-volume="0.4"/);
      assert.equal((await post('/api/composition', {audioMixer:[],revision:original.revision})).status, 409);
      const current = await get();
      assert.equal((await post('/api/composition', {audioMixer:[{group:'audio',track:0,gain:-1,mute:false}],revision:current.revision})).status, 400);
      assert.equal((await post('/api/undo', {})).status, 200);
      assert.equal(await readFile(entry, 'utf8'), html);
      assert.equal((await post('/api/redo', {})).status, 200);
      await studio.close(); studio = await startStudio({ entry });
      assert.deepEqual((await get()).audioMixer, mixer);
    } finally { await studio.close(); }
  });
});

test("interface edita ganho e mute e restaura valores ao reabrir", { timeout: 45000 }, async t => {
  const { resolveChrome } = await import("@frankframes/engine");
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const puppeteer = (await import("puppeteer-core")).default;
  await withTempDir("ff-mixer-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="2"></audio></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.waitForSelector('#mixerTracks input[type=number]');
      await page.evaluate(() => {
        const gain = document.querySelector('#mixerTracks input[type=number]') as HTMLInputElement;
        const mute = document.querySelector('#mixerTracks input[type=checkbox]') as HTMLInputElement;
        gain.value = '0.5'; gain.dispatchEvent(new Event('change'));
        mute.click();
      });
      await page.waitForFunction(async () => {
        const mixer = (await (await fetch('/api/composition')).json()).audioMixer?.[0];
        return mixer?.gain === 0.5 && mixer?.mute === true;
      });
      await page.reload();
      await page.waitForFunction(() => (document.querySelector('#mixerTracks input[type=checkbox]') as HTMLInputElement)?.checked);
      assert.equal(await page.$eval('#mixerTracks input[type=number]', el => (el as HTMLInputElement).value), '0.5');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("API recusa mixer em composição com subcomposição", async () => {
  await withTempDir("ff-mixer-sub-", async dir => {
    const entry = join(dir, 'index.html');
    const html = '<main data-composition-id="c" data-duration="2"><div data-composition-src="child.html" data-duration="1"></div></main>';
    await writeFile(entry, html);
    const studio = await startStudio({ entry });
    try {
      const info = await (await fetch(new URL('/api/composition', studio.url))).json() as any;
      const response = await fetch(new URL('/api/composition', studio.url), { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({ revision:info.revision, audioMixer:[] }) });
      assert.equal(response.status, 400);
      assert.match(await response.text(), /E_AUDIO_MIXER_INVALID/);
      assert.equal(await readFile(entry, 'utf8'), html);
    } finally { await studio.close(); }
  });
});



test("preview serve amostras atualizadas após mixer, histórico e edição externa", { timeout: 60000 }, async () => {
  await withTempDir("ff-mixer-preview-", async dir => {
    const rate = 8000, samples = rate * 2;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
    await writeFile(join(dir, "tone.wav"), wav);
    const entry = join(dir, "index.html");
    await writeFile(entry, '<html><head></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2"><audio data-clip-id="a" src="tone.wav" data-duration="2"></audio></main></body></html>');
    let studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const get = async () => await (await fetch(new URL("/api/composition", studio.url))).json() as any;
    const level = async () => {
      const html = await (await fetch(new URL("/preview", studio.url))).text();
      const match = /window\.__ffPreviewAudio=(\{[^;]*\});/.exec(html);
      assert.ok(match, "preview deve incluir áudio");
      const config = JSON.parse(match[1]!); assert.ok(config.src, JSON.stringify(config));
      const response = await fetch(new URL(config.src, studio.url)); assert.equal(response.status, 200);
      const data = Buffer.from(await response.arrayBuffer());
      const pos = data.indexOf("data", 12, "ascii"); assert.ok(pos > 0);
      let sum = 0; for (let i = pos + 8; i + 1 < data.length; i += 2) sum += Math.abs(data.readInt16LE(i));
      return sum;
    };
    try {
      const full = await level(); assert.ok(full > 100000);
      const mixer = (gain: number, mute: boolean) => [{ group: "audio", track: 0, gain, mute }];
      assert.equal((await post("/api/composition", { revision: (await get()).revision, audioMixer: mixer(0.5, false) })).status, 200);
      const half = await level(); assert.ok(half / full > 0.95 && half / full < 1.05, `normalização: ${half}/${full}`);
      assert.equal((await post("/api/composition", { revision: (await get()).revision, audioMixer: mixer(0.5, true) })).status, 200);
      assert.equal(await level(), 0);
      assert.equal((await post("/api/undo", {})).status, 200); assert.equal(await level(), half);
      assert.equal((await post("/api/redo", {})).status, 200); assert.equal(await level(), 0);
      const stale = (await get()).revision;
      await writeFile(entry, (await readFile(entry, "utf8")).replace('data-duration="2"', 'data-duration="2.1"'));
      assert.equal((await post("/api/composition", { revision: stale, audioMixer: mixer(1, false) })).status, 409);
      await studio.close(); studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
      assert.equal(await level(), 0); assert.equal((await get()).audioMixer[0].mute, true);
    } finally { await studio.close(); }
  });
});

test("prévia normalizada preserva proporção de V0 e A0, histórico e reabertura", { timeout: 120000 }, async () => {
  await withTempDir("ff-mixer-frequencies-", async dir => {
    const rate = 8000, samples = rate * 3;
    const tone = (frequency: number) => {
      const wav = Buffer.alloc(44 + samples * 2);
      wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
      wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
      for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(6000 * Math.sin(2 * Math.PI * frequency * i / rate)), 44 + i * 2);
      return wav;
    };
    await writeFile(join(dir, "visual.wav"), tone(440));
    await writeFile(join(dir, "audio.wav"), tone(880));
    const { ffmpeg } = await resolveFfmpeg();
    execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=64x64:rate=1:duration=3", "-i", join(dir, "visual.wav"), "-c:v", "mpeg4", "-c:a", "aac", "-shortest", "-y", join(dir, "visual.mp4")]);
    const entry = join(dir, "index.html");
    await writeFile(entry, '<html><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3"><video data-clip-id="v" src="visual.mp4" data-duration="3"></video><audio data-clip-id="a" src="audio.wav" data-duration="3"></audio><div data-clip-id="caption" data-duration="3">Legenda preservada</div></main></body></html>');
    let studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const get = async () => (await (await fetch(new URL("/api/composition", studio.url))).json()) as any;
    const levels = async () => {
      const html = await (await fetch(new URL("/preview", studio.url))).text();
      const match = /window\.__ffPreviewAudio=(\{[^;]*\});/.exec(html); assert.ok(match);
      const config = JSON.parse(match[1]!); assert.ok(config.src, JSON.stringify(config));
      const response = await fetch(new URL(config.src, studio.url)); assert.equal(response.status, 200);
      const data = Buffer.from(await response.arrayBuffer());
      const pos = data.indexOf("data", 12, "ascii"); assert.ok(pos > 0);
      const frequencyLevel = (frequency: number) => {
        let real = 0, imaginary = 0; const start = 24000, count = 48000;
        for (let i = 0; i < count; i++) {
          const sample = data.readInt16LE(pos + 8 + (start + i) * 4);
          real += sample * Math.cos(2 * Math.PI * frequency * i / 48000);
          imaginary += sample * Math.sin(2 * Math.PI * frequency * i / 48000);
        }
        return Math.hypot(real, imaginary) / count;
      };
      return [frequencyLevel(440), frequencyLevel(880)];
    };
    const mixer = (gain: number, mute: boolean) => [{ group: "visual", track: 0, gain, mute }, { group: "audio", track: 0, gain: 1, mute: false }];
    try {
      const before = await levels(); assert.ok(before[0]! > 100 && before[1]! > 100, String(before));
      assert.equal((await post("/api/composition", { revision: (await get()).revision, audioMixer: mixer(0.5, false) })).status, 200);
      const reduced = await levels();
      const ratio = (reduced[0]! / reduced[1]!) / (before[0]! / before[1]!);
      assert.ok(ratio > 0.43 && ratio < 0.57, `proporção: ${ratio}`);
      assert.equal((await post("/api/composition", { revision: (await get()).revision, audioMixer: mixer(0.5, true) })).status, 200);
      const muted = await levels(); assert.ok(muted[0]! < muted[1]! * 0.01, String(muted));
      assert.equal((await post("/api/undo", {})).status, 200); assert.deepEqual(await levels(), reduced);
      assert.equal((await post("/api/redo", {})).status, 200); assert.deepEqual(await levels(), muted);
      assert.match(await readFile(entry, "utf8"), /Legenda preservada/);
      await studio.close(); studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
      assert.deepEqual(await levels(), muted); assert.match(await readFile(entry, "utf8"), /Legenda preservada/);
    } finally { await studio.close(); }
  });
});
