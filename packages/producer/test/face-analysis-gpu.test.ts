// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { analyzeFaces } from "../src/face-analysis.ts";
import { indexFaceVideo, selectFacePackets } from "../src/face-video-packets.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";

const run = promisify(execFile);
const acceptance = process.env.FRANKFRAMES_GPU_ACCEPTANCE === "1";

test("rastreio AV1 usa decoder e inferência de hardware", { timeout: 90_000 }, async t => {
  const input = process.env.FRANKFRAMES_FACE_TEST_AV1;
  if (!acceptance || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_FACE_TEST_AV1");
  await withTempDir("ff-face-av1-", async directory => {
    const sample = join(directory, "sample.mp4");
    await copyFile(input, sample);
    const result = await analyzeFaces(sample, 0.25, 0.75);
    assert.match(result.adapter, /NVIDIA/);
    assert.equal(result.videoDecoder, "D3D11VideoDecoder");
    assert.ok(result.aspect > 1);
    assert.deepEqual(result.samples.map(item => item.time), [0, 0.25, 0.5]);
  });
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

test("EDT-133: índice em fluxo coincide com seleção integral em AVC real", { timeout: 60000 }, async t => {
  const input = process.env.FRANKFRAMES_FACE_TEST_AVC;
  if (!acceptance || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_FACE_TEST_AVC");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  await withTempDir("ff-face-index-", async directory => {
    const sample = join(directory, "sample.mov");
    await run(ffmpeg, ["-nostdin", "-v", "error", "-display_rotation", "0", "-i", input,
      "-t", "4", "-map", "0:v:0", "-an", "-c:v", "copy", sample], { windowsHide: true });
    const raw = await run(ffprobe, ["-v", "error", "-nofind_stream_info", "-select_streams", "v:0", "-show_entries", "packet=pts_time,size,pos,flags", "-of", "compact=p=0", sample], { windowsHide: true });
    const size = (await stat(sample)).size;
    for (const [start, duration] of [[0, 0.5], [0.35, 0.75], [1, 0.75], [2.5, 0.5]]) {
      const actual = await indexFaceVideo(ffprobe, sample, start!, duration!);
      const from = actual.firstTimestamp, to = from + Math.round(actual.duration * 1e6);
      const expected: typeof actual.packets = [];
      let trailing = false;
      for (const line of raw.stdout.trim().split(/\r?\n/)) {
        const fields = Object.fromEntries(line.split("|").map(item => item.split("=", 2)));
        const timestamp = Math.round(Number(fields.pts_time) * 1e6), offset = Number(fields.pos), length = Number(fields.size);
        assert.ok(Number.isSafeInteger(offset) && offset >= 0 && length > 0 && offset + length <= size);
        const type = fields.flags!.includes("K") ? "key" as const : "delta" as const;
        if (type === "key") {
          if (timestamp >= to && expected.length) { if (trailing) break; trailing = true; }
          if (timestamp <= from) expected.length = 0;
        }
        if (expected.length || type === "key") expected.push({ timestamp, offset, size: length, type });
      }
      assert.deepEqual(actual.packets, expected, `intervalo ${start}–${start! + duration!}`);
    }
  });
});

test("EDT-133: índice de vídeo longo conserva os pacotes de trechos afastados", { timeout: 60000 }, async t => {
  const input = process.env.FRANKFRAMES_FACE_TEST_LONG;
  if (!acceptance || !input) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_FACE_TEST_LONG");
  const { ffprobe } = await resolveFfmpeg();
  const before = performance.now();
  const raw = await run(ffprobe, ["-v", "error", "-nofind_stream_info", "-select_streams", "v:0", "-show_entries", "packet=pts_time,size,pos,flags", "-of", "compact=p=0", input], { windowsHide: true });
  const fullMs = performance.now() - before;
  const size = (await stat(input)).size, lines = raw.stdout.trim().split(/\r?\n/);
  for (const start of [1, 30, 60]) {
    const began = performance.now();
    const actual = await indexFaceVideo(ffprobe, input, start, 0.75, undefined, true);
    const elapsed = performance.now() - began;
    async function* reference() { yield* lines; }
    const expected = await selectFacePackets(reference(), size, actual.firstTimestamp, actual.firstTimestamp + Math.round(actual.duration * 1e6));
    assert.deepEqual(actual.packets, expected);
    t.diagnostic(`início ${start}s: ${actual.packets.length} pacotes; fluxo ${elapsed.toFixed(1)}ms`);
  }
  t.diagnostic(`índice integral: ${lines.length} linhas, ${Buffer.byteLength(raw.stdout)} bytes, ${fullMs.toFixed(1)}ms; medição inclui apenas ffprobe`);
});
