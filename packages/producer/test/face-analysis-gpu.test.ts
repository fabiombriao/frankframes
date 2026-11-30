// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { analyzeFaces } from "../src/face-analysis.ts";
import { indexFaceVideo } from "../src/face-video-packets.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";

const run = promisify(execFile);
const acceptance = process.env.FRANKFRAMES_GPU_ACCEPTANCE === "1";

test("rastreio AV1 usa decoder e inferência de hardware", { timeout: 90_000 }, async t => {
  const input = process.env.FRANKFRAMES_FACE_TEST_AV1;
  if (!acceptance || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_FACE_TEST_AV1");
  const result = await analyzeFaces(input, 0.25, 0.75);
  assert.match(result.adapter, /NVIDIA/);
  assert.equal(result.videoDecoder, "D3D11VideoDecoder");
  assert.ok(result.aspect > 1);
  assert.deepEqual(result.samples.map(sample => sample.time), [0, 0.25, 0.5]);
});

test("rastreio AVC abre MOV horizontal na GPU com janela fora de zero", { timeout: 90_000 }, async t => {
  const input = process.env.FRANKFRAMES_FACE_TEST_AVC;
  if (!acceptance || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_FACE_TEST_AVC");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  await withTempDir("ff-face-avc-", async directory => {
    const sample = join(directory, "sample.mov");
    // A fixture pode ter uma matriz de rotação. O remux usa os pacotes de vídeo originais.
    await run(ffmpeg, ["-nostdin", "-v", "error", "-display_rotation", "0", "-i", input,
      "-t", "4", "-map", "0:v:0", "-an", "-c:v", "copy", sample], { windowsHide: true });
    const index = await indexFaceVideo(ffprobe, sample, 1, 0.75);
    assert.match(index.config.codec, /^avc[13]\./);
    assert.equal(index.packets[0]?.type, "key");
    const result = await analyzeFaces(sample, 1, 0.75);
    assert.match(result.adapter, /NVIDIA/);
    assert.equal(result.videoDecoder, "D3D11VideoDecoder");
    assert.deepEqual(result.samples.map(frame => frame.time), [0, 0.25, 0.5]);
  });
});
