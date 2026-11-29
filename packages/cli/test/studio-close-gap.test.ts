import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("fechar lacuna move vídeo e áudio vinculados e recusa operações inseguras", async t => {
  const dir = await tempDir(t, "ff-gap-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="p" data-start="0" data-duration="2"></div><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="5" data-duration="2" data-offset="1" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="5" data-duration="2" data-offset="1"></audio><div data-clip-id="later" data-start="v + 1" data-duration="1"></div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string; clips: { id: string; start: number }[] };
    const initial = await info();
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: "stale" })).status, 409);
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: initial.revision })).status, 200);
    const moved = await info();
    assert.deepEqual(moved.clips.map(c => c.start), [0, 2, 2, 5]);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    const crossing = source.replace('data-start="0" data-duration="2"', 'data-start="0" data-duration="6"');
    await writeFile(entry, crossing);
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: (await info()).revision })).status, 400);
    assert.equal(await readFile(entry, "utf8"), crossing);
    const partial = source.replace('data-start="5" data-duration="2" data-offset="1"></audio>', 'data-start="1" data-duration="1" data-offset="1"></audio>');
    await writeFile(entry, partial);
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: (await info()).revision })).status, 400);
    assert.equal(await readFile(entry, "utf8"), partial);
  } finally { await studio.close(); }
});
