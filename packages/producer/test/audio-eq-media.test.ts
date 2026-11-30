// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { experimentalCudaEqMedia } from "../src/audio-eq-media.ts";

function stereoWav(frames: number): Buffer {
  const file = Buffer.alloc(44 + frames * 4);
  file.write("RIFF", 0); file.writeUInt32LE(file.length - 8, 4); file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(2, 22);
  file.writeUInt32LE(48000, 24); file.writeUInt32LE(192000, 28); file.writeUInt16LE(4, 32);
  file.writeUInt16LE(16, 34); file.write("data", 36); file.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(15000 * Math.sin(2 * Math.PI * 100 * i / 48000));
    file.writeInt16LE(sample, 44 + i * 4);
    file.writeInt16LE(-sample, 46 + i * 4);
  }
  return file;
}

test("EQ CUDA de mídia preserva amostras, duração e origem no modo neutro", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-media-");
  const input = join(dir, "input.wav"), output = join(dir, "output.wav"), frames = 96001;
  const original = stereoWav(frames);
  await writeFile(input, original);
  const opts = { input, output, helper, ffmpeg, ffprobe, gainsDb: [0, 0, 0] as const };
  const result = await experimentalCudaEqMedia(opts);
  assert.equal(result.frames, frames);
  assert.equal(result.exceedsFullScale, false);
  const decode = (file: string) => {
    const child = spawnSync(ffmpeg, ["-v", "error", "-i", file, "-f", "f32le", "-ac", "2", "-ar", "48000", "-"], { encoding: "buffer", maxBuffer: 2_000_000, windowsHide: true });
    assert.equal(child.status, 0, child.stderr.toString());
    return child.stdout;
  };
  assert.deepEqual(decode(output), decode(input));
  assert.deepEqual(await readFile(input), original);
  const adjusted = join(dir, "adjusted.wav");
  const boosted = await experimentalCudaEqMedia({ ...opts, output: adjusted, gainsDb: [6, 0, -6] });
  assert.equal(boosted.frames, frames);
  assert.ok(boosted.peak > result.peak, "reforço de graves deve elevar o pico da senoide grave");
  assert.notDeepEqual(decode(adjusted), decode(input));
  const first = await readFile(output);
  await assert.rejects(experimentalCudaEqMedia(opts), (error: NodeJS.ErrnoException) => error.code === "EEXIST");
  assert.deepEqual(await readFile(output), first);
  assert.deepEqual((await readdir(dir)).sort(), ["adjusted.wav", "input.wav", "output.wav"]);
});

test("preparação de EQ recusa destino e ganhos inválidos sem iniciar GPU", async t => {
  const dir = await tempDir(t, "ff-eq-media-invalid-");
  const input = join(dir, "input.wav");
  const original = stereoWav(100);
  await writeFile(input, original);
  const opts = { input, output: join(dir, "output.wav"), helper: "ausente", ffmpeg: "ausente", ffprobe: "ausente", gainsDb: [0, 0, 0] as const };
  await assert.rejects(experimentalCudaEqMedia({ ...opts, output: input }), /E_AUDIO_EQ_DESTINATION/);
  await assert.rejects(experimentalCudaEqMedia({ ...opts, output: join(dir, "output.mp4") }), /E_AUDIO_EQ_DESTINATION/);
  await assert.rejects(experimentalCudaEqMedia({ ...opts, gainsDb: [13, 0, 0] }), /E_AUDIO_EQ_GAIN/);
  assert.deepEqual(await readFile(input), original);
  assert.deepEqual(await readdir(dir), ["input.wav"]);
});

test("falha de decodificação não publica WAV nem deixa temporários", async t => {
  const pair = await resolveFfmpeg().catch(() => null);
  if (!pair) return t.skip("FFmpeg indisponível");
  const { ffmpeg, ffprobe } = pair;
  const dir = await tempDir(t, "ff-eq-media-no-audio-");
  const input = join(dir, "input.bin"), output = join(dir, "output.wav");
  await writeFile(input, "sem faixa de áudio");
  await assert.rejects(experimentalCudaEqMedia({ input, output, ffmpeg, ffprobe, helper: "ausente", gainsDb: [0, 0, 0] }));
  assert.equal(await readFile(input, "utf8"), "sem faixa de áudio");
  assert.deepEqual(await readdir(dir), ["input.bin"]);
});

test("EQ CUDA prepara áudio de vídeo real com amostras neutras idênticas", { timeout: 120000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ, input = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!helper || !input) return t.skip("defina FF_TEST_CUDA_AUDIO_EQ e FRANKFRAMES_GPU_TEST_VIDEO");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-video-real-");
  const output = join(dir, "output.wav");
  const result = await experimentalCudaEqMedia({ input, output, helper, ffmpeg, ffprobe, gainsDb: [0, 0, 0] });
  const decode = (file: string) => {
    const child = spawnSync(ffmpeg, ["-v", "error", "-i", file, "-map", "0:a:0", "-f", "f32le", "-ac", "2", "-ar", "48000", "-"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    assert.equal(child.status, 0, child.stderr.toString());
    return child.stdout;
  };
  const original = decode(input), processed = decode(output);
  assert.equal(original.length, result.frames * 8);
  assert.deepEqual(processed, original);
  assert.deepEqual(await readdir(dir), ["output.wav"]);
});
