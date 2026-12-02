// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { MediaRotationError, extractFrames, fileDigest, frameCacheKey, jpegSize, openSessionFor, probeVideo, resolveChrome, startServer } from "@frankframes/engine";
import { RenderError, prepare } from "../src/render.ts";
import { renderComposition } from "../src/render-policy.ts";
import { vulkanRotation } from "../src/layered-vram.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { createVideoThumbnailer } from "../src/thumbnail.ts";
import { inspectFrames } from "../src/frames.ts";
import { physicalVideoGpuPolicy } from "../src/video-gpu-policy.ts";
import type { FfmpegPair } from "../src/ffmpeg.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

/**
 * EDT-86: vídeo de celular em retrato é gravado em paisagem com uma Display Matrix de rotação. Extração, preview,
 * Studio e render passam pelos mesmos frames extraídos (`<video>` vira `<img>`), então a orientação tem de ser a de
 * exibição em todos; rotação que o navegador e o FFmpeg não aplicariam igual falha alto com `E_MEDIA_ROTATION`.
 */
const run = promisify(execFile);
const FPS = { num: 10, den: 1 };

type Color = "R" | "G" | "B" | "?";
type Corners = [Color, Color, Color, Color];

/**
 * Padrão assimétrico gravado em 160x96: metade esquerda vermelha, direita azul, quadrado verde no canto superior
 * esquerdo. Cada orientação de exibição dá uma combinação única nos quatro cantos (tl, tr, bl, br).
 */
const SOURCE = "color=c=red:s=160x96:r=10:d=1,drawbox=x=iw/2:y=0:w=iw/2:h=ih:color=blue:t=fill,drawbox=x=0:y=0:w=40:h=32:color=lime:t=fill";

interface Case {
  name: string;
  /** Opções de entrada do FFmpeg que gravam a Display Matrix (`-c copy`, sem tocar nos pixels). */
  flags: string[];
  rotation: number;
  mirrored: boolean;
  /** Tamanho em que o vídeo aparece. */
  display: [number, number];
  /** Cantos esperados do frame de exibição, derivados da geometria acima. */
  corners: Corners;
}

const CASES: Case[] = [
  { name: "sem rotação", flags: [], rotation: 0, mirrored: false, display: [160, 96], corners: ["G", "B", "R", "B"] },
  { name: "rotação -90 (celular em retrato)", flags: ["-display_rotation", "270"], rotation: -90, mirrored: false, display: [96, 160], corners: ["R", "G", "B", "B"] },
  { name: "rotação 90", flags: ["-display_rotation", "90"], rotation: 90, mirrored: false, display: [96, 160], corners: ["B", "B", "G", "R"] },
  { name: "rotação 180", flags: ["-display_rotation", "180"], rotation: -180, mirrored: false, display: [160, 96], corners: ["B", "R", "B", "G"] },
  { name: "espelho horizontal", flags: ["-display_hflip"], rotation: -180, mirrored: true, display: [160, 96], corners: ["B", "G", "B", "R"] },
];

async function ffmpegOrSkip(t: TestContext): Promise<FfmpegPair | undefined> {
  const pair = await resolveFfmpeg();
  try {
    await run(pair.ffmpeg, ["-hide_banner", "-version"], { timeout: 15_000 });
    return pair;
  } catch {
    t.skip("ffmpeg não encontrado");
    return undefined;
  }
}

async function chromeOrSkip(t: TestContext): Promise<boolean> {
  try {
    await resolveChrome();
    return true;
  } catch {
    t.skip("Chrome não encontrado");
    return false;
  }
}

/** Gera o vídeo 160x96 e regrava só o contêiner com a Display Matrix pedida. */
async function makeVideo(pair: FfmpegPair, dir: string, name: string, flags: string[]): Promise<string> {
  const base = join(dir, `${name}-base.mp4`);
  const encoder = await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4";
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", SOURCE, "-c:v", encoder, "-pix_fmt", "yuv420p", "-y", base]);
  const out = join(dir, `${name}.mp4`);
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", ...flags, "-i", base, "-c", "copy", "-y", out]);
  return out;
}

