import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-120 vínculos persistem, recusam edição temporal e respeitam revisão e histórico", async t => {
  const dir = await tempDir(t, "ff-links-");
  const entry = join(dir, "index.html");
  const original = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="2"></div><div data-clip-id="b" data-start="4" data-duration="2"></div></main>';
  await writeFile(entry, original);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string; clips: { id: string; linkGroup: string | null }[] };
    const initial = await info();
    assert.equal((await post("api/clips/link", { ids: ["a", "b"], groupId: "g", revision: "stale" })).status, 409);
    assert.equal((await post("api/clips/link", { ids: ["a", "b"], groupId: "g", revision: initial.revision })).status, 200);
    const linked = await readFile(entry, "utf8");
    assert.equal((await post("api/clips/link", { ids: ["a", "b"], groupId: "outro", revision: (await info()).revision })).status, 400);
    assert.equal(await readFile(entry, "utf8"), linked);
    const current = await info();
    assert.deepEqual(current.clips.map(c => c.linkGroup), ["g", "g"]);
    for (const [path, body] of [["api/clips/a/split", { at: 2 }], ["api/clips/a/trim", { start: 1.2 }], ["api/clips/a", { attributes: { "data-start": "2" } }], ["api/clips/move-batch", { ids: ["a", "b"], delta: 1, revision: current.revision }]] as const) {
      const response = await post(path, body);
      assert.equal(response.status, 400);
      assert.equal((await response.json() as {code: string}).code, "E_LINKED_TIMING_UNSUPPORTED");
      assert.equal(await readFile(entry, "utf8"), linked);
    }
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal((await post("api/redo", {})).status, 200);
    await studio.close();
    studio = await startStudio({ entry });
    const reopened = await info();
    assert.deepEqual(reopened.clips.map(c => c.linkGroup), ["g", "g"]);
    assert.equal((await post("api/clips/unlink", { ids: ["a", "b"], revision: reopened.revision })).status, 200);
    assert.deepEqual((await info()).clips.map(c => c.linkGroup), [null, null]);
  } finally { await studio.close(); }
});
