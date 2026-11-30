// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { experimentalCudaEqContiguousClips, experimentalCudaEqMedia } from "../src/audio-eq-media.ts";
import { mixAudio } from "../src/audio.ts";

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
  await assert.rejects(experimentalCudaEqMedia({ ...opts, sourceWindow: { start: -1, duration: 1 } }), /E_AUDIO_EQ_WINDOW/);
  await assert.rejects(experimentalCudaEqMedia({ ...opts, sourceWindow: { start: 1, duration: 0 } }), /E_AUDIO_EQ_WINDOW/);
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

test("EQ neutro preserva lacuna temporal do mixer", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-gap-");
  const input = join(dir, "source.mka"), eq = join(dir, "eq.wav");
  const create = spawnSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-af", "asetpts=PTS+if(gte(T\\,1)\\,0.2/TB\\,0)", "-c:a", "pcm_s16le", "-y", input], { encoding: "utf8", windowsHide: true });
  assert.equal(create.status, 0, create.stderr);
  await experimentalCudaEqMedia({ input, output: eq, helper, ffmpeg, ffprobe, gainsDb: [0, 0, 0] });
  const mixed = async (file: string, label: string, offset = 0, duration = 2.2) => {
    const output = join(dir, label + ".wav");
    await mixAudio({ ffmpeg, clips: [{ clipId: "a", file, start: 0, duration, offset, playbackRate: 1, volume: 1 }], totalSeconds: duration, outPath: output, format: "wav", loudness: false });
    const result = spawnSync(ffmpeg, ["-v", "error", "-i", output, "-ac", "1", "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 1_000_000, windowsHide: true });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  };
  const expected = await mixed(input, "original"), actual = await mixed(eq, "processed");
  const energy = (buffer: Buffer, start: number) => { let sum = 0; for (let i = start * 48000; i < (start + 0.05) * 48000; i++) sum += Math.abs(buffer.readInt16LE(Math.round(i) * 2)); return sum; };
  assert.ok(energy(expected, 1.1) < 1000);
  assert.ok(energy(actual, 1.1) < 1000, "o áudio processado deve preservar a lacuna");
  assert.ok(energy(actual, 1.3) > 100000, "a fala deve continuar após a lacuna");
  for (const offset of [0.3, 1.1, 1.3]) {
    const window = join(dir, `window-${offset}.wav`);
    await experimentalCudaEqMedia({ input, output: window, helper, ffmpeg, ffprobe, gainsDb: [0, 0, 0], sourceWindow: { start: offset, duration: 0.8 } });
    const before = await mixed(input, `original-${offset}`, offset, 0.8);
    const after = await mixed(window, `processed-${offset}`, 0, 0.8);
    assert.equal(after.length, before.length);
    let sum = 0;
    for (let i = 0; i < before.length; i += 2) sum += Math.abs(before.readInt16LE(i) - after.readInt16LE(i));
    assert.ok(sum / (before.length / 2) < 10, `offset ${offset}: a conversão alterou o áudio`);
  }
});

test("janela de EQ acompanha mixer quando a fonte começa com timestamp deslocado", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-start-time-");
  const input = join(dir, "shifted.mka");
  const create = spawnSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-af", "asetpts=PTS+0.35/TB", "-copyts", "-avoid_negative_ts", "disabled", "-c:a", "pcm_s16le", "-y", input], { encoding: "utf8", windowsHide: true });
  assert.equal(create.status, 0, create.stderr);
  const probe = spawnSync(ffprobe, ["-v", "error", "-show_entries", "stream=start_time", "-of", "default=nw=1:nk=1", input], { encoding: "utf8", windowsHide: true });
  assert.equal(probe.status, 0);
  assert.ok(Number(probe.stdout.trim()) > 0.3, "a fonte de teste deve ter início deslocado");
  const mixed = async (file: string, label: string, offset: number) => {
    const output = join(dir, label + ".wav");
    await mixAudio({ ffmpeg, clips: [{ clipId: "a", file, start: 0, duration: 0.8, offset, playbackRate: 1, volume: 1 }], totalSeconds: 0.8, outPath: output, format: "wav", loudness: false });
    const result = spawnSync(ffmpeg, ["-v", "error", "-i", output, "-ac", "1", "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 1_000_000, windowsHide: true });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  };
  for (const offset of [0, 0.3, 0.6]) {
    const window = join(dir, `window-${offset}.wav`);
    await experimentalCudaEqMedia({ input, output: window, helper, ffmpeg, ffprobe, gainsDb: [0, 0, 0], sourceWindow: { start: offset, duration: 0.8 } });
    const before = await mixed(input, `original-${offset}`, offset), after = await mixed(window, `processed-${offset}`, 0);
    assert.equal(after.length, before.length);
    let sum = 0;
    for (let i = 0; i < before.length; i += 2) sum += Math.abs(before.readInt16LE(i) - after.readInt16LE(i));
    assert.ok(sum / (before.length / 2) < 10, `offset ${offset}: início deslocado alterou a mistura`);
  }
});

test("EQ CUDA compartilhado preserva o contexto na emenda entre clipes", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-contiguous-");
  const input = join(dir, "input.wav"), group = join(dir, "group.wav"), whole = join(dir, "whole.wav");
  const source = stereoWav(96001);
  await writeFile(input, source);
  const common = { input, helper, ffmpeg, ffprobe, gainsDb: [6, 0, -6] as const };
  const clips = [{ startFrame: 1000, frames: 47001 }, { startFrame: 48001, frames: 48000 }];
  const result = await experimentalCudaEqContiguousClips({ ...common, output: group, clips });
  assert.equal(result.frames, 95001);
  assert.deepEqual(result.offsets, [0, 47001]);
  await experimentalCudaEqMedia({ ...common, output: whole, sourceFrames: { start: 1000, count: 95001 } });
  const decode = (file: string) => {
    const child = spawnSync(ffmpeg, ["-v", "error", "-i", file, "-f", "f32le", "-"], { encoding: "buffer", maxBuffer: 2_000_000, windowsHide: true });
    assert.equal(child.status, 0, child.stderr.toString());
    return child.stdout;
  };
  assert.deepEqual(decode(group), decode(whole));
  const joined = join(dir, "joined.wav"), split = join(dir, "split.wav");
  const duration = 95001 / 48000;
  await mixAudio({ ffmpeg, clips: [{ clipId: "a", file: whole, start: 0, duration, offset: 0, playbackRate: 1, volume: 1 }], totalSeconds: duration, outPath: joined, format: "wav", loudness: false });
  await mixAudio({ ffmpeg, clips: clips.map((item, index) => ({ clipId: String(index), file: group, start: result.offsets[index]! / 48000, duration: item.frames / 48000, offset: result.offsets[index]! / 48000, playbackRate: 1, volume: 1 })), totalSeconds: duration, outPath: split, format: "wav", loudness: false });
  assert.deepEqual(decode(split), decode(joined));
  for (const rate of [1, 1.5]) {
    const total = duration / rate;
    const mix = async (file: string, label: string) => {
      const output = join(dir, label + ".wav");
      await mixAudio({ ffmpeg, clips: clips.map((item, index) => ({ clipId: String(index), file, start: result.offsets[index]! / 48000 / rate, duration: item.frames / 48000 / rate, offset: result.offsets[index]! / 48000, playbackRate: rate, volume: 0.6, fadeIn: 0.05, fadeOut: 0.05 })), totalSeconds: total, outPath: output, format: "wav", loudness: false });
      return decode(output);
    };
    assert.deepEqual(await mix(group, `group-${rate}`), await mix(whole, `whole-${rate}`));
  }
  await assert.rejects(experimentalCudaEqContiguousClips({ ...common, output: join(dir, "bad.wav"), clips: [clips[0]!, { startFrame: 48002, frames: 100 }] }), /E_AUDIO_EQ_WINDOW/);
  assert.deepEqual(await readFile(input), source);
});

test("janela compartilhada recusa fonte fora da grade PCM de 48 kHz", async t => {
  const pair = await resolveFfmpeg().catch(() => null);
  if (!pair) return t.skip("FFmpeg indisponível");
  const dir = await tempDir(t, "ff-eq-grid-");
  const input = join(dir, "wrong.wav"), output = join(dir, "result.wav");
  const source = stereoWav(1000);
  source.writeUInt32LE(44100, 24); source.writeUInt32LE(44100 * 4, 28);
  await writeFile(input, source);
  await assert.rejects(experimentalCudaEqContiguousClips({ ...pair, input, output, helper: "não deve rodar", gainsDb: [0, 0, 0], clips: [{ startFrame: 0, frames: 100 }] }), /E_AUDIO_EQ_SOURCE/);
  assert.deepEqual(await readFile(input), source);
  assert.deepEqual(await readdir(dir), ["wrong.wav"]);
});