/** Cor dominante de cada canto (3 px para dentro), a partir dos pixels RGB crus. */
function cornersOf(rgb: Buffer, stride: number, x0: number, y0: number, width: number, height: number): Corners {
  const at = (x: number, y: number): Color => {
    const offset = ((y0 + y) * stride + x0 + x) * 3;
    const [r, g, b] = [rgb[offset]!, rgb[offset + 1]!, rgb[offset + 2]!];
    if (r > 180 && g < 90 && b < 90) return "R";
    if (g > 180 && r < 90 && b < 90) return "G";
    if (b > 180 && r < 90 && g < 90) return "B";
    return "?";
  };
  return [at(3, 3), at(width - 4, 3), at(3, height - 4), at(width - 4, height - 4)];
}

/** Decodifica uma imagem (JPEG ou PNG) para RGB cru com o próprio FFmpeg do projeto. */
async function decodeRgb(pair: FfmpegPair, file: string, bytes: number): Promise<Buffer> {
  const { stdout } = await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], {
    encoding: "buffer",
    maxBuffer: 64 << 20,
  });
  assert.equal(stdout.length, bytes, `${basename(file)}: tamanho do RGB cru`);
  return stdout;
}

const composition = (video: string): string => `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}</style></head><body>
<div data-composition-id="rot" data-root="true" data-width="256" data-height="256" data-fps="10" data-duration="1">
  ${video}
</div></body></html>`;

test("probe: dimensões gravadas, rotação e dimensões de exibição do FFmpeg real", { timeout: 120_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined) return;
  const dir = await tempDir(t, "ff-rot-probe-");
  for (const item of CASES) {
    const file = await makeVideo(pair, dir, `p${item.rotation}${item.mirrored ? "m" : ""}`, item.flags);
    const probe = await probeVideo(pair.ffprobe, file);
    assert.deepEqual(
      { w: probe.width, h: probe.height, rotation: probe.rotation, mirrored: probe.mirrored, dw: probe.displayWidth, dh: probe.displayHeight },
      { w: 160, h: 96, rotation: item.rotation, mirrored: item.mirrored, dw: item.display[0], dh: item.display[1] },
      item.name,
    );
    assert.ok(probe.duration > 0.9 && probe.duration < 1.2, `duração ${probe.duration}`);
  }
});

test("extração: o frame sai na orientação de exibição, com o tamanho do probe", { timeout: 120_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined) return;
  const dir = await tempDir(t, "ff-rot-extract-");
  for (const item of CASES) {
    const file = await makeVideo(pair, dir, `e${item.rotation}${item.mirrored ? "m" : ""}`, item.flags);
    const probe = await probeVideo(pair.ffprobe, file);
    const out = join(dir, `frames-${item.rotation}${item.mirrored ? "m" : ""}`);
    await extractFrames({
      ffmpeg: pair.ffmpeg,
      input: file,
      outDir: out,
      fps: FPS,
      expectDisplay: { width: probe.displayWidth, height: probe.displayHeight },
    });
    const [w, h] = item.display;
    const rgb = await decodeRgb(pair, join(out, "000000.jpg"), w * h * 3);
    assert.deepEqual(cornersOf(rgb, w, 0, 0, w, h), item.corners, `${item.name}: orientação do frame extraído`);
  }
});

