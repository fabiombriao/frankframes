// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { createVideoThumbnailer } from "../src/thumbnail.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { withVideoGpuSlot } from "../src/gpu-slot.ts";
import type { FrameCacheOptions } from "@frankframes/engine";

test("miniatura nova aguarda GPU e aceita cancelamento; cache pronto continua disponível", { timeout: 60000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("requer GPU NVIDIA");
  const input = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!input) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO");
  await withTempDir("ff-thumbnail-slot-", async root => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = join(root, "slot");
    const release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
    const holder = withVideoGpuSlot(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const controller = new AbortController(), scheduled = Promise.withResolvers<void>();
    const thumb = createVideoThumbnailer(), pair = await resolveFfmpeg();
    const options = { ...pair, input, inputIdentity: input, root: join(root, "cache"), second: 0, signal: controller.signal,
      scheduleExtraction: ((extract, signal) => { scheduled.resolve(); return extract(signal); }) as NonNullable<FrameCacheOptions["scheduleExtraction"]> };
    try {
      const pending = thumb(options);
      const settled = pending.then(() => "completed", () => "rejected");
      await Promise.race([scheduled.promise, delay(15000, undefined, { ref: false }).then(() => { throw new Error("extração não agendada"); })]);
      assert.equal(await Promise.race([settled, delay(1500).then(() => "waiting")]), "waiting");
      controller.abort(new Error("cancelado"));
      await assert.rejects(pending, /cancelado/);
      release.resolve(); await holder;
      const ready = await thumb({ ...options, signal: new AbortController().signal });
      const heldAgain = Promise.withResolvers<void>(), releaseAgain = Promise.withResolvers<void>();
      const secondHolder = withVideoGpuSlot(async () => { heldAgain.resolve(); await releaseAgain.promise; });
      await heldAgain.promise;
      try {
        const cached = await Promise.race([thumb({ ...options, signal: new AbortController().signal,
          scheduleExtraction: () => { throw new Error("cache deveria evitar extração"); } }), delay(3000, undefined, { ref: false }).then(() => { throw new Error("cache aguardou GPU"); })]);
        assert.deepEqual(cached.jpeg, ready.jpeg);
      } finally { releaseAgain.resolve(); await secondHolder; }
    } finally {
      controller.abort(); release.resolve(); await Promise.allSettled([holder]);
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});
