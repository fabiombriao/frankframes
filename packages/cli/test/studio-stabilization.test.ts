// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { decodeCameraMotion, measureCameraMotion, stabilizeTrajectory } from "../../producer/src/video-stabilization.ts";
import { startStudio } from "../src/studio-server.ts";

const fps = { num: 24, den: 1 };
const html = (extra = "") => '<main data-composition-id="test" data-width="256" data-height="256" data-fps="24" data-duration="1.25">' +
  '<video data-clip-id="v" src="source.mp4" data-duration="1.25" data-offset="0.125" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" ' + extra + '></video></main>';

test("estabilização preserva panorâmica linear, reinicia por plano e limita o recorte", () => {
  const buffer = Buffer.from([12, 5, 3, 15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 10, 24, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(decodeCameraMotion(buffer, 3), [[0, 0], [4 / 128, -3 / 128], null]);
  assert.throws(() => decodeCameraMotion(buffer, 4), /quantidade/);
  const pan = stabilizeTrajectory([[0, 0], [.01, -.01], [.01, -.01], null, [-.02, .01], [-.02, .01]], 6, 1);
  assert.ok(pan.every(([x, y]) => Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9), JSON.stringify(pan));
  const shake = stabilizeTrajectory([[0, 0], [.06, 0], [-.12, 0], [.06, 0]], 3, 1);
  assert.ok(shake[1]![0] > 0.03 && shake[2]![0] < -0.03);
  assert.ok(shake.every(([x]) => Math.abs(x) <= 0.04));
});

test("Studio salva, reabre e desliga intensidade de estabilização", async () => {
  await withTempDir("ff-stabilization-edit-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, html());
    let studio = await startStudio({ entry });
    try {
      const modify = (value: string) => fetch(new URL("/api/clips/v", studio.url), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-video-stabilize": value } }),
      });
      assert.equal((await modify("75")).status, 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.videoStabilize, 75);
      assert.equal((await modify("101")).status, 400);
      await studio.close();
      studio = await startStudio({ entry });
      const data = await (await fetch(new URL("/api/composition", studio.url))).json();
      assert.equal(data.clips[0].videoStabilize, 75);
      assert.equal((await modify("0")).status, 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.videoStabilize, undefined);
    } finally { await studio.close(); }
  });
});

test("estabilização reduz tremor no MP4, reinicia no corte e preserva a fase da seleção", { timeout: 180_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em uma GPU NVIDIA");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-stabilization-gpu-", async dir => {
    const entry = join(dir, "index.html");
    const source = join(dir, "source.mp4");
    const hw = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
    const dx = "if(eq(mod(N,4),1),6,if(eq(mod(N,4),2),-4,if(eq(mod(N,4),3),4,0)))";
    const dy = "if(eq(mod(N,4),1),-4,if(eq(mod(N,4),3),2,0))";
    const x = "floor((X-(" + dx + "))/8)", y = "floor((Y-(" + dy + "))/8)";
    const textured = "64+mod(abs(sin(" + x + "*12.9898+" + y + "*78.233+if(gte(N,16),43.1,0)))*43758.5453,1)*120";
    const luma = "if(between(Y,112,137)*between(X,25+4*N,60+4*N),225," + textured + ")";
    execFileSync(ffmpeg, ["-v", "error", ...hw, "-f", "lavfi", "-i", "color=s=256x256:r=24:d=1.5,geq=lum='" + luma + "':cb=128:cr=128",
      "-vf", "format=nv12,hwupload", "-an", "-c:v", "av1_vulkan", "-b:v", "4M", source], { stdio: "pipe" });
    const native = await measureCameraMotion(ffmpeg, source, fps, 0, 30, dir);
    assert.deepEqual(native.slice(1, 5).map(change => change?.map(value => value * 128)), [[3, -2], [-5, 2], [4, 1], [-2, -1]]);
    assert.equal(native[16], null, "troca de plano deve interromper a trajetória");
    const render = async (name: string, strength: number, frameRange?: { startFrame: number; endFrame: number }) => {
      const outPath = join(dir, name + ".mp4");
      await writeFile(entry, html('data-video-stabilize="' + strength + '"'));
      const messages: string[] = [];
      const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "high",
        targetVideoBitrate: 4_000_000, workers: 1, onProgress: (_, __, message) => { if (message) messages.push(message); }, ...(frameRange ? { frameRange } : {}) });
      assert.equal(result.videoRoute, "cef-vulkan");
      assert.equal(result.frames, frameRange ? frameRange.endFrame - frameRange.startFrame : 30);
      assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join("\n"));
      return outPath;
    };
    const off = await render("original", 0);
    const on = await render("estabilizado", 100);
    const tremor = async (file: string) => {
      const motion = await measureCameraMotion(ffmpeg, file, fps, 0, 30, dir);
      const changes = motion.filter((change): change is NonNullable<typeof change> => change !== null);
      assert.ok(changes.length >= 26, JSON.stringify(motion));
      return changes.reduce((sum, [x, y]) => sum + Math.hypot(x, y) * 128, 0) / changes.length;
    };
    const before = await tremor(off), after = await tremor(on);
    t.diagnostic("média de deslocamento entre quadros na imagem de análise: " + before.toFixed(2) + " px → " + after.toFixed(2) + " px");
    assert.ok(after < before * 0.6, "estabilização deve reduzir o deslocamento médio em pelo menos 40%");

    const selected = await render("trecho", 100, { startFrame: 10, endFrame: 18 });
    const sample = (file: string, frame: number) => execFileSync(ffmpeg, ["-v", "error", ...hw,
      "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", String(Math.max(0, frame / 24 - 0.0001)), "-i", file,
      "-map", "0:v:0", "-vf", "scale_vulkan=w=16:h=16,hwdownload,format=nv12", "-frames:v", "1", "-f", "rawvideo", "-"], { maxBuffer: 512 });
    for (const frame of [0, 3, 7]) {
      const full = sample(on, 10 + frame), part = sample(selected, frame);
      assert.equal(full.length, 384); assert.equal(part.length, 384);
      assert.ok(full.reduce((sum, value, i) => sum + Math.abs(value - part[i]!), 0) / full.length < 3, "seleção moveu a fase do quadro " + frame);
    }
  });
});
