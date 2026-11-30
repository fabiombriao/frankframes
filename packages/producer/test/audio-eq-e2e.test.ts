// FrankFrames — proprietário. Aceite opt-in de preview e render com EQ CUDA.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { prepare, renderComposition } from "../src/render.ts";
import { audioClipsFor, renderPreviewAudio } from "../src/preview-audio.ts";
import { mixAudio } from "../src/audio.ts";

function sound(frames: number): Buffer {
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28); wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(5000 * Math.sin(2 * Math.PI * 100 * i / 48000));
    wav.writeInt16LE(sample, 44 + 4 * i); wav.writeInt16LE(sample, 46 + 4 * i);
  }
  return wav;
}

test("EQ do contrato chega ao preview e ao MP4 com a mesma intenção sonora", { timeout: 120000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FF_TEST_CUDA_AUDIO_EQ e FRANKFRAMES_GPU_ACCEPTANCE");
  const pair = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-eq-e2e-");
  const entry = join(dir, "index.html"), input = join(dir, "voice.wav"), output = join(dir, "output.mp4");
  const original = sound(96000); await writeFile(input, original);
  await writeFile(entry, `<main data-composition-id="x" data-width="256" data-height="256" data-fps="12" data-duration="2" data-audio-normalization="false"><div data-clip-id="visual" data-start="0" data-duration="2" style="position:absolute;inset:0;background:#abcdef"></div><audio data-clip-id="voice" src="voice.wav" data-start="0" data-duration="2" data-audio-eq='[6,0,0]'></audio></main>`);
  const previous = process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  const previousHome = process.env.FRANKFRAMES_HOME;
  const helperCopy = join(dir, "helper.exe");
  await copyFile(helper, helperCopy);
  process.env.FRANKFRAMES_AUDIO_EQ_CUDA = helperCopy;
  try {
    const prepared = await prepare({ entry, ...pair });
    const preview = await renderPreviewAudio({ prepared, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") });
    assert.ok(preview && "file" in preview);
    const baseline = join(dir, "baseline.wav");
    const clips = audioClipsFor({ composition: prepared.composition, entryDir: dir, seconds: 2 });
    assert.deepEqual(clips[0]?.audioEq, [6, 0, 0]);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: clips.map(clip => ({ ...clip, audioEq: undefined })), totalSeconds: 2, outPath: baseline, format: "wav", loudness: false });
    const render = await renderComposition({ entry, ...pair, outPath: output, codec: "av1", preset: "draft", gpu: "hardware", vram: true, strictVram: true, workers: 1, loudness: false });
    assert.equal(render.videoRoute, "cef-vulkan");
    const decode = (file: string) => {
      const child = spawnSync(pair.ffmpeg, ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { encoding: "buffer", maxBuffer: 2_000_000, windowsHide: true });
      assert.equal(child.status, 0, child.stderr.toString()); return child.stdout;
    };
    const before = decode(baseline), shown = decode(preview.file), delivered = decode(output);
    const start = 7200, end = Math.min(before.length, shown.length, delivered.length) / 4 - 4800;
    let refPower = 0, previewPower = 0, renderPower = 0, dot = 0;
    for (let i = start; i < end; i++) {
      const a = before.readFloatLE(i * 4), b = shown.readFloatLE(i * 4), c = delivered.readFloatLE(i * 4);
      refPower += a * a; previewPower += b * b; renderPower += c * c; dot += b * c;
    }
    assert.ok(previewPower > refPower * 1.5, "EQ deve alterar o preview");
    assert.ok(dot / Math.sqrt(previewPower * renderPower) > 0.98, "preview e MP4 devem manter a mesma forma de onda");
    assert.ok(Math.abs(Math.sqrt(renderPower / previewPower) - 1) < 0.1, "níveis de preview e MP4 devem ser próximos");
    assert.deepEqual(await readFile(input), original);
    delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
    process.env.FRANKFRAMES_HOME = join(dir, "sem-helper");
    await assert.rejects(renderPreviewAudio({ prepared, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") }), /EQ CUDA indisponível/);
    if (previousHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = previousHome;
    await writeFile(helperCopy, "helper substituído");
    process.env.FRANKFRAMES_AUDIO_EQ_CUDA = helperCopy;
    await assert.rejects(renderPreviewAudio({ prepared, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") }), /falha ao mixar/);
  } finally {
    if (previousHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = previousHome;
    if (previous === undefined) delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA; else process.env.FRANKFRAMES_AUDIO_EQ_CUDA = previous;
  }
});
