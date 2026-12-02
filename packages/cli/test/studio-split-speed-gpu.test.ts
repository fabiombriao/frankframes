// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { renderComposition, resolveFfmpeg, splitClip } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("vídeo acelerado dividido preserva amostras CEF/Vulkan", { timeout: 180_000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-split-speed-gpu-", async dir => {
    await copyFile(media, join(dir, "video.mov"));
    const entry = join(dir, "index.html");
    for (const rate of [0.5, 1.5, 2]) {
      const beforePath = join(dir, `before-${rate}.mp4`), afterPath = join(dir, `after-${rate}.mp4`);
      const source = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="2"><video data-clip-id="v" src="video.mov" data-start="0" data-duration="2" data-playback-rate="${rate}" data-fade-in="1.5" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`;
      const render = async (outPath: string) => {
        const result = await renderComposition({ entry, outPath, frameRange: { startFrame: 29, endFrame: 32 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "draft", loudness: false });
        assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 3);
      };
      await writeFile(entry, source); await render(beforePath);
      await writeFile(entry, splitClip(source, { clipId: "v", at: 1, newId: "v2" })); await render(afterPath);
      const { ffmpeg } = await resolveFfmpeg();
      const sample = (file: string, x: number, y: number) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`, "-frames:v", "3", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
      for (const [x, y] of [[120, 100], [50, 150], [200, 80]]) {
        const before = sample(beforePath, x!, y!), after = sample(afterPath, x!, y!);
        assert.equal(before.length, 48); assert.equal(after.length, 48);
        for (let frame = 0; frame < 3; frame++) {
          let delta = 0;
          for (let pixel = 0; pixel < 4; pixel++) for (let channel = 0; channel < 3; channel++) {
            const index = frame * 16 + pixel * 4 + channel; delta += Math.abs(before[index]! - after[index]!);
          }
          assert.ok(delta / 12 < 6, `velocidade ${rate}, quadro ${frame + 29}, ponto ${x},${y}: diferença média ${delta / 12}`);
        }
      }
    }
  });
});

