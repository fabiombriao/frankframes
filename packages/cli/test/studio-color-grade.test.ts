// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-143 desativar LUT restaura a cor básica em vídeo rotacionado na prévia e em CEF/Vulkan", { timeout: 150_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar com NVIDIA Vulkan");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const chrome = await resolveChrome();
  await withTempDir("ff-studio-grade-", async dir => {
    const source = join(dir, "source.mp4"), input = join(dir, "rotated.mp4"), entry = join(dir, "index.html");
    execFileSync(ffmpeg, ["-v", "error", "-xerror", "-init_hw_device", "vulkan=ffgpu:NVIDIA", "-filter_hw_device", "ffgpu",
      "-f", "lavfi", "-i", "color=c=0xc04040:s=256x192:r=12:d=0.5,drawbox=color=0x4050a0:x=0:y=96:w=256:h=96:t=fill",
      "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-bf", "0", source]);
    execFileSync(ffmpeg, ["-v", "error", "-display_rotation", "90", "-i", source, "-c", "copy", input]);
    const cube = join(dir, "swap.cube");
    const cubeBody = "LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n";
    await writeFile(cube, cubeBody);
    const authored = `<!doctype html><main data-composition-id="grade" data-width="192" data-height="256" data-duration="0.5" data-fps="12"><video data-clip-id="v" data-duration="0.5" data-has-audio="false" src="rotated.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" data-video-grade='{"contrast":0.15,"temperature":0.12}'></video></main>`;
    await writeFile(entry, authored);
    const studio = await startStudio({ entry, audioCacheDir: join(dir, "audio-cache") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="v"]').click();
      const preview = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(preview);
      const inspect = async (strength: number | null) => {
        await preview.waitForFunction(strength => {
          const raw = document.querySelector('video[data-clip-id="v"]')?.getAttribute("data-video-grade");
          return raw && (JSON.parse(raw).lut?.strength ?? null) === strength && typeof (window as any).__ff?.seek === "function";
        }, {}, strength);
        return preview.evaluate(async () => {
          const player = (window as any).__ff;
          player.stopLive();
          await player.seek(90); await player.settle();
          const image = document.querySelector('[data-ff-media="v"]') as HTMLImageElement | HTMLVideoElement;
          const canvas = new OffscreenCanvas(192, 256), ctx = canvas.getContext("2d")!;
          ctx.drawImage(image, 0, 0);
          return { size: image instanceof HTMLVideoElement ? [image.videoWidth, image.videoHeight] : [image.naturalWidth, image.naturalHeight], colors: [32, 160].map(x => [...ctx.getImageData(x, 128, 1, 1).data].slice(0, 3)), cache: image.src };
        });
      };
      const exportColors = async (name: string) => {
        const outPath = join(dir, name + ".mp4");
        const rendered = await renderComposition({ entry, outPath, ffmpeg, ffprobe, vram: true, strictVram: true,
          gpu: "hardware", codec: "av1", preset: "draft", loudness: false, outputColorProfile: "rec709" });
        assert.deepEqual([rendered.videoRoute, rendered.frames], ["cef-vulkan", 6]);
        const meta = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "json", outPath], { encoding: "utf8" })).streams[0];
        assert.deepEqual([meta.width, meta.height, meta.color_space, meta.color_transfer, meta.color_primaries], [192, 256, "bt709", "bt709", "bt709"]);
        return [32, 160].map(x => {
          const rgba = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk",
            "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-i", outPath,
            "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=128:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:color_trc=iec61966-2-1:color_primaries=bt709:range=pc,hwdownload,format=rgba`,
            "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { maxBuffer: 256 });
          assert.equal(rgba.length, 16);
          return [...rgba.subarray(0, 3)];
        });
      };
      const initial = await inspect(null);
      assert.deepEqual(initial.size, [192, 256]);
      assert.ok(Math.abs(initial.colors[0]![0]! - initial.colors[1]![0]!) > 50);
      const mp4Before = await exportColors("grade-before");

      const edit = async (lut: boolean) => {
        await page.locator("#editColorGrade").click();
        await page.$eval("#colorGradeFile", input => { input.closest("details")!.open = true; });
        if (lut) {
          const upload = await page.waitForSelector('input[type="file"]#colorGradeFile');
          assert.ok(upload);
          await upload.uploadFile(cube);
        } else {
          await page.$eval("#colorGradeLutStrength", input => { (input as HTMLInputElement).value = "0"; });
        }
        const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/v/color-grade"));
        await page.locator("#applyColorGrade").click();
        const reply = await saved;
        assert.equal(reply.status(), 200, await reply.text());
        await page.waitForFunction(() => !document.querySelector<HTMLDialogElement>("#colorGradeDialog")?.open);
      };
      await edit(true);
      const activeHtml = await readFile(entry, "utf8");
      const lut = loadComposition(activeHtml).clips[0]!.videoGrade!.lut!;
      assert.match(lut.src, /^assets\/luts\//);
      assert.equal(await readFile(join(dir, lut.src), "utf8"), cubeBody);
      const active = await inspect(1);
      assert.notEqual(active.cache, initial.cache);
      const mp4With = await exportColors("grade-active");
      assert.ok(active.colors.every((pixel, i) => Math.abs(pixel[0]! - initial.colors[i]![2]!) < 12));
      assert.ok(mp4With.every((pixel, i) => Math.abs(pixel[0]! - mp4Before[i]![2]!) < 12));

      await edit(false);
      const disabled = await inspect(0);
      assert.deepEqual(disabled, initial);
      const mp4After = await exportColors("grade-disabled");
      assert.deepEqual(mp4After, mp4Before);
      for (const [expected, actual] of [[active.colors, mp4With], [initial.colors, mp4Before]] as const)
        assert.ok(expected.every((color, i) => color.every((value, c) => Math.abs(value - actual[i]![c]!) < 22)), JSON.stringify({ expected, actual }));
      const disabledHtml = await readFile(entry, "utf8");
      await page.locator("#editColorGrade").click();
      await page.$eval("#colorGradeFile", input => { input.closest("details")!.open = true; });
      await page.locator("#clearColorGradeLut").click();
      const replacement = await page.waitForSelector('input[type="file"]#colorGradeFile'); assert.ok(replacement);
      await replacement.uploadFile(cube);
      const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/v/color-grade"));
      await page.locator("#applyColorGrade").click(); assert.equal((await saved).status(), 200);
      assert.equal(loadComposition(await readFile(entry,"utf8")).clips[0]!.videoGrade!.lut!.strength, 1);
      await page.close();
      assert.equal((await fetch(studio.url + "api/undo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), disabledHtml);
      assert.equal((await fetch(studio.url + "api/undo", { method: "POST", body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), activeHtml);
      t.diagnostic(JSON.stringify({ preview: [initial.colors, active.colors], exports: [mp4Before, mp4With] }));
    } finally { await browser.close(); await studio.close(); }
  });
});
