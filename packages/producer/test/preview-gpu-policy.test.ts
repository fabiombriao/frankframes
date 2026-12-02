import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cudaOrientationFilters, fileDigest, frameCacheKey, probeVideoWithAudio } from "@frankframes/engine";
import { prepare, resolveFfmpeg } from "../src/index.ts";
import { vulkanRotation } from "../src/layered-vram.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("prévia de vídeo comum escolhe cache Vulkan em GPU NVIDIA", { timeout: 60000 }, async t => {
  const video = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-preview-gpu-policy-");
  const input = join(dir, "source.mp4"), entry = join(dir, "index.html"), home = join(dir, "home");
  await copyFile(video, input);
  await writeFile(entry, '<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="0.2" data-has-audio="false"></video></main>');
  const info = (await probeVideoWithAudio(pair.ffprobe, input)).video;
  const base = { digest: await fileDigest(input), fps: { num: 30, den: 1 }, offset: 0, duration: 0.2 };
  const legacy = frameCacheKey(base);
  const accelerated = frameCacheKey({ ...base, vulkan: true, vulkanFilters: vulkanRotation(info.rotation, info.displayWidth, info.displayHeight) });
  assert.notEqual(legacy, accelerated);
  for (const key of [legacy, accelerated]) {
    await mkdir(join(home, "cache", "frames", key), { recursive: true });
    await writeFile(join(home, "cache", "frames", key, ".complete"), "6");
  }
  const oldHome = process.env.FRANKFRAMES_HOME;
  process.env.FRANKFRAMES_HOME = home;
  try {
    const prepared = await prepare({ entry, ...pair });
    assert.equal(prepared.manifest?.clips[0]?.dir, accelerated);
    assert.equal(await readFile(join(home, "cache", "frames", legacy, ".complete"), "utf8"), "6");
  } finally { if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome; }
});

test("prévia de vídeo comum extrai quadros reais com Vulkan", { timeout: 120000 }, async t => {
  const video = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-preview-real-gpu-");
  const input = join(dir, "source.mp4"), entry = join(dir, "index.html"), home = join(dir, "home");
  await copyFile(video, input);
  await writeFile(entry, '<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="0.2" data-has-audio="false"></video></main>');
  const info = (await probeVideoWithAudio(pair.ffprobe, input)).video;
  const expected = frameCacheKey({ digest: await fileDigest(input), fps: { num: 30, den: 1 }, offset: 0, duration: 0.2, vulkan: true, vulkanFilters: vulkanRotation(info.rotation, info.displayWidth, info.displayHeight) });
  const oldHome = process.env.FRANKFRAMES_HOME;
  process.env.FRANKFRAMES_HOME = home;
  try {
    const prepared = await prepare({ entry, ...pair });
    const clip = prepared.manifest?.clips[0]; assert.ok(clip);
    assert.equal(clip.dir, expected); assert.equal(clip.frameCount, 6);
    const jpeg = await readFile(join(home, "cache", "frames", clip.dir, "000000.jpg"));
    assert.equal(jpeg[0], 0xff); assert.equal(jpeg[1], 0xd8);
    t.diagnostic(`cache Vulkan ${clip.frameCount} quadros; JPEG validado tem ${jpeg.length} bytes`);
  } finally { if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome; }
});

test("falha na prévia Vulkan não recorre à extração em CPU", { timeout: 60000 }, async t => {
  const video = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-preview-gpu-failure-");
  const input = join(dir, "source.mp4"), entry = join(dir, "index.html"), home = join(dir, "home");
  await copyFile(video, input);
  await writeFile(entry, '<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="0.2" data-has-audio="false"></video></main>');
  const digest = await fileDigest(input);
  const legacy = frameCacheKey({ digest, fps: { num: 30, den: 1 }, offset: 0, duration: 0.2 });
  const oldHome = process.env.FRANKFRAMES_HOME;
  process.env.FRANKFRAMES_HOME = home;
  try {
    await assert.rejects(prepare({ entry, ffmpeg: join(dir, "ffmpeg-inexistente.exe"), ffprobe: pair.ffprobe }), { code: "ENOENT" });
    await assert.rejects(access(join(home, "cache", "frames", legacy, ".complete")));
    assert.equal(await fileDigest(input), digest);
  } finally { if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome; }
});