test("emenda descontínua preserva quadros CEF/Vulkan", { timeout: 240_000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-discontinuous-gpu-", async dir => {
    await copyFile(media, join(dir, "video.mov"));
    const entry = join(dir, "index.html");
    const style = 'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"';
    const wholeHtml = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="2"><video data-clip-id="a" src="video.mov" data-start="0" data-duration="1" data-has-audio="false" ${style}></video><video data-clip-id="b" src="video.mov" data-start="1" data-duration="1" data-offset="3" data-has-audio="false" ${style}></video></main>`;
    const firstHtml = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="2"><video data-clip-id="a" src="video.mov" data-start="0" data-duration="2" data-has-audio="false" ${style}></video></main>`;
    const secondHtml = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="2"><video data-clip-id="b" src="video.mov" data-start="0" data-duration="2" data-offset="2" data-has-audio="false" ${style}></video></main>`;
    // Cada quadro é renderizado como o primeiro do arquivo. Comparar arquivos com históricos de
    // encode diferentes mede a variação da taxa de bits, não a emenda: um quadro isolado do mesmo
    // conteúdo produz o mesmo pixel nas duas rotas.
    const render = async (html: string, name: string, frame: number) => {
      await writeFile(entry, html);
      const outPath = join(dir, `${name}-${frame}.mp4`);
      const result = await renderComposition({ entry, outPath, frameRange: { startFrame: frame, endFrame: frame + 1 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "high", loudness: false });
      assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 1);
      return outPath;
    };
    const { ffmpeg } = await resolveFfmpeg();
    const sample = (file: string, x: number, y: number) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
    const differences: number[] = [];
    for (const frame of [29, 30, 31]) {
      const whole = await render(wholeHtml, "whole", frame);
      const expected = await render(frame === 29 ? firstHtml : secondHtml, "reference", frame);
      for (const [x, y] of [[120, 100], [50, 150], [200, 80]]) {
        const combined = sample(whole, x!, y!), single = sample(expected, x!, y!);
        assert.equal(combined.length, 16); assert.equal(single.length, 16);
        let difference = 0;
        for (let pixel = 0; pixel < 4; pixel++) for (let channel = 0; channel < 3; channel++) difference += Math.abs(combined[pixel * 4 + channel]! - single[pixel * 4 + channel]!);
        differences.push(difference / 12);
        t.diagnostic(`quadro ${frame}, ponto ${x},${y}: diferença média ${difference / 12}`);
      }
    }
    assert.ok(differences.every(value => value <= 2), `diferenças das amostras: ${differences.join(", ")}`);
  });
});

test("divisão durante transição preserva imagem CEF/Vulkan", { timeout: 180_000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-split-transition-gpu-", async dir => {
    await copyFile(media, join(dir, "video.mov"));
    const entry = join(dir, "index.html");
    const style = 'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"';
    for (const preset of ["dissolver", "empurrar"]) {
      const source = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="2"><video data-clip-id="a" src="video.mov" data-start="0" data-duration="1.5" data-has-audio="false" ${style}></video><video data-clip-id="b" src="video.mov" data-start="a - 1" data-duration="1.5" data-offset="3" data-transition="${preset}" data-has-audio="false" ${style}></video></main>`;
      const render = async (html: string, name: string) => {
        await writeFile(entry, html);
        const outPath = join(dir, `${name}.mp4`);
        const result = await renderComposition({ entry, outPath, frameRange: { startFrame: 29, endFrame: 32 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "high", loudness: false });
        assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 3);
        return outPath;
      };
      const beforePath = await render(source, "before");
      const afterPath = await render(splitClip(source, { clipId: "b", at: 1, newId: "b2" }), "after");
      const afterOutgoing = await render(splitClip(source, { clipId: "a", at: 1, newId: "a2" }), "after-outgoing");
      const { ffmpeg } = await resolveFfmpeg();
      const sample = (file: string, x: number, y: number) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`, "-frames:v", "3", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
      for (const [x, y] of [[120, 100], [50, 150], [200, 80]]) {
        const before = sample(beforePath, x!, y!);
        assert.equal(before.length, 48);
        for (const path of [afterPath, afterOutgoing]) {
          const after = sample(path, x!, y!);
          assert.equal(after.length, 48);
          for (let frame = 0; frame < 3; frame++) {
            let delta = 0;
            for (let pixel = 0; pixel < 4; pixel++) for (let channel = 0; channel < 3; channel++) {
              const index = frame * 16 + pixel * 4 + channel; delta += Math.abs(before[index]! - after[index]!);
            }
            assert.ok(delta / 12 < 6, `${preset}, ${path}, quadro ${frame + 29}, ponto ${x},${y}: diferença média ${delta / 12}`);
          }
        }
      }
    }
  });
});

test("divisão preserva camadas internas animadas na GPU", { timeout: 180_000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-split-child-gpu-", async dir => {
    await copyFile(media, join(dir, "video.mov"));
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="2"><video data-clip-id="v" src="video.mov" data-start="0" data-duration="2" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><div data-clip-id="card" data-start="0" data-duration="2" style="position:absolute;left:32px;top:40px;width:192px;height:90px;background:#202940"><span data-enter="surgir dur=1.5 curve=linear" style="display:block;width:192px;height:90px;background:#efa35e"></span><p data-split="word" data-enter="surgir dur=1.5 curve=linear" style="position:absolute;top:10px;left:8px;margin:0;color:#fff;font:24px sans-serif">mais rápido agora</p></div></main>`;
    const render = async (html: string, name: string) => {
      await writeFile(entry, html);
      const outPath = join(dir, `${name}.mp4`);
      const result = await renderComposition({ entry, outPath, frameRange: { startFrame: 29, endFrame: 32 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "high", loudness: false });
      assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 3);
      return outPath;
    };
    const beforePath = await render(source, "before");
    const afterPath = await render(splitClip(source, { clipId: "card", at: 1, newId: "card2" }), "after");
    const { ffmpeg } = await resolveFfmpeg();
    const sample = (file: string, x: number, y: number) => execFileSync(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`, "-frames:v", "3", "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024 });
    for (const [x, y] of [[120, 80], [50, 60], [200, 120], [50, 150]]) {
      const before = sample(beforePath, x!, y!), after = sample(afterPath, x!, y!);
      assert.equal(before.length, 48); assert.equal(after.length, 48);
      for (let frame = 0; frame < 3; frame++) {
        let delta = 0;
        for (let pixel = 0; pixel < 4; pixel++) for (let channel = 0; channel < 3; channel++) {
          const index = frame * 16 + pixel * 4 + channel; delta += Math.abs(before[index]! - after[index]!);
        }
        assert.ok(delta / 12 < 6, `quadro ${frame + 29}, ponto ${x},${y}: diferença média ${delta / 12}`);
      }
    }
  });
});
