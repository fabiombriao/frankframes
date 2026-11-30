// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { renderComposition, resolveFfmpeg, splitClip } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("divisão durante entrada mantém amostra da exportação CEF/Vulkan", { timeout: 180000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-split-motion-gpu-", async dir => {
    const entry = join(dir, "index.html"), beforePath = join(dir, "before.mp4"), afterPath = join(dir, "after.mp4"), barePath = join(dir, "bare.mp4");
    await copyFile(media, join(dir, "video.mp4"));
    const source = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="4"><video data-clip-id="video" src="video.mp4" data-start="0" data-duration="4" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><div data-clip-id="v" data-start="0" data-duration="4" data-enter="surgir dur=1 curve=linear" data-exit="apagar dur=1 curve=linear" style="position:absolute;left:40px;top:40px;width:160px;height:160px;background:red"></div></main>`;
    const render = async (outPath: string) => {
      const result = await renderComposition({ entry, outPath, frameRange: { startFrame: 15, endFrame: 16 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "draft", loudness: false });
      assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 1);
    };
    await writeFile(entry, source); await render(beforePath);
    await writeFile(entry, splitClip(source, { clipId: "v", at: 0.5, newId: "v2" })); await render(afterPath);
    await writeFile(entry, source.replace(/<div data-clip-id="v"[^>]*><\/div>/, "")); await render(barePath);
    const { ffmpeg } = await resolveFfmpeg();
    const sample = (file: string) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", "libplacebo=w=2:h=2:crop_x=120:crop_y=120:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba", "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
    const before = sample(beforePath), after = sample(afterPath); assert.equal(before.length, 16); assert.equal(after.length, 16);
    const difference = Array.from({ length: 12 }, (_, i) => Math.abs(before[Math.floor(i / 3) * 4 + i % 3]! - after[Math.floor(i / 3) * 4 + i % 3]!)).reduce((a, b) => a + b, 0) / 12;
    assert.ok(difference < 5, `amostra mudou após o corte: ${difference}`);
    const bare = sample(barePath); assert.equal(bare.length, 16);
    const effect = Array.from({ length: 12 }, (_, i) => Math.abs(before[Math.floor(i / 3) * 4 + i % 3]! - bare[Math.floor(i / 3) * 4 + i % 3]!)).reduce((a, b) => a + b, 0) / 12;
    assert.ok(effect > 10, `o ponto não mostrou a camada animada: ${effect}`);
  });
});

test("divisão de câmera mantém amostra da exportação CEF/Vulkan", { timeout: 180000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-split-camera-gpu-", async dir => {
    const entry = join(dir, "index.html"), beforePath = join(dir, "before.mp4"), afterPath = join(dir, "after.mp4"), barePath = join(dir, "bare.mp4");
    await copyFile(media, join(dir, "video.mp4"));
    const source = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="4"><video data-clip-id="v" src="video.mp4" data-start="0" data-duration="4" data-has-audio="false" data-camera="aproximar amount=1.3" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`;
    const render = async (outPath: string) => {
      const result = await renderComposition({ entry, outPath, frameRange: { startFrame: 60, endFrame: 61 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "draft", loudness: false });
      assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 1);
    };
    await writeFile(entry, source); await render(beforePath);
    await writeFile(entry, splitClip(source, { clipId: "v", at: 2, newId: "v2" })); await render(afterPath);
    await writeFile(entry, source.replace(' data-camera="aproximar amount=1.3"', "")); await render(barePath);
    const { ffmpeg } = await resolveFfmpeg();
    const sample = (file: string) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", "libplacebo=w=2:h=2:crop_x=120:crop_y=100:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba", "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
    const before = sample(beforePath), after = sample(afterPath), bare = sample(barePath);
    for (const value of [before, after, bare]) assert.equal(value.length, 16);
    const distance = (left: Buffer, right: Buffer) => Array.from({ length: 12 }, (_, i) => Math.abs(left[Math.floor(i / 3) * 4 + i % 3]! - right[Math.floor(i / 3) * 4 + i % 3]!)).reduce((a, b) => a + b, 0) / 12;
    assert.ok(distance(before, after) < 5, `amostra mudou após o corte: ${distance(before, after)}`);
    assert.ok(distance(before, bare) > 3, `o ponto não mostrou movimento de câmera: ${distance(before, bare)}`);
  });
});
