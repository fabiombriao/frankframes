// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { loadComposition, parseVideoOverlay, videoOverlayStyle } from "@frankframes/contract";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { uploadRgba, vulkanDeviceArgs } from "../src/layered-vram.ts";
import { compositeVideoFilters, videoCompositeShader } from "../src/video-composite.ts";
import type { CompositeFrame } from "../src/video-composite.ts";
import { writeCefRenderPlan } from "../src/layered-encode.ts";
import type { PageFrame, VideoFrame } from "../src/layered-capture.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);

test("EDT-144 aceita regiões normalizadas, mascara o preview e recusa valores inválidos", () => {
  const shape: CompositeFrame = { rect: [0.125, 0.125, 0.75, 0.75], opacity: 1, blend: "multiply",
    mask: { shape: "rectangle", rect: [0.25, 0.25, 0.5, 0.5], feather: 0.5, invert: true } };
  assert.deepEqual(parseVideoOverlay(shape), shape);
  assert.match(videoOverlayStyle(shape), /mask-composite:exclude, intersect/);
  assert.match(videoOverlayStyle(shape), /mix-blend-mode:multiply/);
  assert.match(videoOverlayStyle({ ...shape, mask: { ...shape.mask!, shape: "ellipse" } }), /radial-gradient\(ellipse 25% 25% at 50% 50%, transparent 50%, black 100%\)/);
  assert.equal(parseVideoOverlay({ ...shape, mask: { ...shape.mask, feather: 1.01 } }), undefined);
  assert.equal(parseVideoOverlay({ ...shape, mask: { ...shape.mask, rect: [0.1, 0.2, 0.5, 0.9] } }), undefined);
  const html = `<main data-composition-id="x" data-duration="1"><video data-start="0" data-duration="1" src="v.mp4" data-video-overlay='${JSON.stringify(shape)}'></video></main>`;
  assert.deepEqual(loadComposition(html).clips[0]?.videoOverlay, shape);
  assert.ok(loadComposition(html.replaceAll("video ", "audio ").replace("</video>", "</audio>")).diagnostics.some(diagnostic => diagnostic.code === "E_VIDEO_OVERLAY_INVALID"));
});

test("EDT-144 mantém lacunas na faixa sem abrir decoders extras nem copiar pixels ao host", async t => {
  const directory = await tempDir(t, "ff-vulkan-overlay-plan-");
  const base = { clipId: "base", fit: "cover", position: [0.5, 0.5], zoom: 1, fx: 0.5, fy: 0.5, filter: "none" } satisfies VideoFrame;
  const video = (clipId: string): VideoFrame => ({ ...base, clipId, overlay: { rect: [0.1, 0.1, 0.6, 0.6] } });
  const frames: PageFrame[] = [null, "a", null, "b", null].map(clipId => ({ video: base, glass: [], ...(clipId ? {
    videoLayers: [{ video: base, opacity: 1 }, { video: video(clipId), opacity: 1 }],
  } : {}) }));
  const orientation = { rotation: 0 as const, mirrored: false, displayWidth: 64, displayHeight: 64 };
  const source = (clipId: string, start: number, duration: number) => ({ input: `${clipId}.mp4`, timing: { clipId, start, duration, offset: 0, playbackRate: 1, orientation } });
  await writeCefRenderPlan({ capture: { frames, hashes: new Map(), rgbFrames: new Set(), background: false },
    sources: [source("base", 0, 1.25), source("a", 0.25, 0.25), source("b", 0.75, 0.25)],
    directory, viewport: { width: 64, height: 64 }, fps: { num: 4, den: 1 }, outPath: join(directory, "out.mp4"), codec: "av1", preset: "draft", warnings: [] });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.equal(plan.split(/\r?\n/)[4], "3");
  assert.match(plan, /tpad=start=1:start_mode=clone:stop=1:stop_mode=clone/);
  assert.match(plan, /composite-video-1\.hook/);
  assert.doesNotMatch(plan, /hwdownload|hwupload/);
});

test("EDT-144 mantém fundo e borda sem halo ao sobrepor e mesclar em Vulkan", { timeout: 60_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar com NVIDIA Vulkan");
  const { ffmpeg } = await resolveFfmpeg();
  const directory = await tempDir(t, "ff-vulkan-composite-");
  const width = 64, height = 64;
  const background = [180, 40, 20, 255], overlay = [20, 80, 210, 255];
  const rgba = (color: number[]) => Buffer.alloc(width * height * 4, Buffer.from(color));
  await writeFile(join(directory, "base.rgba"), rgba(background));
  await writeFile(join(directory, "top.rgba"), rgba(overlay));
  const compose = async (frame: CompositeFrame) => {
    const file = "composite.hook";
    await writeFile(join(directory, file), videoCompositeShader([frame]));
    const graph = ["[0:v]" + uploadRgba + "[base]", "[1:v]" + uploadRgba + "[top]",
      ...compositeVideoFilters("base", "top", "overlay", file, { width, height }), "[overlay]hwdownload,format=rgba[out]"].join(";");
    const inputs = ["base.rgba", "top.rgba"].flatMap(name => ["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`, "-i", name]);
    const { stdout, stderr } = await run(ffmpeg, ["-v", "warning", "-xerror", ...vulkanDeviceArgs, ...inputs,
      "-filter_complex", graph, "-map", "[out]", "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { cwd: directory, encoding: "buffer" });
    assert.doesNotMatch(stderr.toString(), /shaderc|shader compilation|Failed parsing/i);
    assert.equal(stdout.length, width * height * 4);
    return (x: number, y: number) => [...stdout.subarray(4 * (y * width + x), 4 * (y * width + x + 1))];
  };
  const shape: CompositeFrame = { rect: [0.125, 0.125, 0.75, 0.75], opacity: 1,
    mask: { shape: "rectangle", rect: [0.25, 0.25, 0.5, 0.5], feather: 0.5 } };
  const pick = await compose(shape);
  assert.deepEqual(pick(5, 32), background);
  assert.deepEqual(pick(18, 32), background);
  assert.deepEqual(pick(32, 32), overlay);
  const alpha = (23.5 - 20) / 6;
  const expected = background.map((component, c) => Math.round(component + alpha * (overlay[c]! - component)));
  assert.ok(pick(23, 32).every((component, c) => Math.abs(component - expected[c]!) <= 2), JSON.stringify({ actual: pick(23, 32), expected }));
  const ellipse = await compose({ ...shape, blend: "multiply", mask: { ...shape.mask!, shape: "ellipse" } });
  assert.deepEqual(ellipse(20, 20), background);
  assert.ok(ellipse(32, 32).every((value, c) => Math.abs(value - Math.round(background[c]! * overlay[c]! / 255)) <= 2));
  const inverted = await compose({ ...shape, mask: { ...shape.mask!, invert: true } });
  assert.deepEqual(inverted(32, 32), background);
  assert.deepEqual(inverted(18, 32), overlay);
});