test("prévia usa CUDA mesmo quando proxy antigo foi gerado em CPU", { timeout: 60000 }, async t => {
  const video = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-preview-cpu-proxy-");
  const input = join(dir, "source.mp4"), proxy = join(dir, "proxy.mp4"), entry = join(dir, "index.html"), home = join(dir, "home");
  await copyFile(video, input); await copyFile(video, proxy);
  await writeFile(entry, '<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="0.2" data-has-audio="false"></video></main>');
  const info = (await probeVideoWithAudio(pair.ffprobe, proxy)).video;
  assert.equal(info.mirrored, false);
  const base = { digest: await fileDigest(proxy), fps: { num: 30, den: 1 }, offset: 0, duration: 0.2 };
  const legacy = frameCacheKey(base), accelerated = frameCacheKey({ ...base, cudaFilters: cudaOrientationFilters(info.rotation) });
  for (const key of [legacy, accelerated]) { await mkdir(join(home, "cache", "frames", key), { recursive: true }); await writeFile(join(home, "cache", "frames", key, ".complete"), "6"); }
  const oldHome = process.env.FRANKFRAMES_HOME; process.env.FRANKFRAMES_HOME = home;
  try {
    const prepared = await prepare({ entry, ...pair, previewProxyFor: () => ({ file: proxy, key: "old-cpu-proxy", route: "cpu", cached: true }) });
    assert.equal(prepared.manifest?.clips[0]?.dir, accelerated);
    const freshHome = join(dir, "fresh-home"); process.env.FRANKFRAMES_HOME = freshHome;
    const actual = await prepare({ entry, ...pair, previewProxyFor: () => ({ file: proxy, key: "old-cpu-proxy", route: "cpu", cached: true }) });
    assert.equal(actual.manifest?.clips[0]?.dir, accelerated);
    assert.equal(actual.manifest?.clips[0]?.frameCount, 6);
    const jpeg = await readFile(join(freshHome, "cache", "frames", accelerated, "000000.jpg"));
    assert.equal(jpeg[0], 0xff); assert.equal(jpeg[1], 0xd8);
    t.diagnostic(`proxy previamente CPU decodificado com CUDA; JPEG ${jpeg.length} bytes no host`);
  } finally { if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome; }
});

test("prévia aplica orientação de proxy espelhado na GPU", { timeout: 60000 }, async t => {
  const video = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-preview-mirrored-proxy-");
  const input = join(dir, "source.mp4"), proxy = join(dir, "proxy.mp4"), entry = join(dir, "index.html"), home = join(dir, "home");
  await copyFile(video, input);
  execFileSync(pair.ffmpeg, ["-v", "error", "-display_vflip", "-i", input, "-c", "copy", "-y", proxy], { windowsHide: true });
  await writeFile(entry, '<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="0.2" data-has-audio="false"></video></main>');
  const info = (await probeVideoWithAudio(pair.ffprobe, proxy)).video; assert.equal(info.mirrored, true);
  const base = { digest: await fileDigest(proxy), fps: { num: 30, den: 1 }, offset: 0, duration: 0.2 };
  const cuda = frameCacheKey({ ...base, cudaFilters: cudaOrientationFilters(info.rotation) });
  const vulkan = frameCacheKey({ ...base, vulkan: true, vulkanFilters: [...vulkanRotation(info.rotation, info.displayWidth, info.displayHeight), "vflip_vulkan"] });
  for (const key of [cuda, vulkan]) { await mkdir(join(home, "cache", "frames", key), { recursive: true }); await writeFile(join(home, "cache", "frames", key, ".complete"), "6"); }
  const oldHome = process.env.FRANKFRAMES_HOME; process.env.FRANKFRAMES_HOME = home;
  try {
    const prepared = await prepare({ entry, ...pair, previewProxyFor: () => ({ file: proxy, key: "mirrored-proxy", route: "nvidia", cached: true }) });
    assert.equal(prepared.manifest?.clips[0]?.dir, vulkan);
  } finally { if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome; }
});
