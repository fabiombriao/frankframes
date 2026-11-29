import { test } from "node:test";
import assert from "node:assert/strict";
import fsModule from "node:fs";
const fs = fsModule.promises;
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { renderPreviewAudio } from "../src/preview-audio.ts";

test("publicações concorrentes preservam o primeiro WAV sem sobrescrevê-lo", async (t) => {
  let pair;
  try { pair = await resolveFfmpeg(); } catch (error) { t.skip(`FFmpeg indisponível: ${(error as Error).message}`); return; }
  const dir = await tempDir(t, "ff-audio-race-");
  const wav = Buffer.alloc(16044); wav.write("RIFF", 0); wav.writeUInt32LE(16036, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(16000, 40);
  for (let i = 0; i < 8000; i++) wav.writeInt16LE(Math.round(Math.sin(i * 0.3) * 10000), 44 + i * 2);
  await fs.writeFile(join(dir, "a.wav"), wav);
  const composition = loadComposition('<div data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" src="a.wav" data-duration="1"></audio></div>');
  assert.ok(composition.ok);
  const options = { prepared: { composition, entryDir: dir, seconds: 1 }, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") };
  const originalRename = fs.rename;
  let count = 0; let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  let firstDone!: () => void; const completed = new Promise<void>((resolve) => { firstDone = resolve; });
  t.mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
    const order = ++count; if (order === 2) release();
    await barrier;
    if (order === 2) await completed;
    try { await fs.access(args[1]); const error = new Error("destino aberto") as NodeJS.ErrnoException; error.code = "EPERM"; throw error; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    await originalRename(...args); firstDone();
  });
  const originalLink = fs.link;
  let links = 0; let releaseLinks!: () => void;
  const linkBarrier = new Promise<void>((resolve) => { releaseLinks = resolve; });
  t.mock.method(fs, "link", async (...args: Parameters<typeof fs.link>) => {
    if (++links === 2) releaseLinks();
    await linkBarrier;
    return originalLink(...args);
  });
  syncBuiltinESMExports();
  try {
    const results = await Promise.all([renderPreviewAudio(options), renderPreviewAudio(options)]);
    assert.ok(results.every((result) => result !== null && "key" in result));
    assert.equal(links, 2);
    assert.equal((await fs.readdir(options.cacheDir)).length, 1);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

