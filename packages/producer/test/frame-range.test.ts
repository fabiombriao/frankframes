// FrankFrames — proprietário. Ver LICENSE na raiz.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { linkSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { buildAudioGraph } from "../src/audio.ts";
import { renderComposition, RenderError } from "../src/render.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";

const html = `<!doctype html><style>html,body{margin:0} #box{width:64px;height:64px;background:red;animation:move 1s linear both}@keyframes move{to{transform:translateX(40px)}}</style><main data-composition-id="range" data-root="true" data-width="128" data-height="64" data-fps="10" data-duration="1"><div id="box"></div></main>`;
const invalid = (error: unknown) => error instanceof RenderError && error.code === "E_FRAME_RANGE";

test("render recusa mídia original como destino antes da captura", async t => {
  const dir = await tempDir(t, "ff-output-source-");
  const entry = join(dir, "index.html"), media = join(dir, "source.mp4");
  await writeFile(entry, '<main data-composition-id="c" data-root="true" data-width="128" data-height="64" data-fps="10" data-duration="1"><audio data-clip-id="a" data-duration="1" src="source.mp4"></audio></main>');
  await writeFile(media, "mídia original");
  await assert.rejects(renderComposition({ entry, outPath: media, gpu: "software", workers: 1 }), (error: unknown) => error instanceof RenderError && error.code === "E_EXPORT_OUTPUT_INVALID");
  assert.equal(await readFile(media, "utf8"), "mídia original");
});

test("render revalida destino alterado antes da publicação", {timeout:60_000}, async t => {
  const dir = await tempDir(t, "ff-output-late-"), entry = join(dir, "index.html"), media = join(dir, "source.wav"), output = join(dir, "out.mp4");
  const pair = await resolveFfmpeg();
  execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-y", media], {windowsHide:true});
  const original = await readFile(media);
  await writeFile(entry, '<main data-composition-id="c" data-root="true" data-width="128" data-height="64" data-fps="10" data-duration="0.5"><audio data-clip-id="a" data-duration="0.5" src="source.wav"></audio></main>');
  let linked = false;
  await assert.rejects(renderComposition({ entry, outPath: output, ...pair, gpu: "software", workers: 1, preset: "draft", loudness: false,
    onProgress: (stage, percent) => { if (stage === "assemble" && percent === 92 && !linked) { linkSync(media, output); linked = true; } },
  }), (error: unknown) => error instanceof RenderError && error.code === "E_EXPORT_OUTPUT_INVALID" && error.stage === "assemble");
  assert.ok(linked);
  assert.deepEqual(await readFile(media), original);
  assert.deepEqual(await readFile(output), original);
});

test("intervalo valida opções e recusa camadas sem CEF", async () => {
  const base = { entry: "missing.html", outPath: "out.mp4" };
  for (const frameRange of [{ startFrame: -1, endFrame: 2 }, { startFrame: 2, endFrame: 2 }, { startFrame: 0.5, endFrame: 3 }, { startFrame: 0, endFrame: NaN }])
    await assert.rejects(renderComposition({ ...base, frameRange }), invalid);
  await assert.rejects(renderComposition({ ...base, frameRange: { startFrame: 0, endFrame: 2 }, layered: true }), (e: unknown) => e instanceof RenderError && e.code === "E_FRAME_RANGE_UNSUPPORTED");
});

test("intervalo preserva quadros absolutos do master", { timeout: 300_000 }, async (t) => {
  const dir = await tempDir(t, "ff-range-");
  const entry = join(dir, "index.html");
  await writeFile(entry, html);
  const common = { entry, gpu: "software" as const, workers: 1, preset: "draft" as const };
  const master = await renderComposition({ ...common, outPath: join(dir, "master.mp4") });
  const range = await renderComposition({ ...common, outPath: join(dir, "range.mp4"), frameRange: { startFrame: 3, endFrame: 8 } });
  assert.equal(range.frames, 5);
  assert.equal(range.durationSeconds, 0.5);
  assert.equal(range.hashes.size, 5);
  assert.ok(master.hashes.has(3) && master.hashes.has(7));
  assert.equal(range.hashes.get(3), master.hashes.get(3));
  assert.equal(range.hashes.get(7), master.hashes.get(7));
});

