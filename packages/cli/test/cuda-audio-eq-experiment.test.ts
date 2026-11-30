// FrankFrames — proprietário. Aceite opt-in para o protótipo CUDA, fora do produto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("protótipo CUDA de EQ preserva sinal neutro, tempo e referência", { timeout: 30000 }, t => {
  const executable = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!executable) return t.skip("compile o protótipo e defina FF_TEST_CUDA_AUDIO_EQ");
  const python = process.env.FF_TEST_CUDA_AUDIO_EQ_PYTHON || "python";
  const result = spawnSync(python, [resolve("scripts/bench/test-cuda-audio-eq.py"), resolve(executable)], {
    encoding: "utf8", timeout: 25000, windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || "teste CUDA não iniciou");
  const report = JSON.parse(result.stdout.trim()) as { neutral_exact: boolean; frames: number; impulse_frame: number; max_error: number };
  assert.equal(report.neutral_exact, true);
  assert.equal(report.frames, 240000);
  assert.equal(report.impulse_frame, 96000);
  assert.ok(report.max_error < 0.00002);
});