test("extração falha alto quando o frame não tem o tamanho de exibição", { timeout: 120_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined) return;
  const dir = await tempDir(t, "ff-rot-mismatch-");
  const file = await makeVideo(pair, dir, "m", ["-display_rotation", "270"]);
  // 160x96 é o tamanho gravado, não o de exibição (96x160): o que o FFmpeg entrega não bate e a extração recusa.
  await assert.rejects(
    extractFrames({ ffmpeg: pair.ffmpeg, input: file, outDir: join(dir, "out"), fps: FPS, expectDisplay: { width: 160, height: 96 } }),
    (error: unknown) => error instanceof MediaRotationError && error.code === "E_MEDIA_ROTATION" && error.message.includes("96x160") && error.hint.length > 0,
  );
});

test("render e preview mostram o frame na mesma orientação do frame extraído", { timeout: 300_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined || !(await chromeOrSkip(t))) return;
  const dir = await tempDir(t, "ff-rot-render-");

  // -90 é o caso do celular em retrato; 90 e o espelho cobrem as demais; todos pelo caminho do render e do preview.
  for (const item of CASES.filter((c) => ["rotação -90 (celular em retrato)", "rotação 90", "espelho horizontal"].includes(c.name))) {
    const slug = `r${item.rotation}${item.mirrored ? "m" : ""}`;
    await makeVideo(pair, dir, slug, item.flags);
    const [w, h] = item.display;
    const entry = join(dir, `${slug}.html`);
    await writeFile(entry, composition(`<video data-clip-id="v" data-start="0" src="${slug}.mp4" style="position:absolute;left:0;top:0;width:${w}px;height:${h}px;object-fit:fill"></video>`));

    const prepared = await prepare({ entry, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe });
    assert.ok(prepared.manifest !== undefined && prepared.mediaDir !== undefined, "o vídeo precisa gerar manifesto");
    const clip = prepared.manifest.clips[0]!;
    assert.deepEqual(
      clip.orientation,
      { rotation: item.rotation, mirrored: item.mirrored, displayWidth: w, displayHeight: h },
      `${item.name}: o manifesto leva a orientação de exibição`,
    );

    // Frame extraído (o que o render e o preview servem em `/__ff_media/`).
    const extracted = await decodeRgb(pair, join(prepared.mediaDir, clip.dir, "000000.jpg"), w * h * 3);
    const extractedCorners = cornersOf(extracted, w, 0, 0, w, h);
    assert.deepEqual(extractedCorners, item.corners, `${item.name}: frame extraído`);

    // Frame renderizado: a captura do Chrome com a `<img>` no lugar do `<video>`.
    const server = await startServer(prepared.entryDir, {
      mediaRoot: prepared.mediaDir,
      manifest: prepared.manifest,
      page: { path: basename(prepared.entry), html: prepared.compiledHtml },
    });
    const session = await openSessionFor(server, { url: `${server.url}${basename(prepared.entry)}`, viewport: prepared.viewport, gpu: "software" });
    try {
      await session.seekFrame(0, FPS);
      const shown = await session.evaluate<{ natural: [number, number]; box: [number, number] }>(`(() => {
        const img = document.querySelector("img[data-ff-media]");
        const rect = img.getBoundingClientRect();
        return { natural: [img.naturalWidth, img.naturalHeight], box: [Math.round(rect.width), Math.round(rect.height)] };
      })()`);
      assert.deepEqual(shown.natural, [w, h], `${item.name}: a <img> tem o tamanho de exibição, não o gravado`);
      assert.deepEqual(shown.box, [w, h]);

      const png = join(dir, `${slug}.png`);
      await writeFile(png, (await session.capture()).png);
      const { width, height } = prepared.viewport;
      const rgb = await decodeRgb(pair, png, width * height * 3);
      assert.deepEqual(cornersOf(rgb, width, 0, 0, w, h), extractedCorners, `${item.name}: o frame renderizado tem a orientação do frame extraído`);
    } finally {
      await session.close();
      await server.close();
    }
  }
});

