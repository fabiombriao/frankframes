// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { resolveFfmpeg } from "@frankframes/producer";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-122: roll conserva a emenda e slip e slide alteram os quadros esperados em VRAM", { timeout: 180000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE=1");
  const dir = await tempDir(t, "ff-adjust-vram-");
  const entry = join(dir, "index.html");
  await copyFile(media, join(dir, "source.mp4"));
  const clips = Array.from({ length: 3 }, (_, index) => {
    const timing = `data-ff-link-group="take-${index}" data-start="${index * 0.5}" data-duration="0.5" data-offset="${5 + index * 0.5}" src="source.mp4"`;
    return `<video data-clip-id="v${index}" ${timing} data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video>
    <audio data-clip-id="a${index}" ${timing}></audio>`;
  }).join("\n");
  const source = `<!doctype html><body style="margin:0"><main data-composition-id="corte" data-width="640" data-height="360" data-fps="30" data-duration="1.5" data-audio-normalization="false">${clips}</main></body>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false, audioCacheDir: join(dir, "audio") });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const exportMaster = async (name: string, frameRange?: { startFrame: number; endFrame: number }) => {
    const output = join(dir, name + ".mp4");
    const response = await post("/api/export", { output, preset: "draft", vram: true, strictVram: true, frameRange });
    assert.equal(response.status, 202, await response.text());
    const deadline = Date.now() + 55000;
    for (;;) {
      const { job } = await (await fetch(new URL("/api/export", studio.url))).json() as { job: ExportJob };
      if (job.status === "done") {
        assert.deepEqual([job.result?.videoRoute, job.result?.frames, job.result?.hasAudio], [
          "cef-vulkan", frameRange ? frameRange.endFrame - frameRange.startFrame : 45, true,
        ]);
        return output;
      }
      assert.ok(Date.now() < deadline && (job.status === "queued" || job.status === "running"), JSON.stringify(job));
      await delay(150);
    }
  };
  try {
    const comparison = await exportMaster("anterior");
    const tail = { startFrame: 36, endFrame: 45 };
    const referenceTail = await exportMaster("final-anterior", tail);
    const pair = await resolveFfmpeg();
    for (const mode of ["roll", "slip", "slide"] as const) {
      const { revision } = await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string };
      const response = await post("/api/clips/adjust-timeline", { clipId: "v1", mode, frames: 6, revision });
      assert.equal(response.status, 200, await response.text());
      const candidate = await exportMaster(mode);
      const audit = await compareA001Quality({ candidate, comparison, sceneStarts: [0, 15, 21, 30, 36] }, pair);
      t.diagnostic(JSON.stringify({ mode, minimumFrameDb: audit.minimumFrameDb, scenes: audit.scenes,
        audio: audit.audio, readback: audit.videoReadbackBytes }));
      assert.equal(audit.frames, 45);
      assert.equal(audit.audio?.samePackets, mode === "roll");
      assert.deepEqual(audit.audio?.candidate, audit.audio?.reference);
      if (mode === "roll") assert.equal(audit.minimumFrameDb, "inf");
      else {
        assert.ok(Number(audit.scenes[2]?.minimumFrameDb) < 45, "as imagens dentro do clipe deslocado deveriam mudar");
        const candidateTail = await exportMaster("final-" + mode, tail);
        const outside = await compareA001Quality({ candidate: candidateTail, comparison: referenceTail, sceneStarts: [0] }, pair);
        assert.equal(outside.minimumFrameDb, "inf");
      }
      assert.equal((await post("/api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), source);
    }
  } finally { await studio.close(); }
});
