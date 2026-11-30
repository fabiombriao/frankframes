// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { loadComposition } from "@frankframes/contract";
import { resolveCudaEqHelper } from "../src/audio-eq-helper.ts";
import { mixAudio, type AudioClip } from "../src/audio.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { renderPreviewAudio } from "../src/preview-audio.ts";

test("descobre helper local e não troca um caminho explícito incorreto", async t => {
  if (process.platform !== "win32" || process.arch !== "x64") return t.skip("instalação automática disponível no Windows x64");
  const dir = await tempDir(t, "ff-eq-helper-");
  const oldHome = process.env.FRANKFRAMES_HOME, oldHelper = process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  process.env.FRANKFRAMES_HOME = dir; delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  try {
    await assert.rejects(resolveCudaEqHelper(), /E_AUDIO_EQ_UNAVAILABLE/);
    const installed = join(dir, "audio", "cuda", "win64", "cuda-audio-eq.exe");
    await mkdir(join(dir, "audio", "cuda", "win64"), { recursive: true });
    await writeFile(installed, "helper simulado");
    assert.equal(await resolveCudaEqHelper(), installed);
    process.env.FRANKFRAMES_AUDIO_EQ_CUDA = "outro-helper";
    assert.equal(await resolveCudaEqHelper(), "outro-helper");
    assert.equal(await resolveCudaEqHelper("opção-explícita"), "opção-explícita");
    await assert.rejects(resolveCudaEqHelper(""), /E_AUDIO_EQ_UNAVAILABLE/);
  } finally {
    if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome;
    if (oldHelper === undefined) delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA; else process.env.FRANKFRAMES_AUDIO_EQ_CUDA = oldHelper;
  }
});

test("mixer encontra helper instalado e processa na GPU", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper || process.platform !== "win32" || process.arch !== "x64") return t.skip("requer helper CUDA e Windows x64");
  const pair = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-installed-");
  const oldHome = process.env.FRANKFRAMES_HOME, oldHelper = process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  const installedDir = join(dir, "audio", "cuda", "win64"); await mkdir(installedDir, { recursive: true });
  await copyFile(helper, join(installedDir, "cuda-audio-eq.exe"));
  const source = join(dir, "source.wav"), output = join(dir, "mixed.wav");
  const frames = 48000, wav = Buffer.alloc(44 + frames * 4);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28); wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) { const value = Math.round(5000 * Math.sin(2 * Math.PI * 100 * i / 48000)); wav.writeInt16LE(value, 44 + i * 4); wav.writeInt16LE(value, 46 + i * 4); }
  await writeFile(source, wav);
  const clip: AudioClip = { clipId: "a", file: source, start: 0, duration: 1, offset: 0, playbackRate: 1, volume: 1, audioEq: [6, 0, 0] };
  process.env.FRANKFRAMES_HOME = dir; delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  try {
    const result = await mixAudio({ ...pair, clips: [clip], totalSeconds: 1, outPath: output, format: "wav", loudness: false });
    assert.equal(result.outPath, output);
    const decoded = spawnSync(pair.ffmpeg, ["-v", "error", "-i", output, "-f", "s16le", "-"], { windowsHide: true, maxBuffer: 1_000_000 });
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    let peak = 0;
    for (let i = 0; i < decoded.stdout.length; i += 2) peak = Math.max(peak, Math.abs(decoded.stdout.readInt16LE(i)));
    assert.ok(peak > 7000, `EQ deve ampliar os graves; pico obtido ${peak}`);
    const composition = loadComposition(`<main data-composition-id="c" data-duration="1" data-audio-normalization="false"><audio data-clip-id="a" src="source.wav" data-duration="1" data-audio-eq='[6,0,0]'></audio></main>`);
    const options = { prepared: { composition, entryDir: dir, seconds: 1 }, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") };
    const preview = await renderPreviewAudio(options), cached = await renderPreviewAudio(options);
    assert.ok(preview && cached && "file" in preview && "file" in cached);
    assert.equal(preview.cached, false); assert.equal(cached.cached, true);
    assert.equal(preview.key, cached.key);
  } finally {
    if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome;
    if (oldHelper === undefined) delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA; else process.env.FRANKFRAMES_AUDIO_EQ_CUDA = oldHelper;
  }
});