test("prévia Vulkan respeita espelhamento com quatro rotações", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU NVIDIA");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-vulkan-mirror-");
  const base = join(dir, "base.mp4");
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", SOURCE, "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", base], { windowsHide: true });
  const rotations = [0, 90, 180, 270];
  const oldHome = process.env.FRANKFRAMES_HOME;
  process.env.FRANKFRAMES_HOME = join(dir, "home");
  try {
    for (const angle of rotations) {
      const file = join(dir, `mirror-${angle}.mp4`), entry = join(dir, `mirror-${angle}.html`);
      await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-display_rotation", String(angle), "-display_vflip", "-i", base, "-c", "copy", "-y", file], { windowsHide: true });
      const info = await probeVideo(pair.ffprobe, file); assert.equal(info.mirrored, true);
      await writeFile(entry, composition(`<video data-clip-id="v" data-start="0" data-duration="0.2" src="mirror-${angle}.mp4"></video>`).replace('data-duration="1"', 'data-duration="0.2"'));
      const prepared = await prepare({ entry, ...pair });
      const clip = prepared.manifest?.clips[0]; assert.ok(clip && prepared.mediaDir);
      const key = frameCacheKey({ digest: await fileDigest(file), fps: FPS, offset: 0, duration: 0.2, vulkan: true, vulkanFilters: [...vulkanRotation(info.rotation, info.displayWidth, info.displayHeight), "vflip_vulkan"] });
      assert.equal(clip.dir, key);
      const normal = CASES.find(item => !item.mirrored && item.rotation === info.rotation); assert.ok(normal);
      const expected = [normal.corners[2], normal.corners[3], normal.corners[0], normal.corners[1]];
      const rgb = await decodeRgb(pair, join(prepared.mediaDir, clip.dir, "000000.jpg"), info.displayWidth * info.displayHeight * 3);
      assert.deepEqual(cornersOf(rgb, info.displayWidth, 0, 0, info.displayWidth, info.displayHeight), expected, `matriz ${angle}°, rotação lida ${info.rotation}°`);
      t.diagnostic(`matriz ${angle}°: rotação ${info.rotation}°, extração Vulkan; leitura ${rgb.length} bytes RGB`);
    }
  } finally { if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome; }
});

test("miniatura Vulkan respeita espelhamento com quatro rotações", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU NVIDIA");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-thumb-mirror-");
  const base = join(dir, "base.mp4"), thumbnail = createVideoThumbnailer();
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", SOURCE, "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", base], { windowsHide: true });
  for (const angle of [0, 90, 180, 270]) {
    const file = join(dir, `source-${angle}.mp4`), image = join(dir, `thumb-${angle}.jpg`);
    await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-display_rotation", String(angle), "-display_vflip", "-i", base, "-c", "copy", "-y", file], { windowsHide: true });
    const info = await probeVideo(pair.ffprobe, file); assert.equal(info.mirrored, true);
    const result = await thumbnail({ ...pair, input: file, inputIdentity: file, second: 0, root: join(dir, "cache"), signal: new AbortController().signal, scheduleExtraction: (extract, signal) => extract(signal) });
    assert.equal(result.route, "nvidia");
    await writeFile(image, result.jpeg);
    const rgb = await decodeRgb(pair, image, info.displayWidth * info.displayHeight * 3);
    const normal = CASES.find(item => !item.mirrored && item.rotation === info.rotation); assert.ok(normal);
    assert.deepEqual(cornersOf(rgb, info.displayWidth, 0, 0, info.displayWidth, info.displayHeight), [normal.corners[2], normal.corners[3], normal.corners[0], normal.corners[1]]);
  }
});

