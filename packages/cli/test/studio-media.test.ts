// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { MediaRotationError } from "@frankframes/engine";
import { resolveFfmpeg } from "@frankframes/producer";
import type { FfmpegPair } from "@frankframes/producer";
import { IMAGE_SECONDS, measureMedia } from "../src/studio-media.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

/** EDT-86: o import do Studio mede o vídeo com a mesma orientação de exibição que o render usa. */
const run = promisify(execFile);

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

/** Vídeo mpeg4 160x96 e uma cópia só com a Display Matrix pedida no contêiner. */
async function makeVideo(pair: FfmpegPair, dir: string, name: string, flags: string[]): Promise<string> {
  const base = join(dir, `${name}-base.mp4`);
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=160x96:r=10:d=1", "-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-y", base]);
  const out = join(dir, `${name}.mp4`);
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", ...flags, "-i", base, "-c", "copy", "-y", out]);
  return out;
}

test("measureMedia: vídeo em retrato devolve a orientação de exibição", { timeout: 60_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined) return;
  const dir = await tempDir(t, "ff-media-");
  const measured = await measureMedia(pair.ffprobe, await makeVideo(pair, dir, "retrato", ["-display_rotation", "270"]), "video");
  assert.deepEqual(measured.orientation, { rotation: -90, mirrored: false, displayWidth: 96, displayHeight: 160 });
  assert.ok(measured.duration > 0.9 && measured.duration < 1.2);

  const plain = await measureMedia(pair.ffprobe, await makeVideo(pair, dir, "plano", []), "video");
  assert.deepEqual(plain.orientation, { rotation: 0, mirrored: false, displayWidth: 160, displayHeight: 96 });
});

test("measureMedia: rotação de 45 graus falha com E_MEDIA_ROTATION e hint", { timeout: 60_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined) return;
  const dir = await tempDir(t, "ff-media-");
  await assert.rejects(
    measureMedia(pair.ffprobe, await makeVideo(pair, dir, "giro", ["-display_rotation", "45"]), "video"),
    (error: unknown) => error instanceof MediaRotationError && error.code === "E_MEDIA_ROTATION" && error.hint.length > 0,
  );
});

test("measureMedia: imagem usa a duração padrão e áudio é medido pelo ffprobe, sem orientação", { timeout: 60_000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (pair === undefined) return;
  const dir = await tempDir(t, "ff-media-");
  const png = join(dir, "imagem.png");
  await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=16x16", "-frames:v", "1", "-y", png]);
  assert.deepEqual(await measureMedia(pair.ffprobe, png, "img"), { duration: IMAGE_SECONDS });
  await writeFile(png, "arquivo inválido");
  await assert.rejects(measureMedia(pair.ffprobe, png, "img"));

  const wav = join(dir, "tom.wav");
  await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-y", wav]);
  const audio = await measureMedia(pair.ffprobe, wav, "audio");
  assert.equal(audio.orientation, undefined);
  assert.ok(audio.duration > 0.9 && audio.duration < 1.1);
});

test("measureMedia usa duração da primeira faixa de áudio, não do contêiner", {timeout:30000}, async t => {
  const pair=await ffmpegOrSkip(t); if(!pair) return;
  const dir=await tempDir(t,"ff-audio-stream-duration-"),file=join(dir,"duas-faixas.m4a");
  await run(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:duration=1","-f","lavfi","-i","sine=frequency=880:duration=3","-map","0:a:0","-map","1:a:0","-c:a","aac","-y",file]);
  const measured=await measureMedia(pair.ffprobe,file,"audio");
  assert.ok(measured.duration>=.99 && measured.duration<=1.01,`duração da primeira faixa: ${measured.duration}`);
});

test("measureMedia usa duração da faixa de vídeo real quando o áudio é mais longo", {timeout:30000}, async t => {
  const source=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!source || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair=await ffmpegOrSkip(t); if(!pair) return;
  const dir=await tempDir(t,"ff-video-stream-duration-"),file=join(dir,"video-curto.mp4");
  await run(pair.ffmpeg,["-v","error","-t","1","-i",source,"-f","lavfi","-i","sine=frequency=440:duration=3","-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-y",file]);
  const measured=await measureMedia(pair.ffprobe,file,"video");
  assert.ok(measured.duration>.8 && measured.duration<1.5,`duração da faixa de vídeo: ${measured.duration}`);
});

test("measureMedia aceita SVG válido e recusa SVG inválido", async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (!pair) return;
  const dir = await tempDir(t, "ff-svg-");
  const svg = join(dir, "imagem.svg");
  await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
  assert.deepEqual(await measureMedia(pair.ffprobe, svg, "img"), { duration: IMAGE_SECONDS });
  await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>');
  await assert.rejects(measureMedia(pair.ffprobe, svg, "img"));
});


test("measureMedia aceita PNG, JPEG, GIF e WebP", { timeout: 60000 }, async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (!pair) return;
  const dir = await tempDir(t, "ff-formats-");
  for (const ext of ["png", "jpg", "jpeg", "gif", "webp"]) {
    const file = join(dir, `image.${ext}`);
    await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=16x16", "-frames:v", "1", "-y", file]);
    assert.deepEqual(await measureMedia(pair.ffprobe, file, "img"), { duration: IMAGE_SECONDS }, ext);
  }
});


test("SVG não carrega recursos externos durante validação", async (t) => {
  const pair = await ffmpegOrSkip(t);
  if (!pair) return;
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end("external"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const dir = await tempDir(t, "ff-svg-external-");
  const file = join(dir, "imagem.svg");
  await writeFile(file, `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="http://127.0.0.1:${address.port}/external" width="10" height="10"/></svg>`);
  await measureMedia(pair.ffprobe, file, "img");
  assert.equal(requests, 0);
});


test("validação concorrente encerra após cancelamento e continua atendendo", { timeout: 30000 }, async (t) => {
  const dir = await tempDir(t, "ff-image-cancel-");
  const file = join(dir, "image.svg");
  await writeFile(file, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  const controller = new AbortController();
  const first = measureMedia("", file, "img", controller.signal);
  const second = measureMedia("", file, "img");
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(first);
  assert.deepEqual(await second, { duration: IMAGE_SECONDS });
  const already = AbortSignal.abort();
  await assert.rejects(measureMedia("", file, "img", already));
});
