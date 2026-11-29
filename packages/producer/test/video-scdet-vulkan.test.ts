import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectVulkanScenes, parseVulkanSceneMetadata } from "../src/video-scdet-vulkan.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";

test("rejeita falhas e metadados truncados", async () => {
  assert.throws(() => parseVulkanSceneMetadata("frame:0 pts:0 pts_time:0\nlavfi.scd.score=NaN"), /E_SCDET_VULKAN/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => { throw new Error("sem GPU"); }), /E_SCDET_VULKAN.*sem GPU/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => { throw new Error("codec incompatível"); }), /E_SCDET_VULKAN.*codec incompatível/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => ({ stdout: "", stderr: "software" })), /não comprovada/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x", duration: 0 }), /opções inválidas/);
});

test("FFV1 real: corte e intervalo relativos em taxas distintas", async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  try { execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=s=64x64", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" }); } catch { t.skip("GPU NVIDIA Vulkan indisponível"); return; }
  const dir = mkdtempSync(join(tmpdir(), "ff-scdet-"));
  try {
    for (const fps of [10, 25]) {
      const path = join(dir, `${fps}.mkv`);
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=black:s=128x96:r=${fps}:d=1`, "-f", "lavfi", "-i", `color=white:s=128x96:r=${fps}:d=1`, "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "ffv1", "-y", path]);
      const cuts = await detectVulkanScenes(ffmpeg, { path, offset: 0.4, duration: 1.2 });
      assert.equal(cuts.length, 1);
      assert.ok(Math.abs(cuts[0]!.time - 0.6) < 0.03, JSON.stringify(cuts));
      assert.deepEqual(await detectVulkanScenes(ffmpeg, { path, offset: 0, duration: 0.5 }), []);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("encaminha cancelamento ao processo Vulkan", async () => {
  const controller = new AbortController();
  let received: AbortSignal | undefined;
  await detectVulkanScenes("ffmpeg", { path: "x", signal: controller.signal }, async (_file, _args, signal) => {
    received = signal;
    return { stdout: "", stderr: "Device 0 selected: NVIDIA\nVulkan decoder initialization successful\npixfmt:vulkan" };
  });
  assert.equal(received, controller.signal);
});
