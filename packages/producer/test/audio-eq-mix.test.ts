// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { mixAudio, type AudioClip } from "../src/audio.ts";
import { experimentalCudaEqMedia } from "../src/audio-eq-media.ts";

function makeWav(frames: number): Buffer {
  const file = Buffer.alloc(44 + frames * 4);
  file.write("RIFF", 0); file.writeUInt32LE(file.length - 8, 4); file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(2, 22);
  file.writeUInt32LE(48000, 24); file.writeUInt32LE(192000, 28); file.writeUInt16LE(4, 32);
  file.writeUInt16LE(16, 34); file.write("data", 36); file.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(10000 * Math.sin(2 * Math.PI * 100 * i / 48000));
    file.writeInt16LE(sample, 44 + i * 4); file.writeInt16LE(-sample, 46 + i * 4);
  }
  return file;
}

test("mixer aplica EQ CUDA com offset, velocidade e fades como a preparação de referência", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-mix-");
  const file = join(dir, "source.wav"); const original = makeWav(144000);
  await writeFile(file, original);
  const decode = (input: string) => {
    const process = spawnSync(ffmpeg, ["-v", "error", "-i", input, "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 2_000_000, windowsHide: true });
    assert.equal(process.status, 0, process.stderr.toString()); return process.stdout;
  };
  for (const rate of [1, 1.5]) {
    const clip: AudioClip = { clipId: "voz", file, start: 0.2, duration: 1, offset: 0.3, playbackRate: rate, volume: 0.7, fadeIn: 0.1, fadeOut: 0.1, audioEq: [6, 0, -6] };
    const eqFile = join(dir, `reference-${rate}.wav`), mixed = join(dir, `mixed-${rate}.wav`), reference = join(dir, `reference-mix-${rate}.wav`);
    await experimentalCudaEqMedia({ input: file, output: eqFile, helper, ffmpeg, ffprobe, gainsDb: clip.audioEq!, sourceWindow: { start: clip.offset, duration: clip.duration * rate } });
    await mixAudio({ ffmpeg, ffprobe, cudaEqHelper: helper, clips: [clip], totalSeconds: 1.4, outPath: mixed, format: "wav", loudness: false });
    await mixAudio({ ffmpeg, clips: [{ ...clip, file: eqFile, offset: 0, audioEq: undefined }], totalSeconds: 1.4, outPath: reference, format: "wav", loudness: false });
    assert.deepEqual(decode(mixed), decode(reference));
  }
  assert.deepEqual(await readFile(file), original);
});

test("mixer recusa EQ não suportado ou helper ausente antes de gravar saída", async t => {
  const pair = await resolveFfmpeg().catch(() => null);
  if (!pair) return t.skip("FFmpeg indisponível");
  const dir = await tempDir(t, "ff-eq-mix-reject-");
  const file = join(dir, "source.wav"), output = join(dir, "out.wav");
  await writeFile(file, makeWav(48000));
  const clip: AudioClip = { clipId: "a", file, start: 0, duration: 1, offset: 0, playbackRate: 1, volume: 1, audioEq: [6, 0, 0] };
  await assert.rejects(mixAudio({ ...pair, cudaEqHelper: "", clips: [clip], totalSeconds: 1, outPath: output, format: "wav" }), /E_AUDIO_EQ_UNAVAILABLE/);
  await assert.rejects(mixAudio({ ...pair, cudaEqHelper: "helper", clips: [{ ...clip, reversePlayback: true }], totalSeconds: 1, outPath: output, format: "wav" }), /E_AUDIO_EQ_UNSUPPORTED/);
  await assert.rejects(mixAudio({ ...pair, cudaEqHelper: "helper", clips: [{ ...clip, audioEq: [13, 0, 0] }], totalSeconds: 1, outPath: output, format: "wav" }), /E_AUDIO_EQ_GAIN/);
  assert.deepEqual(await readdir(dir), ["source.wav"]);
});

test("mixer compartilha o EQ em cortes contíguos e mantém fades na emenda", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-mix-cuts-");
  const file = join(dir, "source.wav"), derivative = join(dir, "reference.wav");
  const original = makeWav(144000); await writeFile(file, original);
  await experimentalCudaEqMedia({ input: file, output: derivative, helper, ffmpeg, ffprobe, gainsDb: [6, 0, -6], sourceFrames: { start: 0, count: 96000 } });
  const clips: AudioClip[] = [0, 1].map(index => ({ clipId: String(index), file, start: index, duration: 1, offset: index, playbackRate: 1, volume: 0.6, fadeIn: 0.05, fadeOut: 0.05, audioEq: [6, 0, -6] }));
  const output = join(dir, "mixed.wav"), reference = join(dir, "expected.wav");
  await mixAudio({ ffmpeg, ffprobe, cudaEqHelper: helper, clips, totalSeconds: 2, outPath: output, format: "wav", loudness: false });
  await mixAudio({ ffmpeg, clips: clips.map(clip => ({ ...clip, file: derivative, audioEq: undefined })), totalSeconds: 2, outPath: reference, format: "wav", loudness: false });
  const decode = (input: string) => {
    const process = spawnSync(ffmpeg, ["-v", "error", "-i", input, "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 2_000_000, windowsHide: true });
    assert.equal(process.status, 0, process.stderr.toString()); return process.stdout;
  };
  assert.deepEqual(decode(output), decode(reference));
  assert.deepEqual(await readFile(file), original);
});

test("mixer recusa emenda compartilhada em fonte fora da grade segura", async t => {
  const pair = await resolveFfmpeg().catch(() => null);
  if (!pair) return t.skip("FFmpeg indisponível");
  const dir = await tempDir(t, "ff-eq-mix-grid-");
  const file = join(dir, "source.wav"), output = join(dir, "out.wav");
  const source = makeWav(96000); source.writeUInt32LE(44100, 24); source.writeUInt32LE(44100 * 4, 28);
  await writeFile(file, source);
  const clips: AudioClip[] = [0, 1].map(index => ({ clipId: String(index), file, start: index, duration: 1, offset: index, playbackRate: 1, volume: 1, audioEq: [6, 0, 0] }));
  await assert.rejects(mixAudio({ ...pair, cudaEqHelper: "não deve rodar", clips, totalSeconds: 2, outPath: output, format: "wav", loudness: false }), /E_AUDIO_EQ_SOURCE/);
  assert.deepEqual(await readFile(file), source);
  assert.deepEqual(await readdir(dir), ["source.wav"]);
});
