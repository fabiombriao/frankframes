import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("split individual recusa revisão antiga e preserva histórico", async t => {
  const dir = await tempDir(t, "ff-split-revision-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="4">original</div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const revision = async () => (await (await fetch(studio.url + "api/composition")).json() as {revision: string}).revision;
    const old = await revision();
    const external = source.replace("original", "externo");
    await writeFile(entry, external);
    const stale = await post("api/clips/a/split", {at: 3, revision: old});
    assert.equal(stale.status, 409);
    assert.equal((await stale.json() as {code: string}).code, "E_SOURCE_STALE");
    assert.equal(await readFile(entry, "utf8"), external);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo: boolean}).canUndo, false);
    const cut = await post("api/clips/a/split", {at: 3, revision: await revision()});
    assert.equal(cut.status, 200, await cut.clone().text());
    const result = await readFile(entry, "utf8");
    assert.notEqual(result, external);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), external);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), result);
  } finally { await studio.close(); }
});

test("split com keyframes recusa cortes sem alterar fonte ou histórico, inclusive após reabertura", async t => {
  const dir = await tempDir(t, "ff-split-keyframes-");
  const entry = join(dir, "index.html");
  for (const points of [
    '[{"time":0,"volume":0},{"time":2,"volume":1},{"time":4,"volume":0}]',
    '[{"time":0,"x":0,"curve":"mola"},{"time":2,"x":100},{"time":4,"x":0}]',
  ]) {
    const source = `<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="a" src="a.mp4" data-start="1" data-duration="4" data-keyframes='${points}'></video></main>`;
    await writeFile(entry, source);
    for (let reopen = 0; reopen < 2; reopen++) {
      const studio = await startStudio({ entry });
      try {
        const composition = await (await fetch(studio.url + "api/composition")).json() as { revision: string };
        for (const at of [2, 3]) { // entre pontos e exatamente em um ponto
          const response = await fetch(studio.url + "api/clips/a/split", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ at, revision: composition.revision }) });
          assert.equal(response.status, 400);
          const error = await response.json() as { code: string; message: string };
          assert.equal(error.code, "E_SPLIT_UNSUPPORTED");
          assert.match(error.message, /keyframes/i);
          assert.doesNotMatch(error.message, /remova/i);
          assert.equal(await readFile(entry, "utf8"), source);
          const history = await (await fetch(studio.url + "api/history")).json() as { canUndo: boolean; canRedo: boolean };
          assert.equal(history.canUndo, false);
          assert.equal(history.canRedo, false);
        }
      } finally { await studio.close(); }
    }
  }
});
