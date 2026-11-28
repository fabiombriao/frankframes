// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchmark } from "../../../scripts/bench-a001.ts";
import type { RenderResult } from "@frankframes/producer";

test("benchmark registra três rodadas e protege resultados existentes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "a001-test-"));
  try {
    const entry = join(dir, "input.html"), comparison = join(dir, "ref.mp4"), out = join(dir, "results");
    await writeFile(entry, "html"); await writeFile(comparison, "ref");
    let calls = 0, time = 0;
    const deps: Parameters<typeof benchmark>[1] = { gpu: async () => "GPU, driver", free: () => 3 * 1024 ** 3, now: () => ++time * 1000,
      render: async (options) => { calls++; options.onProgress?.("capture", 0); options.onProgress?.("encode", 80, "CEF em VRAM: 1357 frames, 555 texturas, 0 software, 59.890 s"); return { outPath: options.outPath, frames: 1357, durationSeconds: 45, codec: "av1", preset: "standard", hasAudio: true, hashes: new Map(), workDir: "", videoRoute: "cef-vulkan", warnings: [] } as RenderResult; } };
    await benchmark({ entry, comparison, out, cache: "quente" }, deps);
    const record = JSON.parse(await readFile(join(out, "run-1.json"), "utf8"));
    assert.equal(calls, 3); assert.equal(record.cef.softwareCallbacks, 0); assert.equal(record.frames, 1357); assert.equal(record.comparison, comparison); assert.ok(record.stageSeconds.capture > 0);
    await assert.rejects(benchmark({ entry, comparison, out, cache: "quente" }, deps));
    assert.equal(calls, 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
