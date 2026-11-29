import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveFfmpeg } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("cenas do trecho respeitam offset e velocidade e marcadores sobrevivem à reabertura", async (t) => {
  let ffmpeg: string;
  try { ({ ffmpeg } = await resolveFfmpeg()); } catch (e) { return t.skip(`FFmpeg indisponível: ${(e as Error).message}`); }
  await withTempDir("ff-scenes-", async (dir) => {
    const video = join(dir, "source.mp4");
    const generated = spawnSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=10:d=2", "-f", "lavfi", "-i", "color=white:s=160x90:r=10:d=2", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libopenh264", video]);
    assert.equal(generated.status, 0, generated.stderr.toString());
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="6"><video data-clip-id="v" data-start="1" data-duration="1.5" data-offset="1" data-playback-rate="2" src="source.mp4"></video></main>');
    let studio = await startStudio({ entry });
    try {
      const url = (path: string) => new URL(path, studio.url);
      const response = await fetch(url('/api/scenes/v'));
      const result = await response.json() as { times: number[]; route: string; message?: string };
      assert.equal(response.status, 200, result.message ?? "falha na API");
      assert.equal(result.times.length, 1);
      assert.ok(Math.abs(result.times[0]! - 1.5) < 0.06, JSON.stringify(result));
      assert.match(result.route, /NVIDIA Vulkan/);
      const info = await (await fetch(url('/api/composition'))).json() as { revision: string };
      const saved = await fetch(url('/api/composition'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markers: result.times, revision: info.revision }) });
      assert.equal(saved.status, 200);
      const stale = await fetch(url('/api/composition'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markers: [], revision: info.revision }) });
      assert.equal(stale.status, 409);
      assert.deepEqual((await (await fetch(url('/api/composition'))).json() as { markers: number[] }).markers, result.times);
      await fetch(url('/api/undo'), { method: 'POST' });
      const undone = await (await fetch(url('/api/composition'))).json() as { markers: number[] };
      assert.deepEqual(undone.markers, []);
      await fetch(url('/api/redo'), { method: 'POST' });
      await studio.close();
      studio = await startStudio({ entry });
      const reopened = await (await fetch(url('/api/composition'))).json() as { markers: number[] };
      assert.equal(reopened.markers.length, 1);
    } finally { await studio.close(); }
  });
});

import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("botão de cenas salva, desfaz e reabre marcadores em mídia real", async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-scenes-ui-", async (dir) => {
    const video = join(dir, "source.mp4");
    const generated = spawnSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=10:d=2", "-f", "lavfi", "-i", "color=white:s=160x90:r=10:d=2", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libopenh264", video]);
    assert.equal(generated.status, 0, generated.stderr.toString());
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="6"><video data-clip-id="v" data-start="1" data-duration="1.5" data-offset="1" data-playback-rate="2" src="source.mp4"></video></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="v"]').click();
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#detectScenes')!.disabled);
      const saved = page.waitForResponse(r => r.url().endsWith('/api/composition') && r.request().method() === 'POST');
      await page.click('#detectScenes');
      assert.equal((await saved).status(), 200);
      await page.waitForSelector('.timeline-marker');
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo'));
      await page.click('#undoButton');
      assert.equal((await undo).status(), 200);
      await page.waitForFunction(() => !document.querySelector('.timeline-marker'));
      const redo = page.waitForResponse(r => r.url().endsWith('/api/redo'));
      await page.click('#redoButton');
      assert.equal((await redo).status(), 200);
      await page.waitForSelector('.timeline-marker');
      await page.reload();
      await page.waitForSelector('.timeline-marker');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("preview distingue vídeo mudo de vídeo com áudio após reabertura", async t => {
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-preview-stream-", async dir => {
    for (const sound of [false, true]) {
      const args = ["-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=10:d=1", ...(sound ? ["-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac"] : []), "-c:v", "libopenh264", join(dir, sound ? "sound.mp4" : "silent.mp4")];
      const result = spawnSync(ffmpeg, args); assert.equal(result.status, 0, result.stderr.toString());
    }
    const entry = join(dir, "index.html");
    for (const sound of [false, true]) {
      await writeFile(entry, `<main data-composition-id="test" data-width="160" data-height="90" data-fps="10" data-duration="1"><video src="${sound ? "sound" : "silent"}.mp4" data-duration="1"></video></main>`);
      for (let i = 0; i < 2; i++) {
        const studio = await startStudio({ entry, audioCacheDir: join(dir, "cache") });
        try {
          const response = await fetch(new URL("preview", studio.url));
          const html = await response.text(); assert.equal(response.status, 200); assert.doesNotMatch(html, /window\.__ffPreviewAudio=\{[^;]*E_PREVIEW_AUDIO/);
          const match = html.match(/\/__ff_audio\/[0-9a-f]{64}\.wav/);
          assert.equal(!!match, sound);
          if (match) {
            const wav = await fetch(new URL(match[0], studio.url)); assert.equal(wav.status, 200);
            const decoded = spawnSync(ffmpeg, ["-v", "error", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "pipe:1"], { input: Buffer.from(await wav.arrayBuffer()) });
            assert.equal(decoded.status, 0, decoded.stderr.toString()); assert.ok(decoded.stdout.some(byte => byte !== 0), "o mix contém som");
          }
        } finally { await studio.close(); }
      }
    }
  });
});
import { mkdir, symlink } from "node:fs/promises";

