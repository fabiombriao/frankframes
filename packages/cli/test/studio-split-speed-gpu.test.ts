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
    const entry = join(dir, "index.html"), beforePath = join(dir, "before.mp4"), afterPath = join(dir, "after.mp4");
    const source = '<main data-composition-id="test" data-width="256" data-height="256" data-fps="30" data-duration="2"><video data-clip-id="v" src="video.mov" data-start="0" data-duration="2" data-playback-rate="1.5" data-fade-in="1.5" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>';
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
        assert.ok(delta / 12 < 6, `quadro ${frame + 29}, ponto ${x},${y}: diferença média ${delta / 12}`);
      }
    }
  });
});
