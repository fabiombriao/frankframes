import { test } from "node:test";
import assert from "node:assert/strict";
import { cudaProbeArgs, parseCudaProbe } from "../src/video-cuda-probe.ts";

test("sonda seleciona quadro antes de baixar e exige evidência CUDA e checksum", () => {
  const args = cudaProbeArgs("a.mp4", 9);
  assert.match(args.join(" "), /-hwaccel cuda -hwaccel_output_format cuda/);
  assert.match(args.join(" "), /trim=start_frame=9:end_frame=10,hwdownload,format=nv12,showinfo/);
  assert.throws(() => cudaProbeArgs("a", -1), /E_VIDEO_CUDA/);
  const log = "Format cuda chosen by get_format()\n[Parsed_showinfo_3] n:   0 pts: 9 checksum:ABCDEF12";
  assert.equal(parseCudaProbe(log), "ABCDEF12");
  assert.throws(() => parseCudaProbe("checksum:ABCDEF12"), /E_VIDEO_CUDA/);
  assert.throws(() => parseCudaProbe("Format cuda chosen by get_format()"), /E_VIDEO_CUDA/);
});

test("CUDA seleciona quadros reais de modo repetível", { skip: !process.env.FF_CUDA_TEST_VIDEO || !process.env.FF_CUDA_TEST_FFMPEG }, async () => {
  const { probeCudaFrame } = await import("../src/video-cuda-probe.ts");
  const ffmpeg = process.env.FF_CUDA_TEST_FFMPEG!;
  const path = process.env.FF_CUDA_TEST_VIDEO!;
  const a = await probeCudaFrame(ffmpeg, path, 2);
  const b = await probeCudaFrame(ffmpeg, path, 9);
  const again = await probeCudaFrame(ffmpeg, path, 2);
  assert.equal(a.checksum, again.checksum);
  assert.notEqual(a.checksum, b.checksum);
  await assert.rejects(() => probeCudaFrame(ffmpeg, path, 1000000), /E_VIDEO_CUDA/);
  console.log(JSON.stringify({ a, b, again }));
});
