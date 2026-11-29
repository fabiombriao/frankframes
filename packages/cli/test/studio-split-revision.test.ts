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

test("janela persistida limita destinos de volume sem tocar arquivo ou histórico, inclusive após reabrir", async t => {
  const dir = await tempDir(t, "ff-volume-window-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='[{"time":1.5,"volume":0.5}]'></audio></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({entry});
  const post = (path: string, body: unknown) => fetch(studio.url + path, {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
  const history = async () => (await fetch(studio.url + "api/history")).json();
  const checkRejected = async () => {
    const before = await readFile(entry, "utf8"), state = await history();
    for (const body of [{op:"add",time:0.999,prop:"volume",value:0.3}, {op:"add",time:3.001,prop:"volume",value:0.3}, {op:"move",time:1.5,to:0.999,track:"volume"}, {op:"move",time:1.5,to:3.001,track:"volume"}]) {
      const response = await post("api/clips/a/keyframes", body);
      assert.equal(response.status, 400, await response.clone().text());
      assert.equal((await response.json() as {code:string}).code, "E_KEYFRAME_OUT_OF_RANGE");
      assert.equal(await readFile(entry, "utf8"), before);
      assert.deepEqual(await history(), state);
    }
  };
  try {
    await checkRejected();
    for (const time of [1, 3]) assert.equal((await post("api/clips/a/keyframes", {op:"add",time,prop:"volume",value:0.2})).status, 200);
    const saved = await readFile(entry, "utf8");
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), saved);
    await studio.close();
    studio = await startStudio({entry});
    await checkRejected();
    assert.equal((await post("api/clips/a/keyframes", {op:"edit",time:1.5,prop:"volume",value:0.7})).status, 200);
    assert.equal((await post("api/clips/a/keyframes", {op:"remove",time:1,track:"volume"})).status, 200);
  } finally { await studio.close(); }
});