test("cenas rejeitam mídia em junction para fora do projeto", async () => {
  await withTempDir("ff-scenes-escape-", async base => {
    const project = join(base, "project"), outside = join(base, "outside");
    await mkdir(project); await mkdir(outside);
    await writeFile(join(outside, "source.mp4"), "external");
    await symlink(outside, join(project, "link"), process.platform === "win32" ? "junction" : "dir");
    const entry = join(project, "index.html");
    await writeFile(entry, '<main data-composition-id="c" data-duration="3"><video data-clip-id="v" data-duration="2" src="link/source.mp4"></video></main>');
    const studio = await startStudio({ entry });
    try {
      const response = await fetch(new URL('/api/scenes/v', studio.url));
      assert.equal(response.status, 400);
      assert.equal((await response.json() as { code: string }).code, 'E_PATH_UNSAFE');
    } finally { await studio.close(); }
  });
});

test("cenas rejeitam IDs homônimos em composições distintas", async () => {
  await withTempDir("ff-scenes-ambiguous-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="c" data-duration="8"><div data-composition-id="a" data-start="0" data-duration="3"><video data-clip-id="v" data-duration="2" src="source.mp4"></video></div><div data-composition-id="b" data-start="4" data-duration="3"><video data-clip-id="v" data-duration="2" src="source.mp4"></video></div></main>');
    const studio = await startStudio({ entry });
    try {
      const response = await fetch(new URL('/api/scenes/v', studio.url));
      assert.equal(response.status, 400);
      assert.equal((await response.json() as { code: string }).code, 'E_SCENES_UNSUPPORTED');
    } finally { await studio.close(); }
  });
});

test("cenas recusam fontes homônimas em subcomposições quando não há origem segura", async () => {
  await withTempDir("ff-scenes-nested-", async dir => {
    for (const name of ['a', 'b']) {
      await mkdir(join(dir, name));
      await writeFile(join(dir, name, 'source.mp4'), name);
      await writeFile(join(dir, name, 'index.html'), `<main data-composition-id="${name}" data-duration="3"><video data-clip-id="${name}video" data-duration="2" src="source.mp4"></video></main>`);
    }
    const entry = join(dir, 'index.html');
    await writeFile(entry, '<main data-composition-id="c" data-duration="8"><div data-composition-id="a" data-composition-src="a/index.html" data-start="0" data-duration="3"><video data-clip-id="avideo" data-duration="2" src="source.mp4"></video></div><div data-composition-id="b" data-composition-src="b/index.html" data-start="4" data-duration="3"><video data-clip-id="bvideo" data-duration="2" src="source.mp4"></video></div></main>');
    const studio = await startStudio({ entry });
    try {
      for (const id of ['avideo', 'bvideo']) {
        const response = await fetch(new URL(`/api/scenes/${id}`, studio.url));
        assert.equal(response.status, 400);
        const body = await response.json() as { code: string; message: string };
        assert.equal(body.code, 'E_SCENES_UNSUPPORTED');
        assert.match(body.message, /subcomposição/);
      }
    } finally { await studio.close(); }
  });
});