test("inspeção Vulkan gera PNG e estatísticas com rotação e espelhamento", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU NVIDIA");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-inspect-mirror-");
  const base = join(dir, "base.mp4");
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", SOURCE, "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", base], { windowsHide: true });
  for (const angle of [0, 90, 180, 270]) for (const mirrored of [false, true]) {
    const slug = `${angle}-${mirrored}`, file = join(dir, `source-${slug}.mp4`);
    await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-display_rotation", String(angle), ...(mirrored ? ["-display_vflip"] : []), "-i", base, "-c", "copy", "-y", file], { windowsHide: true });
    const info = await probeVideo(pair.ffprobe, file); assert.equal(info.mirrored, mirrored);
    const single = await inspectFrames({ ...pair, input: file, at: "0", outDir: join(dir, `single-${slug}`) });
    const report = await inspectFrames({ ...pair, input: file, at: "0,0.2", outDir: join(dir, `frames-${slug}`) });
    assert.equal(report.processing?.route, "vulkan"); assert.equal(report.processing?.analysisReadbackBytes, 32);
    assert.equal(report.frames.length, 2);
    assert.deepEqual(await readFile(single.frames[0]!.png), await readFile(report.frames[0]!.png));
    assert.equal(single.frames[0]!.meanLuma, report.frames[0]!.meanLuma);
    assert.equal(single.frames[0]!.stdLuma, report.frames[0]!.stdLuma);
    const normal = CASES.find(item => !item.mirrored && item.rotation === info.rotation); assert.ok(normal);
    const expected = mirrored ? [normal.corners[2], normal.corners[3], normal.corners[0], normal.corners[1]] : normal.corners;
    for (const frame of [...single.frames, ...report.frames]) {
      assert.ok(frame.meanLuma > 0 && frame.stdLuma > 0);
      const rgb = await decodeRgb(pair, frame.png, info.displayWidth * info.displayHeight * 3);
      assert.deepEqual(cornersOf(rgb, info.displayWidth, 0, 0, info.displayWidth, info.displayHeight), expected);
    }
    t.diagnostic(`rotação ${angle}°, espelho ${mirrored}: 32 bytes de métricas; PNGs transferem quadros para o host`);
  }
});

test("inspeção Vulkan orienta quadro real espelhado", { timeout: 120_000 }, async t => {
  const source = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !source) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-inspect-real-mirror-");
  const hash = await fileDigest(source), input = join(dir, "source.mp4");
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-display_rotation", "90", "-display_vflip", "-i", source, "-map", "0:v:0", "-t", "0.5", "-c", "copy", "-y", input], { windowsHide: true });
  const info = await probeVideo(pair.ffprobe, input); assert.ok(info.mirrored && Math.abs(info.rotation) === 90);
  const report = await inspectFrames({ ...pair, input, at: "0", outDir: join(dir, "frames") });
  assert.equal(report.processing?.route, "vulkan"); assert.equal(report.processing?.analysisReadbackBytes, 16);
  const thumbnail = await createVideoThumbnailer()({ ...pair, input, inputIdentity: input, second: 0, root: join(dir, "thumb-cache"), signal: new AbortController().signal, scheduleExtraction: (extract, signal) => extract(signal) });
  assert.equal(thumbnail.route, "nvidia");
  const thumbPath = join(dir, "thumb.jpg"); await writeFile(thumbPath, thumbnail.jpeg);
  const size = jpegSize(thumbnail.jpeg);
  const { stdout: reduced } = await run(pair.ffmpeg, ["-v", "error", "-i", report.frames[0]!.png, "-vf", `scale=${size.width}:${size.height}`, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { encoding: "buffer", maxBuffer: 1024 * 1024, windowsHide: true });
  const thumbRgb = await decodeRgb(pair, thumbPath, size.width * size.height * 3);
  assert.equal(reduced.length, thumbRgb.length);
  const mean = thumbRgb.reduce((sum, value, i) => sum + Math.abs(value - reduced[i]!), 0) / thumbRgb.length;
  t.diagnostic(`${size.width}x${size.height}, diferença RGB média ${mean.toFixed(2)}; ${thumbRgb.length + reduced.length} bytes lidos para comparação; PNG no host`);
  assert.ok(mean < 12, `inspeção versus miniatura: ${mean}`);
  assert.equal(await fileDigest(source), hash);
});

