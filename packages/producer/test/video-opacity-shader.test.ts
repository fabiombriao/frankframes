// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { videoOpacityShader } from "../src/video-opacity-shader.ts";

test("shader experimental aplica opacidade ao alfa sem alterar RGB", () => {
  assert.match(videoOpacityShader(0.5), /vec4\(color\.rgb, color\.a \* 0\.500000000\)/);
  assert.match(videoOpacityShader(0), /\* 0\.000000000/);
  assert.match(videoOpacityShader(1), /\* 1\.000000000/);
  for (const value of [-0.01, 1.01, NaN, Infinity, -Infinity]) {
    assert.throws(() => videoOpacityShader(value), /E_VIDEO_OPACITY/);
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
