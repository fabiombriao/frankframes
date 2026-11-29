import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveFfmpeg } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("cenas do trecho respeitam offset e velocidade e marcadores sobrevivem à reabertura", async (t) => {
  let ffmpeg: string;
  try { ({ ffmpeg } = await resolveFfmpeg()); } catch (e) { return t.skip(`FFmpeg indisponível: ${(e as Error).message}`); }
  await withTempDir("ff-scenes-", async (dir) => {
    const video = join(dir, "source.mkv");
    const generated = spawnSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=10:d=2", "-f", "lavfi", "-i", "color=white:s=160x90:r=10:d=2", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "ffv1", video]);
    assert.equal(generated.status, 0, generated.stderr.toString());
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="6"><video data-clip-id="v" data-start="1" data-duration="1.5" data-offset="1" data-playback-rate="2" src="source.mkv"></video></main>');
    let studio = await startStudio({ entry });
    try {
      const url = (path: string) => new URL(path, studio.url);
      const response = await fetch(url('/api/scenes/v'));
      const result = await response.json() as { times: number[]; route: string; message?: string };
      assert.equal(response.status, 200, result.message ?? "falha na API");
      assert.equal(result.times.length, 1);
      assert.ok(Math.abs(result.times[0]! - 1.5) < 0.06, JSON.stringify(result));
      assert.match(result.route, /CPU/);
      const info = await (await fetch(url('/api/composition'))).json() as { revision: string };
      const saved = await fetch(url('/api/composition'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markers: result.times, revision: info.revision }) });
      assert.equal(saved.status, 200);
      await fetch(url('/api/undo'), { method: 'POST' });
      const undone = await (await fetch(url('/api/composition'))).json() as { markers: number[] };
      assert.deepEqual(undone.markers, []);
      await fetch(url('/api/redo'), { method: 'POST' });
      await studio.close();
      studio = await startStudio({ entry });
      const reopened = await (await fetch(url('/api/composition'))).json() as { markers: number[] };
      assert.equal(reopened.markers.length, 1);
    } finally { await studio.close(); }
  });
});