test("intervalo rejeita fim além da composição", async (t) => {
  const dir = await tempDir(t, "ff-range-invalid-");
  const entry = join(dir, "index.html");
  await writeFile(entry, html);
  await assert.rejects(renderComposition({ entry, outPath: join(dir, "bad.mp4"), frameRange: { startFrame: 0, endFrame: 11 } }), invalid);
});

test("intervalo exporta fonte com áudio", { timeout: 60_000 }, async (t) => {
  const dir = await tempDir(t, "ff-range-audio-");
  const entry = join(dir, "index.html");
  const common = { entry, gpu: "software" as const, workers: 1, preset: "draft" as const };
  const wav = Buffer.alloc(44 + 16000);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(16000, 40);
  await writeFile(join(dir, "sound.wav"), wav);
  await writeFile(entry, html.replace('</main>', '<audio data-clip-id="a" data-start="0" data-duration="1" src="sound.wav"></audio></main>'));
  const result = await renderComposition({ ...common, outPath: join(dir, "audio.mp4"), frameRange: { startFrame: 3, endFrame: 8 }, loudness: false });
  assert.equal(result.frames, 5);
  assert.equal(result.hasAudio, true);
});


test("mix corta depois da automação no tempo absoluto", () => {
  const graph = buildAudioGraph([{ clipId: "a", file: "a.wav", start: 0, duration: 4, offset: 0, playbackRate: 1, volume: 1, fadeIn: 2 }], 1, 1, { startSeconds: 2 });
  assert.match(graph.filter, /afade=t=in:st=0:d=2/);
  assert.match(graph.filter, /atrim=start=2:duration=1,asetpts=PTS-STARTPTS/);
});

test("preflight VRAM considera o trecho de composição longa", { timeout: 120_000 }, async (t) => {
  const { copyFile, access } = await import("node:fs/promises");
  const video = process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if (!video) { t.skip("defina FRANKFRAMES_ACCEPTANCE_VIDEO para executar o aceite com GPU real"); return; }
  await access(video);
  const { probeVram } = await import("../src/render.ts");
  const dir = await tempDir(t, "ff-vram-long-");
  await copyFile(video, join(dir, "source.mp4"));
  const entry = join(dir, "index.html");
  await writeFile(entry, `<!doctype html><style>html,body{margin:0} video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style><main data-composition-id="long" data-width="256" data-height="256" data-fps="10" data-duration="1640"><video src="source.mp4" data-start="1630" data-duration="8" data-has-audio="false"></video></main>`);
  const result = await probeVram({ entry, frameRange: { startFrame: 1, endFrame: 3 } });
  if (!result.available && !result.reason?.includes("CEF suporta até")) { t.skip(`GPU ou CEF indisponível: ${result.reason}`); return; }
  assert.equal(result.available, true, result.reason ?? "preflight indisponível");
  assert.equal((await probeVram({ entry, frameRange: { startFrame: 0, endFrame: 16384 } })).available, true);
  const { cefFrameLimit, resolveCefExecutable, CEF_FRAME_LIMIT } = await import("../src/cef-render.ts");
  const helper = await resolveCefExecutable();
  assert.ok(helper);
  const supportsLong = await cefFrameLimit(helper) > CEF_FRAME_LIMIT;
  assert.equal((await probeVram({ entry })).available, supportsLong);
  assert.equal((await probeVram({ entry, frameRange: { startFrame: 0, endFrame: 16385 } })).available, supportsLong);
  await assert.rejects(probeVram({ entry, frameRange: { startFrame: 0, endFrame: 16401 } }), invalid);
  await assert.rejects(probeVram({ entry, frameRange: { startFrame: -1, endFrame: 1 } }), invalid);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(probeVram({ entry, signal: controller.signal }), (e: unknown) => e instanceof RenderError && e.code === "E_CANCELED");
  const rendered = await renderComposition({ entry, outPath: join(dir, "range.mp4"), vram: true, strictVram: true, gpu: "hardware", workers: 1, frameRange: { startFrame: 16300, endFrame: 16305 } });
  assert.equal(rendered.videoRoute, "cef-vulkan");
  assert.equal(rendered.frames, 5);
  t.diagnostic(`rota ${rendered.videoRoute}, ${rendered.frames} quadros`);
});
