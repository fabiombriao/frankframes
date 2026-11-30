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

test("Vídeo 3: edição do fundo chega à exportação CEF/Vulkan", { timeout: 300000 }, async t => {
  const source = process.env.FRANKFRAMES_ACCEPTANCE_PROJECT;
  if (!source || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_ACCEPTANCE_PROJECT e FRANKFRAMES_GPU_ACCEPTANCE");
  const hash = async (path: string) => { const h = createHash("sha256"); for await (const chunk of createReadStream(path)) h.update(chunk as Buffer); return h.digest("hex"); };
  await withTempDir("ff-video3-gpu-", async dir => {
    const files = ["index.html", "compositions/legendas.html", "assets/LeagueSpartan.ttf", "assets/OpenSans.ttf", "assets/Briao-logo-fundo-azul.png", "assets/fala-pele.mp4", "assets/swoosh.wav"];
    const originals = new Map(await Promise.all(files.map(async name => [name, await hash(join(source, name))] as const)));
    for (const name of files) { const target = join(dir, name); await mkdir(dirname(target), { recursive: true }); await copyFile(join(source, name), target); }
    const entry = join(dir, "index.html"), baseline = join(dir, "before.mp4"), edited = join(dir, "after.mp4");
    const render = async (outPath: string) => {
      const result = await renderComposition({ entry, outPath, frameRange: { startFrame: 315, endFrame: 316 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "draft", loudness: false });
      assert.equal(result.frames, 1); assert.equal(result.videoRoute, "cef-vulkan");
    };
    await render(baseline);
    const studio = await startStudio({ entry });
    try {
      const layers = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; revision: string }> };
      const layer = layers.layers.find(x => x.clipId === "fundo-folha"); assert.ok(layer);
      const response = await fetch(new URL("/api/layers", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: layer.id, revision: layer.revision, style: "z-index:2;background-color:#648b24;opacity:1" }) });
      assert.equal(response.status, 200, await response.clone().text());
      assert.match(await readFile(entry, "utf8"), /background-color:\s*#648b24/i);
    } finally { await studio.close(); }
    await render(edited);
    const { ffmpeg } = await resolveFfmpeg();
    const sample = (file: string, x: number, y: number) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
    const before = sample(baseline, 850, 1250), after = sample(edited, 850, 1250);
    assert.equal(before.length, 16); assert.equal(after.length, 16);
    const difference = Array.from({ length: 12 }, (_, i) => Math.abs(before[Math.floor(i / 3) * 4 + i % 3]! - after[Math.floor(i / 3) * 4 + i % 3]!)).reduce((a, b) => a + b, 0) / 12;
    assert.ok(difference > 10, `o ponto do fundo não mudou o suficiente: ${difference}`);
    const outsideBefore = sample(baseline, 10, 400), outsideAfter = sample(edited, 10, 400);
    assert.equal(outsideBefore.length, 16); assert.equal(outsideAfter.length, 16);
    const outsideDifference = Array.from({ length: 12 }, (_, i) => Math.abs(outsideBefore[Math.floor(i / 3) * 4 + i % 3]! - outsideAfter[Math.floor(i / 3) * 4 + i % 3]!)).reduce((a, b) => a + b, 0) / 12;
    assert.ok(outsideDifference < 5, `o ponto fora do cartão mudou: ${outsideDifference}`);
    for (const [name, original] of originals) assert.equal(await hash(join(source, name)), original, `original alterado: ${name}`);
  });
});
