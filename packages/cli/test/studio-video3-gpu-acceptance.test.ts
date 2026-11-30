// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("Vídeo 3: fundo e mix com legendas persistem e chegam à exportação CEF/Vulkan", { timeout: 300000 }, async t => {
  const source = process.env.FRANKFRAMES_ACCEPTANCE_PROJECT;
  if (!source || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_ACCEPTANCE_PROJECT e FRANKFRAMES_GPU_ACCEPTANCE");
  const hash = async (path: string) => { const h = createHash("sha256"); for await (const chunk of createReadStream(path)) h.update(chunk as Buffer); return h.digest("hex"); };
  await withTempDir("ff-video3-gpu-", async dir => {
    const files = ["index.html", "compositions/legendas.html", "assets/LeagueSpartan.ttf", "assets/OpenSans.ttf", "assets/Briao-logo-fundo-azul.png", "assets/fala-pele.mp4", "assets/swoosh.wav"];
    const originals = new Map(await Promise.all(files.map(async name => [name, await hash(join(source, name))] as const)));
    for (const name of files) { const target = join(dir, name); await mkdir(dirname(target), { recursive: true }); await copyFile(join(source, name), target); }
    const entry = join(dir, "index.html"), baseline = join(dir, "before.mp4"), edited = join(dir, "after.mp4");
    const render = async (outPath: string) => {
      const result = await renderComposition({ entry, outPath, frameRange: { startFrame: 312, endFrame: 327 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "draft", loudness: false });
      assert.equal(result.frames, 15); assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.hasAudio, true);
    };
    await render(baseline);
    let studio = await startStudio({ entry });
    const compositionInfo = async () => await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string; audioMixer: unknown[]; clips: { id: string }[] };
    const mixer = [{ group: "visual", track: 0, gain: 0.5, mute: false }];
    try {
      const layers = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; revision: string }> };
      const layer = layers.layers.find(x => x.clipId === "fundo-folha"); assert.ok(layer);
      const response = await fetch(new URL("/api/layers", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: layer.id, revision: layer.revision, style: "z-index:2;background-color:#648b24;opacity:1" }) });
      assert.equal(response.status, 200, await response.clone().text());
      const update = await fetch(new URL("/api/composition", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: (await compositionInfo()).revision, audioMixer: mixer }) });
      assert.equal(update.status, 200, await update.text());
      await studio.close();
      studio = await startStudio({ entry });
      const reopened = await compositionInfo();
      assert.deepEqual(reopened.audioMixer, mixer);
      assert.ok(reopened.clips.some(clip => clip.id === "legendas"));
      assert.equal(await hash(join(dir, "compositions/legendas.html")), originals.get("compositions/legendas.html"));
      assert.match(await readFile(entry, "utf8"), /background-color:\s*#648b24/i);
    } finally { await studio.close(); }
    await render(edited);
    const { ffmpeg } = await resolveFfmpeg();
    const sample = (file: string, x: number, y: number) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-nofind_stream_info", "-ss", "0.1", "-i", file, "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
    const before = sample(baseline, 850, 1250), after = sample(edited, 850, 1250);
    assert.equal(before.length, 16); assert.equal(after.length, 16);
    const difference = Array.from({ length: 12 }, (_, i) => Math.abs(before[Math.floor(i / 3) * 4 + i % 3]! - after[Math.floor(i / 3) * 4 + i % 3]!)).reduce((a, b) => a + b, 0) / 12;
    assert.ok(difference > 10, `o ponto do fundo não mudou o suficiente: ${difference}`);
    const outsideBefore = sample(baseline, 10, 400), outsideAfter = sample(edited, 10, 400);
    assert.equal(outsideBefore.length, 16); assert.equal(outsideAfter.length, 16);
    const outsideDifference = Array.from({ length: 12 }, (_, i) => Math.abs(outsideBefore[Math.floor(i / 3) * 4 + i % 3]! - outsideAfter[Math.floor(i / 3) * 4 + i % 3]!)).reduce((a, b) => a + b, 0) / 12;
    assert.ok(outsideDifference < 5, `o ponto fora do cartão mudou: ${outsideDifference}`);
    const energy = (file: string) => {
      const pcm = execFileSync(ffmpeg, ["-v", "error", "-nofind_stream_info", "-i", file, "-map", "0:a:0", "-vn", "-ac", "1", "-f", "f32le", "pipe:1"], { maxBuffer: 256 * 1024 });
      assert.ok(pcm.length >= 48000 * 0.49 * 4, "trecho sem amostras de áudio suficientes");
      let sum = 0;
      for (let i = 0; i < pcm.length; i += 4) sum += pcm.readFloatLE(i) ** 2;
      return Math.sqrt(sum / (pcm.length / 4));
    };
    const originalLevel = energy(baseline), editedLevel = energy(edited);
    assert.ok(originalLevel > 0.005, `fala inaudível antes do mix: ${originalLevel}`);
    const ratio = editedLevel / originalLevel;
    assert.ok(Math.abs(ratio - 0.5) < 0.05, `razão de amplitude do mix após exportar: ${ratio}`);
    for (const [name, original] of originals) assert.equal(await hash(join(source, name)), original, `original alterado: ${name}`);
  });
});