test("miniatura espelhada reduz vídeo real na GPU e preserva cache", { timeout: 120_000 }, async t => {
  const source = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !source) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-thumb-real-");
  const originalHash = await fileDigest(source);
  const normal = join(dir, "normal.mp4"), mirror = join(dir, "mirror.mp4");
  for (const [file, flags] of [[normal, []], [mirror, ["-display_vflip"]]] as const) {
    await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-display_rotation", "0", ...flags, "-i", source, "-map", "0:v:0", "-c", "copy", "-y", file], { windowsHide: true });
  }
  assert.equal((await probeVideo(pair.ffprobe, mirror)).mirrored, true);
  const thumbnail = createVideoThumbnailer();
  let scheduled = 0;
  const generate = (input: string) => thumbnail({ ...pair, input, inputIdentity: input, second: 0, root: join(dir, "cache"), signal: new AbortController().signal, scheduleExtraction: (extract, signal) => { scheduled++; return extract(signal); } });
  const plain = await generate(normal), flipped = await generate(mirror), cached = await generate(mirror);
  assert.equal(plain.route, "nvidia"); assert.equal(flipped.route, "nvidia");
  assert.equal(scheduled, 2); assert.equal(flipped.key, cached.key); assert.deepEqual(flipped.jpeg, cached.jpeg);
  const size = jpegSize(flipped.jpeg); assert.deepEqual(jpegSize(plain.jpeg), size);
  assert.ok(Math.max(size.width, size.height) <= 256 && Math.max(size.width, size.height) >= 254);
  await writeFile(join(dir, "plain.jpg"), plain.jpeg); await writeFile(join(dir, "flipped.jpg"), flipped.jpeg);
  await extractFrames({ ffmpeg: pair.ffmpeg, input: normal, outDir: join(dir, "vulkan-plain"), fps: { num: 1, den: 1 }, offset: 0, thumbnailMaxEdge: 256, vulkanFilters: [`libplacebo=w=${size.width}:h=${size.height}`] });
  const cuda = await decodeRgb(pair, join(dir, "plain.jpg"), size.width * size.height * 3);
  const a = await decodeRgb(pair, join(dir, "vulkan-plain", "000000.jpg"), size.width * size.height * 3);
  const b = await decodeRgb(pair, join(dir, "flipped.jpg"), size.width * size.height * 3);
  let difference = 0, horizontal = 0, unchanged = 0;
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width * 3; x++) {
    const value = a[y * size.width * 3 + x]!;
    difference += Math.abs(value - b[(size.height - 1 - y) * size.width * 3 + x]!);
    horizontal += Math.abs(value - b[y * size.width * 3 + (size.width - 1 - Math.floor(x / 3)) * 3 + x % 3]!);
    unchanged += Math.abs(value - b[y * size.width * 3 + x]!);
  }
  const mean = difference / a.length;
  const routeDiff = cuda.reduce((sum, value, index) => sum + Math.abs(value - a[index]!), 0) / a.length;
  let routeVertical = 0, routeHorizontal = 0, routeBoth = 0;
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width * 3; x++) {
    const value = cuda[y * size.width * 3 + x]!, rx = (size.width - 1 - Math.floor(x / 3)) * 3 + x % 3;
    routeVertical += Math.abs(value - a[(size.height - 1 - y) * size.width * 3 + x]!);
    routeHorizontal += Math.abs(value - a[y * size.width * 3 + rx]!);
    routeBoth += Math.abs(value - a[(size.height - 1 - y) * size.width * 3 + rx]!);
  }
  t.diagnostic(`comparação Vulkan vertical=${mean.toFixed(2)}, horizontal=${(horizontal / a.length).toFixed(2)}, sem inversão=${(unchanged / a.length).toFixed(2)}; CUDA versus Vulkan=${routeDiff.toFixed(2)}`);
  t.diagnostic(`CUDA/Vulkan invertidos: vertical ${(routeVertical / a.length).toFixed(2)}, horizontal ${(routeHorizontal / a.length).toFixed(2)}, ambos ${(routeBoth / a.length).toFixed(2)}`);
  const means = (pixels: Buffer) => [0, 1, 2].map(channel => pixels.reduce((sum, value, index) => sum + (index % 3 === channel ? value : 0), 0) / (pixels.length / 3)).map(n => n.toFixed(1));
  t.diagnostic(`médias RGB CUDA=${means(cuda)} Vulkan=${means(a)}`);
  assert.ok(routeDiff < 12, `diferença RGB média CUDA/Vulkan: ${routeDiff}`);
  assert.ok(mean < 12, `diferença RGB média ao espelhar: ${mean}`);
  assert.equal(await fileDigest(source), originalHash);
  t.diagnostic(`${size.width}x${size.height}; diferença RGB média ${mean.toFixed(2)}; ${a.length * 2} bytes lidos para comparação; JPEG no host`);
});

