import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { buildCaptionComposition, resolveFfmpeg } from "@frankframes/producer";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

/** Soma somente o chunk PCM; WAV pode ter metadados depois do áudio. */
function pcm16Level(wav: Buffer): number {
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4), end = offset + 8 + size;
    assert.ok(end <= wav.length, "chunk WAV truncado");
    if (wav.toString("ascii", offset, offset + 4) === "data") {
      assert.equal(size % 2, 0);
      let sum = 0;
      for (let i = offset + 8; i < end; i += 2) sum += Math.abs(wav.readInt16LE(i));
      return sum;
    }
    offset = end + (size % 2);
  }
  throw new Error("chunk de áudio WAV ausente");
}

test("atalhos de mute e solo atuam só na faixa selecionada e são reversíveis", { timeout: 45000 }, async t => {
  const { resolveChrome } = await import("@frankframes/engine");
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const puppeteer = (await import("puppeteer-core")).default;
  await withTempDir("ff-mixer-shortcuts-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, `<main data-composition-id="c" data-duration="2" data-audio-mixer='[{"group":"audio","track":0,"gain":0.5,"mute":false},{"group":"audio","track":1,"gain":0.7,"mute":true},{"group":"visual","track":0,"gain":0.8,"mute":false}]'><video data-clip-id="v" src="v.mp4" data-has-audio="true" data-duration="2" data-track="0"></video><audio data-clip-id="a" src="a.wav" data-duration="2" data-track="0"></audio><audio data-clip-id="b" src="b.wav" data-duration="2" data-track="1"></audio></main>`);
    const studio = await startStudio({ entry, rememberProject: false });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.setRequestInterception(true);
      page.on("request", request => { if (new URL(request.url()).pathname === "/preview") void request.respond({ status: 200, contentType: "text/html", body: "<!doctype html>" }); else void request.continue(); });
      await page.goto(studio.url);
      await page.focus('.clip-bar[data-clip-id="a"]'); await page.keyboard.press("Enter");
      await page.waitForSelector('.clip-bar[data-clip-id="a"][aria-pressed="true"]');
      const mixer = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as { audioMixer: Array<{ group: string; track: number; gain: number; mute: boolean; solo?: boolean }> }).audioMixer;
      const sendKey = async (key: "m", shift = false) => {
        const saved = page.waitForResponse(r => r.url().endsWith("/api/composition") && r.request().method() === "POST", { timeout: 5000 });
        if (shift) await page.keyboard.down("Shift");
        try { await page.keyboard.press(key); } finally { if (shift) await page.keyboard.up("Shift"); }
        assert.equal((await saved).status(), 200);
        await page.waitForSelector('#undoButton:not([disabled])');
      };
      const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
      await frame.waitForSelector('body');
      await frame.evaluate(() => { const input = document.createElement("input"); input.id = "author-input"; document.body.append(input); input.focus(); });
      await page.keyboard.type("m");
      assert.equal(await frame.$eval('#author-input', input => (input as HTMLInputElement).value), "m");
      assert.equal((await mixer()).find(x => x.group === "audio" && x.track === 0)?.mute, false);
      await frame.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
      await sendKey("m");
      let tracks = await mixer();
      assert.deepEqual(tracks.find(x => x.group === "audio" && x.track === 0), { group: "audio", track: 0, gain: 0.5, mute: true });
      assert.deepEqual(tracks.find(x => x.track === 1), { group: "audio", track: 1, gain: 0.7, mute: true });
      assert.deepEqual(tracks.find(x => x.group === "visual" && x.track === 0), { group: "visual", track: 0, gain: 0.8, mute: false });
      const refreshed = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(refreshed);
      await refreshed.waitForSelector('body');
      await refreshed.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
      await sendKey("m", true);
      tracks = await mixer(); assert.equal(tracks.find(x => x.group === "audio" && x.track === 0)?.solo, true);
      assert.equal(tracks.find(x => x.track === 1)?.solo, undefined);
      await page.keyboard.down("Control"); await page.keyboard.press("z"); await page.keyboard.up("Control");
      await page.waitForFunction(async () => !(await (await fetch('/api/composition')).json()).audioMixer.find((x: any) => x.group === 'audio' && x.track === 0)?.solo);
      tracks = await mixer(); assert.equal(tracks.find(x => x.group === "audio" && x.track === 0)?.mute, true);
      await page.waitForSelector('#undoButton:not([disabled])');
      let savedCount = 0;
      const bothSaved = new Promise<void>(resolve => page.on("response", response => {
        if (response.url().endsWith("/api/composition") && response.request().method() === "POST" && ++savedCount === 2) resolve();
      }));
      await page.evaluate(() => {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }));
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }));
      });
      await bothSaved;
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer.find((x: any) => x.group === 'audio' && x.track === 0)?.mute === true);
      assert.equal((await mixer()).find(x => x.track === 1)?.mute, true);
      await page.waitForSelector('#undoButton:not([disabled])');
      await page.focus('.clip-bar[data-clip-id="v"]'); await page.keyboard.press("Enter");
      await page.waitForSelector('.clip-bar[data-clip-id="v"][aria-pressed="true"]');
      await sendKey("m");
      tracks = await mixer();
      assert.equal(tracks.find(x => x.group === "visual" && x.track === 0)?.mute, true);
      assert.equal(tracks.find(x => x.group === "audio" && x.track === 0)?.mute, true);
      const before = await readFile(entry, "utf8");
      await page.evaluate(() => { const input = document.createElement("input"); document.body.append(input); input.focus(); });
      await page.keyboard.type("m");
      assert.equal(await readFile(entry, "utf8"), before, "digitação não altera o mixer");
    } finally { await browser.close(); await studio.close(); }
  });
});

