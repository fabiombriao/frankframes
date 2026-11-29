// Aceite da mixagem do Studio com mídia sintética e arquivo de entrega real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { prepare, renderComposition } from "../src/render.ts";
import { renderPreviewAudio } from "../src/preview-audio.ts";
import { measureLoudness } from "../src/audio.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);
test("aceite: voz, música e efeito no preview e no MP4 final", { timeout: 300_000 }, async t => {
  const pair = await resolveFfmpeg();
  if (pair.source !== "vendor") return t.skip("FFmpeg vendor LGPL indisponível");
  const dir = await tempDir(t, "ff-mix-accept-");
  for (const [name, frequency, duration] of [["music", 400, 4], ["voice", 1000, 1], ["effect", 2000, 0.3]] as const) {
    await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=48000:duration=${duration}`, "-y", join(dir, `${name}.wav`)]);
  }
  const entry = join(dir, "index.html");
  await writeFile(entry, `<html><body><main data-root="true" data-composition-id="mix" data-width="160" data-height="90" data-fps="10" data-duration="4">
    <audio data-clip-id="music" src="music.wav" data-start="0" data-duration="4" data-volume="0.7" data-fade-in="0.5" data-fade-out="0.5" data-audio-role="music"></audio>
    <audio data-clip-id="voice" src="voice.wav" data-start="1.5" data-duration="1" data-volume="0.8" data-audio-role="voice"></audio>
    <audio data-clip-id="effect" src="effect.wav" data-start="3" data-duration="0.3" data-volume="0.5" data-audio-role="sfx"></audio>
  </main></body></html>`);
  const prepared = await prepare({ entry, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe });
  const preview = await renderPreviewAudio({ prepared, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") });
  assert.ok(preview && "file" in preview);
  const output = join(dir, "final.mp4");
  await renderComposition({ entry, outPath: output, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe, codec: "av1", preset: "draft", workers: 1 });
  const measured = await measureLoudness(pair.ffmpeg, output);
  assert.ok(measured);
  t.diagnostic(`MP4 final: ${measured.i} LUFS, ${measured.tp} dBTP`);
  assert.ok(Number(measured.tp) <= -1, `true peak final ${measured.tp}`);
  assert.ok(Math.abs(Number(measured.i) + 14) <= 1, `LUFS final ${measured.i}`);
  const decode = async (file: string) => (await run(pair.ffmpeg, ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"], { encoding: "buffer", maxBuffer: 2_000_000 })).stdout;
  const previewPcm = await decode(preview.file), finalPcm = await decode(output);
  const amplitude = (pcm: Buffer, hz: number, start: number, end: number) => {
    let re = 0, im = 0; const a = Math.round(start * 48000), b = Math.round(end * 48000);
    for (let i = a; i < b; i++) { const x = pcm.readFloatLE(i * 4), phase = 2 * Math.PI * hz * i / 48000; re += x * Math.cos(phase); im += x * Math.sin(phase); }
    return 2 * Math.hypot(re, im) / (b - a);
  };
  for (const pcm of [previewPcm, finalPcm]) {
    const music = amplitude(pcm, 400, 0.8, 1.2);
    assert.ok(amplitude(pcm, 400, 0.03, 0.13) < music * 0.4, "fade de entrada");
    assert.ok(amplitude(pcm, 400, 1.8, 2.2) < music * 0.5, "ducking sob voz");
    assert.ok(amplitude(pcm, 1000, 1.8, 2.2) > music * 0.5, "voz no tempo esperado");
    assert.ok(amplitude(pcm, 2000, 3.05, 3.25) > music * 0.3, "efeito no tempo esperado");
    assert.ok(amplitude(pcm, 2000, 2.7, 2.9) < music * 0.05, "efeito ausente antes da entrada");
    assert.ok(amplitude(pcm, 400, 3.87, 3.97) < music * 0.4, "fade de saída");
  }
  for (const [hz, start, end] of [[400, 0.8, 1.2], [1000, 1.8, 2.2], [2000, 3.05, 3.25]] as const) {
    const ratio = amplitude(finalPcm, hz, start, end) / amplitude(previewPcm, hz, start, end);
    assert.ok(ratio > 0.85 && ratio < 1.15, `preview/final ${hz} Hz: ${ratio}`);
  }
});
