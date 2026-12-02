// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { withVideoGpuSlot } from "../src/gpu-slot.ts";
import { detectVulkanScenes } from "../src/video-scdet-vulkan.ts";
import { generateProxy } from "../src/proxy.ts";

test("trabalhos aninhados compartilham reserva sem executar simultaneamente", async () => {
  await withTempDir("ff-gpu-work-", async root => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = root;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const response = { stdout: "", stderr: "Device 0 selected: NVIDIA\nVulkan decoder initialization successful\npixfmt:vulkan" };
    try {
      await withVideoGpuSlot(async () => {
        const first = detectVulkanScenes("ffmpeg", { path: "a" }, async () => { entered.resolve(); await release.promise; return response; });
        await entered.promise;
        let called = false;
        const controller = new AbortController();
        const second = detectVulkanScenes("ffmpeg", { path: "b", signal: controller.signal }, async () => { called = true; return response; });
        const settled = second.then(() => "completed", () => "rejected");
        try {
          assert.equal(await Promise.race([settled, delay(300).then(() => "waiting")]), "waiting");
          controller.abort(new Error("cancelado na fila"));
          await assert.rejects(second, /cancelado na fila/);
          assert.equal(called, false);
        } finally { release.resolve(); await first; await Promise.allSettled([second]); }
      });
    } finally {
      release.resolve();
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("proxy reconfere a fonte após esperar outro trabalho na mesma reserva", async () => {
  await withTempDir("ff-gpu-proxy-queue-", async root => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = root;
    const source = join(root, "source.mp4"); await writeFile(source, "original");
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    try {
      await withVideoGpuSlot(async () => {
        const first = detectVulkanScenes("ffmpeg", { path: "a" }, async () => {
          entered.resolve(); await release.promise;
          return { stdout: "", stderr: "Device 0 selected: NVIDIA\nVulkan decoder initialization successful\npixfmt:vulkan" };
        });
        await entered.promise;
        const proxy = generateProxy({ source, cacheDir: join(root, "cache"), ffmpeg: "nao-usado", ffprobe: "nao-usado" });
        try {
          assert.equal(await Promise.race([proxy.then(() => "completed", () => "rejected"), delay(500).then(() => "waiting")]), "waiting");
          await writeFile(source, "alterado"); release.resolve(); await first;
          await assert.rejects(proxy, (error: { code?: string }) => error.code === "E_PROXY_CHANGED");
        } finally { release.resolve(); await Promise.allSettled([first, proxy]); }
      });
    } finally {
      release.resolve();
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});
