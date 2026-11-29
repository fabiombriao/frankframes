import { test } from "node:test";
import assert from "node:assert/strict";
import { validateIphoneReview } from "../src/iphone-review.ts";

test("revisão exige duração de vídeo e perfis compatíveis", () => {
  const video = { codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", profile: "High", level: 41, duration: "10", start_time: "0", width: 1920, height: 1080, avg_frame_rate: "30/1", r_frame_rate: "30/1", bit_rate: "1000000" };
  const audio = { codec_type: "audio", codec_name: "aac", profile: "LC", channels: 2, sample_rate: "48000", start_time: "0", duration: "10" };
  validateIphoneReview({ streams: [video, audio] }, 10, true, audio, video);
  for (const changed of [{ duration: "1" }, { profile: "High 10" }, { level: 42 }, { width: 3840 }, { avg_frame_rate: "120/1" }, { bit_rate: "70000000" }, { start_time: "3" }])
    assert.throws(() => validateIphoneReview({ streams: [{ ...video, ...changed }, audio] }, 10, true, audio, video), /E_REVIEW_OUTPUT/);
  for (const changed of [{ profile: "HE-AAC" }, { channels: 6 }, { sample_rate: "44100" }, { duration: "2" }, { start_time: "1" }])
    assert.throws(() => validateIphoneReview({ streams: [video, { ...audio, ...changed }] }, 10, true, audio, video), /E_REVIEW_OUTPUT/);
});
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { copyReviewSource } from "../src/iphone-review.ts";

test("cópia calcula hash dos bytes e respeita cancelamento", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ff-copy-test-"));
  try {
    const input = join(dir, "input"), output = join(dir, "output");
    const bytes = Buffer.alloc(1024 * 1024, 73);
    await writeFile(input, bytes);
    assert.equal(await copyReviewSource(input, output), createHash("sha256").update(bytes).digest("hex"));
    assert.deepEqual(await readFile(output), bytes);
    await assert.rejects(copyReviewSource(input, output), /EEXIST/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(copyReviewSource(input, join(dir, "cancelled"), controller.signal), { name: "AbortError" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("API exige booleano true explícito antes de acessar arquivos", async () => {
  const { createIphoneReview } = await import("../src/iphone-review.ts");
  for (const value of [false, undefined, "true", 1])
    await assert.rejects(createIphoneReview({ input: "x", output: "y.mp4", ffmpeg: "x", ffprobe: "x", allowH264: value as boolean }), /E_H264|opt-in/);
});