test("fades por faixa são atômicos, versionados e persistem no histórico", async () => {
  await withTempDir("ff-track-fades-", async dir => {
    const entry = join(dir, "index.html");
    const html = '<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="2"></audio><audio data-clip-id="b" src="b.wav" data-start="2" data-duration="1"></audio></main>';
    await writeFile(entry, html);
    let studio = await startStudio({ entry });
    try {
      const get = async () => await (await fetch(new URL('/api/composition', studio.url))).json() as any;
      const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
      const rev = (await get()).revision;
      assert.equal((await post('/api/clips/fade-track', {track:0, fadeIn:1.5, fadeOut:0, revision:rev})).status, 400);
      assert.equal(await readFile(entry, 'utf8'), html);
      assert.equal((await post('/api/clips/fade-track', {track:0, fadeIn:0.5, fadeOut:0.25, revision:rev})).status, 200);
      const changed = await readFile(entry, 'utf8');
      assert.equal((changed.match(/data-fade-in="0.5"/g) ?? []).length, 2);
      assert.equal((await post('/api/clips/fade-track', {track:0, fadeIn:0, fadeOut:0, revision:rev})).status, 409);
      assert.equal((await post('/api/undo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), html);
      assert.equal((await post('/api/redo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), changed);
      await studio.close(); studio = await startStudio({entry});
      assert.equal(await readFile(entry, 'utf8'), changed);
    } finally { await studio.close(); }
  });
});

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
      const mixer = [{group:'visual',track:0,gain:0.5,mute:false,solo:true},{group:'audio',track:0,gain:2,mute:true}];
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
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.setViewport({ width: 1600, height: 900 });
      await page.goto(studio.url);
      await page.waitForSelector('#mixerTracks input[type=number]');
      await page.click('details.mixer-panel summary');
      await page.type('[data-track-fade-in]', '0.5');
      await page.type('[data-track-fade-out]', '0.25');
      await page.locator('#mixerTracks fieldset button').click();
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).clips?.some((c: any) => c.id === 'a' && c.fadeIn === 0.5 && c.fadeOut === 0.25));
      await page.waitForFunction(() => (document.querySelector('[data-track-fade-in]') as HTMLInputElement)?.value === '');
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement)?.disabled);
      if (!await page.$eval('details.mixer-panel', el => (el as HTMLDetailsElement).open)) await page.click('details.mixer-panel summary');
      await page.locator('#audioNormalization').click();
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioNormalization === false);
      await page.reload();
      await page.waitForFunction(() => (document.querySelector('#audioNormalization') as HTMLInputElement)?.checked === false);
      await page.click('details.mixer-panel summary');
      await page.locator('#audioNormalization').click();
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioNormalization === true);

      const imported = await page.evaluate(async () => {
        const response = await fetch('/api/media?name=legendas.srt', { method: 'POST', body: '1\n00:00:00,000 --> 00:00:02,000\nLegenda\n' });
        return { status: response.status, body: await response.text() };
      });
      assert.equal(imported.status, 200, imported.body);
      await page.reload();
      await page.waitForSelector('#mixerTracks input[type=number]');
      if (!await page.$eval('details.mixer-panel', el => (el as HTMLDetailsElement).open)) await page.click('details.mixer-panel summary');
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement)?.disabled);
      await page.evaluate(() => {
        const gain = document.querySelector('#mixerTracks input[type=number]') as HTMLInputElement;
        gain.value = '0.5'; gain.dispatchEvent(new Event('change'));
      });
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.[0]?.gain === 0.5);
      await page.waitForFunction(() => (document.querySelector('#mixerTracks input[data-mixer-db]') as HTMLInputElement)?.value === '-6.021');
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement)?.disabled);
      await page.evaluate(() => {
        const db = document.querySelector('#mixerTracks input[data-mixer-db]') as HTMLInputElement;
        db.value = '-6'; db.dispatchEvent(new Event('change'));
      });
      await page.waitForFunction(async () => Math.abs((await (await fetch('/api/composition')).json()).audioMixer?.[0]?.gain - 10 ** (-6 / 20)) < 1e-12);
      await page.waitForFunction(() => (document.querySelector('#mixerTracks input[data-mixer-db]') as HTMLInputElement)?.value === '-6');
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement)?.disabled);
      await page.evaluate(() => {
        const gain = document.querySelector('#mixerTracks input[type=number]') as HTMLInputElement;
        gain.value = '0.5'; gain.dispatchEvent(new Event('change'));
      });
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.[0]?.gain === 0.5);
      await page.waitForFunction(() => (document.querySelector('#mixerTracks input[data-mixer-db]') as HTMLInputElement)?.value === '-6.021');
      await page.locator('#mixerTracks fieldset input[data-mixer-mute]').click();
      await page.waitForFunction(async () => {
        const mixer = (await (await fetch('/api/composition')).json()).audioMixer?.[0];
        return mixer?.gain === 0.5 && mixer?.mute === true;
      });
      await page.waitForFunction(() => (document.querySelector('#mixerTracks input[data-mixer-mute]') as HTMLInputElement)?.checked);
      await page.locator('#mixerTracks input[data-mixer-solo]').click();
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.[0]?.solo === true);
      await page.reload();
      await page.waitForFunction(() => (document.querySelector('#mixerTracks input[data-mixer-solo]') as HTMLInputElement)?.checked);
      await page.waitForFunction(() => (document.querySelector('#mixerTracks fieldset input[data-mixer-mute]') as HTMLInputElement)?.checked);
      assert.equal(await page.$eval('#mixerTracks input[type=number]', el => (el as HTMLInputElement).value), '0.5');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("API grava mixer com legendas e valida o áudio das subcomposições antes de salvar", async () => {
  await withTempDir("ff-mixer-sub-", async dir => {
    const entry = join(dir, 'index.html');
    const child = join(dir, 'child.html');
    const html = '<main data-composition-id="c" data-duration="2"><audio data-clip-id="voz" data-duration="2" src="voz.wav"></audio><div data-composition-src="child.html" data-duration="1"></div></main>';
    const captions = buildCaptionComposition([{ start: 0, end: 1, text: 'Legendas junto com o mixer' }]);
    await writeFile(entry, html);
    await writeFile(child, captions);
    let studio = await startStudio({ entry });
    try {
      const get = async () => await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string; audioMixer: unknown[] };
      const post = (path: string, body: object) => fetch(new URL(path, studio.url), { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
      const mixer = [{ group: 'audio', track: 0, gain: 0.5, mute: false, solo: true }];
      const accepted = await post('/api/composition', { revision: (await get()).revision, audioMixer: mixer });
      assert.equal(accepted.status, 200, await accepted.text());
      assert.deepEqual((await get()).audioMixer, mixer);
      assert.equal(await readFile(child, 'utf8'), captions);
      assert.equal((await post('/api/undo', {})).status, 200);
      assert.equal(await readFile(entry, 'utf8'), html);

      await writeFile(child, '<main data-composition-id="filho" data-duration="1"><audio src="musica.wav" data-duration="1"></audio></main>');
      const response = await post('/api/composition', { revision: (await get()).revision, audioMixer: mixer });
      assert.equal(response.status, 400);
      assert.match(await response.text(), /E_AUDIO_MIXER_INVALID/);
      assert.equal(await readFile(entry, 'utf8'), html);

      await writeFile(child, captions);
      assert.equal((await post('/api/redo', {})).status, 200);
      await studio.close();
      studio = await startStudio({ entry });
      assert.deepEqual((await get()).audioMixer, mixer);
      assert.equal(await readFile(child, 'utf8'), captions);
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
      return pcm16Level(data);
    };
    try {
      const full = await level(); assert.ok(full > 100000);
      const revision = (await get()).revision;
      const results = await Promise.all([post("/api/composition", { revision, audioNormalization: false }), post("/api/composition", { revision, audioNormalization: false })]);
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      const raw = await level(); assert.notEqual(raw, full);
      assert.equal((await post("/api/undo", {})).status, 200); assert.equal(await level(), full);
      assert.equal((await post("/api/redo", {})).status, 200); assert.equal(await level(), raw);
      await studio.close(); studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
      assert.equal((await get()).audioNormalization, false); assert.equal(await level(), raw);
      assert.equal((await post("/api/composition", { revision: (await get()).revision, audioNormalization: true })).status, 200);
      assert.equal(await level(), full);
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

test("mute de voz no mixer restaura música na pré-escuta e participa do histórico", { timeout: 120000 }, async t => {
  const { resolveChrome } = await import("@frankframes/engine");
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const { ffmpeg } = await resolveFfmpeg();
  const puppeteer = (await import("puppeteer-core")).default;
  await withTempDir("ff-duck-ui-", async dir => {
    execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3", "-y", join(dir, "music.wav")]);
    execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "1", "-y", join(dir, "voice.wav")]);
    const entry = join(dir, "index.html");
    await writeFile(entry, '<html><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="music" src="music.wav" data-duration="3" data-audio-role="music" data-track="0"></audio><audio data-clip-id="voice" src="voice.wav" data-start="1" data-duration="1" data-audio-role="voice" data-track="1"></audio></main></body></html>');
    const studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    const ratio = async () => {
      const html = await (await fetch(new URL('/preview', studio.url))).text();
      const match = /window\.__ffPreviewAudio=(\{[^;]*\});/.exec(html); assert.ok(match);
      const data = Buffer.from(await (await fetch(new URL(JSON.parse(match[1]!).src, studio.url))).arrayBuffer());
      const pos = data.indexOf('data', 12, 'ascii'); assert.ok(pos > 0);
      const level = (start: number) => { let sum = 0; for (let i = start * 48000; i < (start + 0.2) * 48000; i++) sum += Math.abs(data.readInt16LE(pos + 8 + i * 4)); return sum; };
      return level(1.4) / level(0.3);
    };
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setViewport({ width: 1600, height: 900 }); await page.goto(studio.url);
      await page.waitForSelector('#mixerTracks fieldset input[data-mixer-mute]');
      await page.click('details.mixer-panel summary');
      const before = await ratio(); assert.ok(before < 0.5, String(before));
      const boxes = await page.$$('#mixerTracks fieldset input[data-mixer-mute]'); assert.equal(boxes.length, 2); await boxes[1]!.click();
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.some((x: any) => x.track === 1 && x.mute));
      const after = await ratio(); assert.ok(after > 0.9 && after < 1.1, String(after));
      assert.equal((await fetch(new URL('/api/undo', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 200);
      assert.ok((await ratio()) < 0.5);
      assert.equal((await fetch(new URL('/api/redo', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 200);
      assert.ok((await ratio()) > 0.9);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("fades da faixa visual verificam áudio, preservam clips e histórico", { timeout: 90000 }, async t => {
  const { resolveChrome } = await import("@frankframes/engine");
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const { ffmpeg } = await resolveFfmpeg();
  const puppeteer = (await import("puppeteer-core")).default;
  await withTempDir("ff-visual-fades-", async dir => {
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-y", join(dir, "tone.wav")]);
    const entry = join(dir, "index.html");
    const html = '<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2"><video data-clip-id="v" src="tone.wav" data-duration="2"></video><video data-clip-id="silent" src="tone.wav" data-has-audio="false" data-duration="2"></video></main>';
    await writeFile(entry, html);
    let studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const get = async () => (await (await fetch(new URL('/api/composition', studio.url))).json()) as any;
    try {
      const rev = (await get()).revision;
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setViewport({ width: 1600, height: 900 }); await page.goto(studio.url);
      await page.click('details.mixer-panel summary'); await page.waitForSelector('[data-track-fade-in]');
      await page.type('[data-track-fade-in]', '0.5'); await page.type('[data-track-fade-out]', '0.5'); await page.click('#mixerTracks fieldset button');
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).clips?.some((c: any) => c.id === 'v' && c.fadeIn === 0.5));
      const changed = await readFile(entry, 'utf8'); assert.match(changed, /data-fade-in="0.5"/); assert.match(changed, /<video data-clip-id="silent" src="tone.wav" data-has-audio="false" data-duration="2">/);
      assert.equal((await post('/api/clips/fade-track', { group:'visual', track:0, fadeIn:0, fadeOut:0, revision:rev })).status, 409);
      assert.equal((await post('/api/clips/fade-track', { group:'visual', track:0, fadeIn:0, fadeOut:0, revision:(await get()).revision })).status, 400);
      assert.equal(await readFile(entry, 'utf8'), changed);
      assert.equal((await post('/api/clips/fade-track', { group:'visual', track:0, fadeIn:0, fadeOut:0, replaceExisting:'true', revision:(await get()).revision })).status, 400);
      assert.equal((await post('/api/clips/fade-track', { group:'visual', track:0, fadeIn:0, fadeOut:0, replaceExisting:true, revision:rev })).status, 409);
      assert.equal((await post('/api/clips/fade-track', { group:'visual', track:0, fadeIn:0.1, fadeOut:0.1, replaceExisting:true, revision:(await get()).revision })).status, 200);
      assert.match(await readFile(entry, 'utf8'), /data-fade-in="0.1"/);
      assert.equal((await post('/api/undo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), changed);
      await page.waitForSelector('[data-track-fade-replace]');
      await page.click('[data-track-fade-replace]');
      await page.$eval('[data-track-fade-in]', (e) => { (e as HTMLInputElement).value = '0.2'; });
      await page.$eval('[data-track-fade-out]', (e) => { (e as HTMLInputElement).value = '0.3'; });
      await page.click('#mixerTracks fieldset button');
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).clips?.some((c: any) => c.id === 'v' && c.fadeIn === 0.2));
      const replaced = await readFile(entry, 'utf8'); assert.match(replaced, /data-fade-out="0.3"/); assert.match(replaced, /<video data-clip-id="silent" src="tone.wav" data-has-audio="false" data-duration="2">/);
      assert.equal((await post('/api/undo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), changed);
      assert.equal((await post('/api/redo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), replaced);
      assert.equal((await post('/api/undo', {})).status, 200);
      assert.equal((await post('/api/undo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), html);
      assert.equal((await post('/api/redo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), changed);
      await studio.close(); studio = await startStudio({ entry, audioCacheDir: join(dir, 'cache') }); assert.equal(await readFile(entry, 'utf8'), changed);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("limpar solos preserva o mixer e desfaz em uma operação", { timeout: 45000 }, async t => {
  const { resolveChrome } = await import("@frankframes/engine");
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const puppeteer = (await import("puppeteer-core")).default;
  await withTempDir("ff-clear-solos-", async dir => {
    const entry = join(dir, "index.html");
    const mixer = [{group:"audio",track:0,gain:0.5,mute:false,solo:true},{group:"audio",track:1,gain:2,mute:true,solo:true}];
    await writeFile(entry, `<main data-composition-id="c" data-duration="2" data-audio-mixer='${JSON.stringify(mixer)}'><audio data-clip-id="a" src="a.wav" data-duration="2"></audio><audio data-clip-id="b" src="b.wav" data-duration="2" data-track="1"></audio></main>`);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.setViewport({ width: 1600, height: 900 });
      await page.goto(studio.url);
      await page.waitForSelector('#mixerTracks input[type=number]');
      await page.click('details.mixer-panel summary');
      await page.waitForSelector('#clearMixerSolos', {timeout: 5000});
      await page.click('#clearMixerSolos');
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.every((x: any) => !x.solo));
      const get = async () => (await (await fetch(new URL('/api/composition', studio.url))).json() as any).audioMixer;
      assert.deepEqual(await get(), mixer.map(({solo, ...rest}) => rest));
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement).disabled);
      const undoResponse = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.$eval('#undoButton', button => (button as HTMLButtonElement).click());
      assert.equal((await undoResponse).status(), 200);
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.every((x: any) => x.solo));
      assert.deepEqual(await get(), mixer);
      await page.waitForFunction(() => !(document.querySelector('#redoButton') as HTMLButtonElement).disabled);
      const redoResponse = page.waitForResponse(r => r.url().endsWith('/api/redo') && r.request().method() === 'POST');
      await page.$eval('#redoButton', button => (button as HTMLButtonElement).click());
      assert.equal((await redoResponse).status(), 200);
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.every((x: any) => !x.solo));
      assert.deepEqual(await get(), mixer.map(({solo, ...rest}) => rest));
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement).disabled && (document.querySelector('#redoButton') as HTMLButtonElement).disabled);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("reativar faixas preserva mixer e amostras, histórico e reabertura", { timeout: 90000 }, async t => {
  const { resolveChrome } = await import("@frankframes/engine");
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const { ffmpeg } = await resolveFfmpeg();
  const puppeteer = (await import("puppeteer-core")).default;
  await withTempDir("ff-unmute-", async dir => {
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-y", join(dir, "tone.wav")]);
    const entry = join(dir, "index.html");
    const mixer = [{group:"audio",track:0,gain:0.5,mute:true,solo:true},{group:"visual",track:9,gain:2,mute:true}];
    await writeFile(entry, `<main data-composition-id="c" data-duration="2" data-audio-normalization="false" data-audio-mixer='${JSON.stringify(mixer)}'><audio data-clip-id="a" src="tone.wav" data-duration="2"></audio></main>`);
    let studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    const get = async () => (await (await fetch(new URL('/api/composition', studio.url))).json()) as any;
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const level = async () => {
      const html = await (await fetch(new URL('/preview', studio.url))).text();
      const match = /window\.__ffPreviewAudio=(\{[^;]*\});/.exec(html); assert.ok(match);
      const data = Buffer.from(await (await fetch(new URL(JSON.parse(match[1]!).src, studio.url))).arrayBuffer());
      return pcm16Level(data);
    };
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setViewport({ width: 1600, height: 900 }); await page.goto(studio.url); await page.click('details.mixer-panel summary');
      assert.equal(await level(), 0);
      const stale = (await get()).revision;
      await page.waitForFunction(() => {
        const button = document.querySelector('#clearMixerMutes') as HTMLButtonElement | null;
        return button && !button.disabled;
      });
      await page.click('#clearMixerMutes');
      await page.waitForFunction(async () => (await (await fetch('/api/composition')).json()).audioMixer?.every((x: any) => !x.mute));
      const changed = await get(); assert.deepEqual(changed.audioMixer, mixer.map(x => ({...x, mute:false})));
      const audible = await level(); assert.ok(audible > 100000);
      assert.equal((await post('/api/composition', {revision:stale,audioMixer:mixer})).status, 409);
      assert.equal((await post('/api/undo', {})).status, 200); assert.equal(await level(), 0);
      assert.equal((await post('/api/redo', {})).status, 200); assert.equal(await level(), audible);
      await studio.close(); studio = await startStudio({ entry, audioCacheDir: join(dir, 'cache') });
      assert.deepEqual((await get()).audioMixer, changed.audioMixer); assert.equal(await level(), audible);
    } finally { await browser.close(); await studio.close(); }
  });
});
