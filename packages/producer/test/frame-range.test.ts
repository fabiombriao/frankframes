// FrankFrames — proprietário. Ver LICENSE na raiz.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { buildAudioGraph } from "../src/audio.ts";
import { renderComposition, RenderError } from "../src/render.ts";

const html = `<!doctype html><style>html,body{margin:0} #box{width:64px;height:64px;background:red;animation:move 1s linear both}@keyframes move{to{transform:translateX(40px)}}</style><main data-composition-id="range" data-root="true" data-width="128" data-height="64" data-fps="10" data-duration="1"><div id="box"></div></main>`;
const invalid = (error: unknown) => error instanceof RenderError && error.code === "E_FRAME_RANGE";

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