test("exportação CEF/Vulkan preserva fontes espelhadas em quatro rotações", { timeout: 180_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU NVIDIA");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-cef-mirror-");
  const base = join(dir, "base.mp4");
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", SOURCE, "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", base], { windowsHide: true });
  for (const angle of [0, 90, 180, 270]) {
    const file = join(dir, `source-${angle}.mp4`), entry = join(dir, `entry-${angle}.html`), output = join(dir, `output-${angle}.mp4`);
    await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-display_rotation", String(angle), "-display_vflip", "-i", base, "-c", "copy", "-y", file], { windowsHide: true });
    const info = await probeVideo(pair.ffprobe, file); assert.equal(info.mirrored, true);
    await writeFile(entry, composition(`<video data-clip-id="v" data-start="0" data-duration="0.2" data-has-audio="false" src="source-${angle}.mp4" style="position:absolute;inset:0;width:256px;height:256px;object-fit:fill"></video>`).replace('data-duration="1"', 'data-duration="0.2"'));
    const messages: string[] = [];
    const result = await renderComposition({ entry, outPath: output, ...pair, gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "draft", loudness: false, onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan"); assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)));
    const normal = CASES.find(item => !item.mirrored && item.rotation === info.rotation); assert.ok(normal);
    const expected = [normal.corners[2], normal.corners[3], normal.corners[0], normal.corners[1]];
    const rgb = await decodeRgb(pair, output, 256 * 256 * 3);
    assert.deepEqual(cornersOf(rgb, 256, 0, 0, 256, 256), expected, `matriz ${angle}°, rotação ${info.rotation}°`);
    t.diagnostic(`matriz ${angle}°: CEF/Vulkan, ${result.frames} quadros, ${rgb.length} bytes RGB lidos para comparação`);
  }
});

test("rotação que não é múltipla de 90 falha no probe com E_MEDIA_ROTATION, mesmo com data-duration", { timeout: 120_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined) return;
  const dir = await tempDir(t, "ff-rot-45-");
  // O FFmpeg gira 45° com cantos pretos e o navegador ignora o ângulo: preview e render divergiriam.
  await makeVideo(pair, dir, "giro", ["-display_rotation", "45"]);

  for (const attrs of ['data-start="0"', 'data-start="0" data-duration="1"']) {
    const entry = join(dir, "giro.html");
    await writeFile(entry, composition(`<video data-clip-id="v" ${attrs} src="giro.mp4" style="position:absolute;left:0;top:0;width:160px;height:96px"></video>`));
    await assert.rejects(
      prepare({ entry, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe }),
      (error: unknown) =>
        error instanceof RenderError &&
        error.code === "E_MEDIA_ROTATION" &&
        error.stage === "probe" &&
        error.message.includes("45") &&
        /reexporte/.test(error.message),
      attrs,
    );
  }
});
