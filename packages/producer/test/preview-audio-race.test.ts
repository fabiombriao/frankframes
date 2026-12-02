import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { renderPreviewAudio } from "../src/preview-audio.ts";
import type { PreviewAudioMix } from "../src/preview-audio.ts";

test("publicações concorrentes preservam o primeiro WAV sem sobrescrevê-lo", async (t) => {
  let pair;
  try { pair = await resolveFfmpeg(); } catch (error) { t.skip(`FFmpeg indisponível: ${(error as Error).message}`); return; }
  const dir = await mkdtemp(join(tmpdir(), "ff-audio-race-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wav = Buffer.alloc(16044); wav.write("RIFF", 0); wav.writeUInt32LE(16036, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(16000, 40);
  for (let i = 0; i < 8000; i++) wav.writeInt16LE(Math.round(Math.sin(i * 0.3) * 10000), 44 + i * 2);
  await writeFile(join(dir, "a.wav"), wav);
  const composition = loadComposition('<div data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" src="a.wav" data-duration="1"></audio></div>');
  assert.ok(composition.ok);
  const options = { prepared: { composition, entryDir: dir, seconds: 1 }, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") };
  // A publicação é serializada por chave e usa link: a segunda chamada espera a primeira e reusa o WAV.
  const results = await Promise.all([renderPreviewAudio(options), renderPreviewAudio(options)]);
  const mixes = results.filter((result): result is PreviewAudioMix => result !== null && "key" in result);
  assert.equal(mixes.length, 2);
  assert.equal(new Set(mixes.map((result) => result.key)).size, 1);
  assert.equal(mixes.filter((result) => result.cached).length, 1);
  assert.deepEqual((await readdir(options.cacheDir)).filter((name) => name.endsWith(".wav")).length, 1);
});
