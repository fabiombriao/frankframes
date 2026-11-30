// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { matteHeader } from "../../producer/src/video-person-matte.ts";
import { startStudio } from "../src/studio-server.ts";

const html = (src: string, strength: number) => '<main data-composition-id="test" data-width="288" data-height="512" data-fps="30" data-duration="0.4">' +
  '<video data-clip-id="v" src="' + src + '" data-duration="0.4" data-offset="1" data-video-matte="' + strength +
  '" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';

test("máscara AV1 preserva taxa racional, ordem e dimensões no contêiner", () => {
  const header = matteHeader({ num: 30000, den: 1001 }, 12);
  assert.equal(header.subarray(0, 4).toString(), "DKIF");
  assert.equal(header.subarray(8, 12).toString(), "AV01");
  assert.deepEqual([header.readUInt16LE(12), header.readUInt16LE(14), header.readUInt32LE(16), header.readUInt32LE(20), header.readUInt32LE(24)], [256, 256, 30000, 1001, 12]);
});

test("Studio salva intensidade de remoção de fundo e aceita desligar", async () => {
  await withTempDir("ff-matte-edit-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, html("source.mp4", 0));
    const studio = await startStudio({ entry });
    try {
      const save = async (value: string) => fetch(new URL("/api/clips/v", studio.url), { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-video-matte": value } }) });
      assert.equal((await save("66.5")).status, 200);
      const before = await readFile(entry, "utf8");
      assert.equal(loadComposition(before).clips[0]?.videoMatte, 66.5);
      assert.equal((await save("100.01")).status, 400);
      assert.equal(await readFile(entry, "utf8"), before);
      const state = await (await fetch(new URL("/api/composition", studio.url))).json();
      assert.equal(state.clips[0].videoMatte, 66.5);
      assert.equal((await save("0")).status, 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.videoMatte, undefined);
    } finally { await studio.close(); }
  });
});

test("remoção de fundo acompanha retrato em movimento e conserva áudio em CEF/Vulkan", { timeout: 180_000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_SEGMENT_TEST_VIDEO;
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE || !media) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_SEGMENT_TEST_VIDEO com o A001");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-matte-gpu-", async dir => {
    const entry = join(dir, "index.html");
    const asset = "source.mp4";
    // O caso cobre os quadros de 1,0 a 1,4 segundo em uma cópia isolada.
    await copyFile(media, join(dir, asset));
    const render = async (strength: number, name: string, range?: { startFrame: number; endFrame: number }) => {
      const outPath = join(dir, name + ".mp4");
      await writeFile(entry, html(asset, strength));
      const progress: string[] = [];
      const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "high",
        workers: 1, onProgress: (_, __, message) => { if (message) progress.push(message); }, ...(range ? { frameRange: range } : {}) });
      assert.equal(result.videoRoute, "cef-vulkan");
      assert.equal(result.frames, range ? range.endFrame - range.startFrame : 12);
      assert.ok(progress.some(line => /CEF em VRAM:.*0 software/.test(line)), progress.join("\n"));
      return outPath;
    };
    const off = await render(0, "sem-mascara");
    const on = await render(100, "com-mascara");
    const audio = (file: string) => execFileSync(ffmpeg, ["-v", "error", "-i", file, "-map", "0:a:0", "-c:a", "copy", "-f", "md5", "-"], { encoding: "utf8" });
    assert.equal(audio(off), audio(on));
    const samples = (file: string, count: number) => execFileSync(ffmpeg, [
      "-v", "error", "-xerror", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk",
      "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-i", file, "-map", "0:v:0",
      "-vf", "scale_vulkan=w=12:h=16,hwdownload,format=nv12", "-frames:v", String(count), "-f", "rawvideo", "-",
    ], { maxBuffer: 4096 });
    const original = samples(off, 12);
    const masked = samples(on, 12);
    assert.equal(original.length, 12 * 288); assert.equal(masked.length, original.length);
    let previousMask: Set<number> | undefined;
    for (let frame = 0; frame < 12; frame++) {
      const hidden = new Set<number>();
      let retained = 0;
      for (let i = 0; i < 192; i++) {
        const at = frame * 288 + i;
        if (original[at]! > 45 && masked[at]! < 26) hidden.add(i);
        if (original[at]! > 60 && Math.abs(original[at]! - masked[at]!) < 8) retained++;
      }
      assert.ok(hidden.size >= 20 && retained >= 20, "quadro " + frame + ": fundo " + hidden.size + ", pessoa " + retained);
      if (previousMask) {
        const overlap = [...hidden].filter(cell => previousMask!.has(cell)).length;
        assert.ok(overlap / Math.max(previousMask.size, hidden.size) > 0.55, "máscara piscou no quadro " + frame);
      }
      previousMask = hidden;
    }
    const selection = await render(100, "trecho", { startFrame: 4, endFrame: 8 });
    const selected = samples(selection, 4);
    const expected = masked.subarray(4 * 288, 8 * 288);
    assert.equal(selected.length, expected.length);
    const difference = selected.reduce((error, value, index) => error + Math.abs(value - expected[index]!), 0) / selected.length;
    t.diagnostic("diferença média entre seleção e quadros equivalentes no MP4 completo: " + difference.toFixed(2));
    assert.ok(difference < 7.5, "a máscara saiu de fase na seleção");
  });
});

test("remoção de fundo revela a camada inferior e acompanha a câmera lenta no Vulkan", { timeout: 180_000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_SEGMENT_TEST_VIDEO;
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE || !media) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_SEGMENT_TEST_VIDEO com o A001");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-matte-overlay-", async dir => {
    const entry = join(dir, "index.html"), outPath = join(dir, "overlay.mp4");
    await copyFile(media, join(dir, "subject.mp4"));
    const device = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
    execFileSync(ffmpeg, ["-v", "error", ...device, "-f", "lavfi", "-i", "color=blue:s=288x512:r=30:d=0.5", "-vf", "format=nv12,hwupload",
      "-c:v", "av1_vulkan", "-an", join(dir, "bottom.mp4")], { stdio: "pipe" });
    const composition = html("subject.mp4", 100)
      .replace('data-video-matte="100"', 'data-video-matte="100" data-playback-rate="0.5" data-frame-interpolation="fast" data-video-stabilize="10"')
      .replace("<video", '<video data-clip-id="bottom" src="bottom.mp4" data-has-audio="false" data-duration="0.4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><video');
    await writeFile(entry, composition);
    const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "high", workers: 1 });
    assert.equal(result.videoRoute, "cef-vulkan");
    assert.equal(result.frames, 12);
    const sample = execFileSync(ffmpeg, ["-v", "error", "-xerror", ...device, "-hwaccel", "vulkan", "-hwaccel_device", "vk",
      "-hwaccel_output_format", "vulkan", "-i", outPath, "-map", "0:v:0",
      "-vf", "libplacebo=w=8:h=8:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba", "-frames:v", "12", "-f", "rawvideo", "-"], { maxBuffer: 4096 });
    for (const frame of [0, 5, 11]) {
      const rgb = sample.subarray(frame * 256, frame * 256 + 256);
      assert.equal(rgb.length, 256);
      let blue = 0;
      for (let i = 0; i < rgb.length; i += 4) if (rgb[i + 2]! - Math.max(rgb[i]!, rgb[i + 1]!) > 110) blue++;
      assert.ok(blue > 10 && blue < 54, "quadro " + frame + " perdeu fundo ou pessoa: " + blue + "/64 células azuis");
    }
  });
});
