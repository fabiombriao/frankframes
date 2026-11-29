// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { experimentalOpaqueVideoBlend, videoOpacityShader } from "../src/video-opacity-shader.ts";

test("shader experimental aplica opacidade ao alfa sem alterar RGB", () => {
  assert.throws(() => experimentalOpaqueVideoBlend(false, 0.5), /E_VIDEO_BLEND_ALPHA/);
  assert.match(videoOpacityShader(0.5), /vec4\(color\.rgb, color\.a \* 0\.500000000\)/);
  assert.match(videoOpacityShader(0), /\* 0\.000000000/);
  assert.match(videoOpacityShader(1), /\* 1\.000000000/);
  for (const value of [-0.01, 1.01, NaN, Infinity, -Infinity]) {
    assert.throws(() => videoOpacityShader(value), /E_VIDEO_OPACITY/);
  }
});

test("blend Vulkan experimental com fundo opaco e evidência de alfa parcial", (t) => {
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  try {
    execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=red:s=16x16", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" });
  } catch {
    t.skip("FFmpeg ou dispositivo Vulkan NVIDIA indisponível");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "ff-blend-"));
  try {
    for (const [opacity, baseOpacity, base, top, expected] of [
      [0, 1, "blue", "red", [0, 0, 255, 255]],
      [0.5, 1, "blue", "red", [127.5, 0, 127.5, 255]],
      [1, 1, "blue", "red", [255, 0, 0, 255]],
      [0.5, 0.5, "blue", "red", [127.5, 0, 63.75, 191.25]],
      [0.5, 1, "red", "blue", [127.5, 0, 127.5, 255]],
      [1, 1, "red", "blue", [0, 0, 255, 255]],
    ] as const) {
      const blend = experimentalOpaqueVideoBlend(true, opacity);
      writeFileSync(join(dir, "opacity.hook"), blend.shader);
      writeFileSync(join(dir, "base.hook"), videoOpacityShader(baseOpacity));
      const graph = "[0:v]hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:custom_shader_path=base.hook[base];[1:v]hwupload[top];" + blend.graph + ";[out]hwdownload,format=rgba";
      const pixels = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-f", "lavfi", "-i", `color=${base}:s=16x16,format=rgba`, "-f", "lavfi", "-i", `color=${top}:s=16x16,format=rgba`, "-filter_complex", graph, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { cwd: dir });
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(pixels[i]! - expected[i]!) <= 5, `opacidade ${opacity}: ${[...pixels.subarray(0, 4)]}, esperado ${expected}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("shader de opacidade executa em Vulkan e preserva RGB", (t) => {
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  try {
    execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=red:s=16x16:d=1", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" });
  } catch {
    t.skip("FFmpeg ou dispositivo Vulkan NVIDIA indisponível");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "ff-opacity-"));
  try {
    for (const opacity of [0, 0.5, 1]) {
    writeFileSync(join(dir, "opacity.hook"), videoOpacityShader(opacity));
    const pixels = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk",
      "-f", "lavfi", "-i", "color=red:s=16x16:d=1,format=rgba",
      "-vf", "hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:custom_shader_path=opacity.hook,hwdownload,format=rgba",
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { cwd: dir });
    assert.equal(pixels.length, 16 * 16 * 4);
    if (opacity > 0) assert.ok(pixels[0]! > 240 && pixels[1]! < 15 && pixels[2]! < 15, `RGB: ${[...pixels.subarray(0, 3)]}`);
    assert.ok(Math.abs(pixels[3]! - 255 * opacity) <= 2, `alfa ${opacity}: ${pixels[3]}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
