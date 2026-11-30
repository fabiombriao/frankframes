// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("experimento WebGPU preserva picos extremos e última janela parcial", { timeout: 30000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_CHROME com WebGPU NVIDIA");
  const dir = await tempDir(t, "ff-waveform-webgpu-");
  const samples = 200;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  wav.writeInt16LE(-32768, 44); wav.writeInt16LE(16384, 44 + 80 * 2); wav.writeInt16LE(32767, 44 + 160 * 2);
  const file = join(dir, "test.wav");
  await writeFile(file, wav);
  const result = spawnSync(process.execPath, [resolve("scripts/bench-waveform-webgpu.ts"), file], { env: process.env, encoding: "utf8", timeout: 25000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim()) as { adapter: string; peaks: number; mismatches: number };
  assert.match(report.adapter, /nvidia/i);
  assert.equal(report.peaks, 3);
  assert.equal(report.mismatches, 0);
});
