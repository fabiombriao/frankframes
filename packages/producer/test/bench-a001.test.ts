// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchmark } from "../../../scripts/bench-a001.ts";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { resolveFfmpeg } from "@frankframes/producer";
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

test("PSNR em Vulkan distingue diferença nos tiles parciais e recusa vídeo fora de fase", { timeout: 120_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-psnr-a001-", async dir => {
    const baseline = join(dir, "baseline.mp4"), changed = join(dir, "changed.mp4"), shifted = join(dir, "shifted.mp4");
    for (const [output, luma] of [[baseline, "96"], [changed, "if(eq(N,0),112,if(gte(X,240)*gte(Y,240),112,96))"]]) {
      execFileSync(pair.ffmpeg, ["-v", "error", "-xerror", "-init_hw_device", "cuda=enc", "-filter_hw_device", "enc",
        "-f", "lavfi", "-i", `color=c=black:s=258x258:r=6:d=0.5,geq=lum='${luma}':cb=128:cr=128`,
        "-vf", "format=nv12,hwupload", "-c:v", "av1_nvenc", "-rc", "constqp", "-qp", "1", output!], { windowsHide: true });
    }
    const compare = (candidate: string) => compareA001Quality({ comparison: baseline, candidate, sceneStarts: [0, 1] }, pair);
    const none = await compare(baseline);
    assert.equal(none.psnrDb, "inf");
    assert.equal(none.videoReadbackBytes, 48);
    const diff = await compare(changed);
    assert.equal(diff.frames, 3);
    assert.equal(diff.videoReadbackBytes, 48);
    assert.equal(diff.worstFrame, 0);
    const expected = -20 * Math.log10(19 / 255);
    const whole = Number(diff.scenes[0]?.psnrDb), edge = Number(diff.scenes[1]?.psnrDb);
    assert.ok(Math.abs(whole - expected) < 0.06, JSON.stringify(diff));
    assert.ok(Math.abs(edge - (expected - 20 * Math.log10(18 / 258))) < 0.25, JSON.stringify(diff));
    execFileSync(pair.ffmpeg, ["-v", "error", "-xerror", "-nofind_stream_info", "-i", baseline,
      "-c", "copy", "-output_ts_offset", "0.166667", shifted], { windowsHide: true });
    await assert.rejects(compare(shifted), /ordem ou o tempo dos quadros/);
  });
});
