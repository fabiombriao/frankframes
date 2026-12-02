// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { probeVideoWithAudio } from "@frankframes/engine";
import { mixAudio } from "../src/audio.ts";
import { audioClipsFor, renderPreviewAudio } from "../src/preview-audio.ts";
import { prepare } from "../src/render.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);

test("vídeo dentro de sub-composição entra no manifesto com início absoluto", { timeout: 300_000 }, async (t) => {
  const pair = await resolveFfmpeg();
  try {
    await run(pair.ffmpeg, ["-hide_banner", "-version"], { timeout: 15_000 });
  } catch {
    return t.skip("ffmpeg não encontrado");
  }

  const dir = await tempDir(t, "ff-nested-");
  await mkdir(join(dir, "cards"), { recursive: true });
  await run(pair.ffmpeg, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=1",
    "-c:v", "mpeg4", "-q:v", "5", "-pix_fmt", "yuv420p", "-y", join(dir, "cards", "clip.mp4"),
  ]);

  await writeFile(
    join(dir, "cards", "card.html"),
    `<html><body><div data-composition-id="card" data-duration="1">
      <video data-clip-id="v" data-start="0" data-duration="1" src="clip.mp4" style="position:fixed;left:0;top:0;width:160px;height:90px"></video>
    </div></body></html>`,
  );
  const entry = join(dir, "index.html");
  await writeFile(
    entry,
    `<html><body><div data-composition-id="main" data-root="true" data-width="320" data-height="180"
      data-fps="30" data-duration="2">
      <div data-composition-id="host" data-start="1" data-composition-src="cards/card.html"></div>
    </div></body></html>`,
  );

  const prepared = await prepare({ entry, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe });
  assert.ok(prepared.manifest, "a sub-composição com vídeo precisa gerar manifesto");
  assert.equal(prepared.manifest.clips.length, 1);

  const clip = prepared.manifest.clips[0]!;
  // Descendentes de subcomposição usam o data-ff-instance-id do host, não o id autoral (contract §2229).
  assert.match(clip.clipId, /^ff:[a-f0-9]{64}$/, `id interno esperado, obtido ${clip.clipId}`);
  assert.ok(Math.abs(clip.start - 1) < 1e-6, `início absoluto esperado 1s, obtido ${clip.start}`);
  assert.ok(clip.frameCount >= 28 && clip.frameCount <= 31, `frames extraídos: ${clip.frameCount}`);
});


test("sondagem única por fonte alimenta preview e mix de exportação", { timeout: 120_000 }, async (t) => {
  const pair = await resolveFfmpeg();
  try { await run(pair.ffmpeg, ["-version"]); await run(pair.ffprobe, ["-version"]); }
  catch { return t.skip("ffmpeg/ffprobe não encontrados"); }
  const dir = await tempDir(t, "ff-probe-streams-");
  for (const sound of [false, true]) {
    await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=10:d=1", ...(sound ? ["-f", "lavfi", "-i", "sine=duration=1", "-c:a", "aac"] : []), "-c:v", "mpeg4", "-y", join(dir, sound ? "sound.mp4" : "silent.mp4")]);
  }
  const entry = join(dir, "index.html");
  await writeFile(entry, `<main data-composition-id="c" data-width="160" data-height="90" data-fps="10" data-duration="1"><video data-clip-id="a" src="silent.mp4" data-duration="1"></video><video data-clip-id="b" src="silent.mp4" data-duration="1"></video><video data-clip-id="c" src="sound.mp4" data-duration="1"></video><video data-clip-id="d" src="sound.mp4" data-duration="1" data-has-audio="false"></video></main>`);
  const calls: string[] = [];
  const prepared = await prepare({ entry, ...pair, layered: true, probeVideoWithAudio: async (ffprobe, file, signal) => {
    calls.push(file); return probeVideoWithAudio(ffprobe, file, signal);
  }});
  assert.equal(calls.length, 2);
  assert.equal(new Set(calls).size, 2);
  const clips = audioClipsFor(prepared);
  assert.equal(clips.length, 1);
  assert.match(clips[0]!.file, /sound\.mp4$/);
  const preview = await renderPreviewAudio({ prepared, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") });
  assert.ok(preview && "file" in preview);
  await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 1, outPath: join(dir, "export.wav"), format: "wav" });
});
