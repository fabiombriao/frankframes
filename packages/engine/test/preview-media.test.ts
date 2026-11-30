// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { extractFrames } from "../src/media.ts";
import { openSessionFor, resolveChrome, startServer } from "../src/index.ts";
import { assetPath } from "../src/home.ts";
import type { MediaManifest } from "../src/media.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);
const ffmpeg = assetPath("ffmpeg", "bin", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("seek no limite do quadro mostra o quadro exato mesmo com fração em milissegundos", { timeout: 30000 }, async t => {
  try { await resolveChrome(); } catch { return t.skip("Chrome não encontrado"); }
  const dir = await tempDir(t, "ff-preview-exact-frame-");
  const media = join(dir, "media");
  await mkdir(join(media, "v"), { recursive: true });
  // O teste verifica a seleção do endereço do quadro. O navegador reconhece a imagem pelos bytes.
  const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  for (const frame of [0, 12, 13]) await writeFile(join(media, "v", String(frame).padStart(6, "0") + ".jpg"), pixel);
  await writeFile(join(dir, "index.html"), '<html><body><video data-clip-id="v" style="width:32px;height:32px"></video></body></html>');
  const fps = { num: 30, den: 1 };
  const manifest: MediaManifest = { fps, clips: [{ clipId: "v", start: 0, offset: 0, duration: 1, playbackRate: 1, dir: "v", frameCount: 30 }] };
  const server = await startServer(dir, { mediaRoot: media, manifest, live: true, preview: { fps, frames: 30, autoplay: false } });
  try {
    const session = await openSessionFor(server, { url: server.url, viewport: { width: 64, height: 64 }, gpu: "software" });
    try {
      const frame = (ms: number) => session.evaluate<string>(`(async () => {
        await window.__ff.seek(${ms});
        return document.querySelector("img[data-ff-media]").src;
      })()`);
      assert.match(await frame(13 * 1000 / 30 - 0.25), /\/000012\.jpg$/);
      assert.match(await frame(13 * 1000 / 30), /\/000013\.jpg$/);
    } finally { await session.close(); }
  } finally { await server.close(); }
});

test("preview toca o vídeo fora de banda em tempo real", { timeout: 300_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    return t.skip("Chrome não encontrado");
  }
  try {
    await run(ffmpeg, ["-hide_banner", "-version"], { timeout: 15_000 });
  } catch {
    return t.skip("ffmpeg ausente");
  }

  const dir = await tempDir(t, "ff-preview-media-");
  const clip = join(dir, "clip.mp4");
  await run(ffmpeg, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=2",
    "-c:v", "mpeg4", "-q:v", "5", "-pix_fmt", "yuv420p", "-y", clip,
  ]);
  const { frameCount } = await extractFrames({ ffmpeg, input: clip, outDir: join(dir, "media", "v"), fps: { num: 30, den: 1 } });
  const manifest: MediaManifest = {
    fps: { num: 30, den: 1 },
    clips: [{ clipId: "v", start: 0, duration: 2, offset: 0, playbackRate: 1, dir: "v", frameCount }],
  };
  await writeFile(
    join(dir, "index.html"),
    `<html><body><div data-composition-id="p" data-duration="2">
      <video data-clip-id="v" data-start="0" data-duration="2" data-ff-start="0" data-ff-end="2000"
             src="clip.mp4" style="position:fixed;left:0;top:0;width:320px;height:180px"></video>
    </div></body></html>`,
  );

  const server = await startServer(dir, {
    mediaRoot: join(dir, "media"),
    manifest,
    live: true,
    preview: { fps: { num: 30, den: 1 }, frames: 60 },
  });
  const session = await openSessionFor(server, { url: server.url, viewport: { width: 320, height: 180 }, gpu: "software" });
  try {
    await sleep(400);
    const first = await session.evaluate<string>(`document.querySelector("img[data-ff-media]").src`);
    await sleep(700);
    const second = await session.evaluate<string>(`document.querySelector("img[data-ff-media]").src`);
    assert.match(first, /\/__ff_media\/v\/\d{6}\.jpg$/, "preview precisa servir frames extraídos");
    assert.notEqual(first, second, "o frame do vídeo precisa avançar sozinho no preview");
    assert.equal(await session.evaluate<string>(`document.querySelector("img[data-ff-media]").style.visibility`), "", "dentro da janela, visível");
  } finally {
    await session.close();
    await server.close();
  }
});
