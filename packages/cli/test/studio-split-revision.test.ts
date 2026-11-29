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


test("duração pela API preserva janela e histórico após reabertura", async t => {
  const dir = await tempDir(t, "ff-end-window-");
  const entry = join(dir, "index.html");
  const points = Array.from({length:40}, (_, i) => ({time:i / 10, volume:0.5 + 0.3 * Math.sin(i / 5)}));
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="6"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-volume-keyframes='${JSON.stringify(points)}'></audio></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({entry});
  const post = (path: string, body: unknown) => fetch(studio.url + path, {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
  try {
    const response = await post("api/clips/a", {attributes:{"data-duration":"2"}});
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await readFile(entry, "utf8");
    assert.match(saved, /data-volume-window-start="0"/);
    assert.match(saved, /data-volume-window-duration="4"/);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), saved);
    await studio.close();
    studio = await startStudio({entry});
    assert.equal((await post("api/clips/a", {attributes:{"data-duration":"5"}})).status, 200);
    assert.match(await readFile(entry, "utf8"), /data-volume-window-duration="4"/);
  } finally { await studio.close(); }
});


test("duração com referência não resolvida não altera arquivo ou histórico", async t => {
  const dir = await tempDir(t, "ff-end-reference-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="6"><audio data-clip-id="a" src="a.wav" data-start="ausente" data-duration="4" data-volume-keyframes='[{"time":0,"volume":0.5}]'></audio></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  try {
    const response = await fetch(studio.url + "api/clips/a", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({attributes:{"data-duration":"2"}})});
    assert.equal(response.status, 400, await response.clone().text());
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo, false);
  } finally { await studio.close(); }
});


test("duração visual e patch combinado preservam arquivo e sincronização", async t => {
  const dir = await tempDir(t, "ff-visual-duration-");
  const entry = join(dir, "index.html");
  const points = '[{"time":0,"opacity":0},{"time":2,"opacity":1},{"time":4,"opacity":0}]';
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="4" data-keyframes='${points}'></div></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  const post = (attributes: Record<string,string>) => fetch(studio.url + "api/clips/a", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({attributes})});
  try {
    for (const attributes of [{"data-duration":"5"}, {"data-start":"2", "data-duration":"3"}] as Record<string,string>[]) {
      const response = await post(attributes);
      assert.equal(response.status, 400, await response.clone().text());
      assert.equal((await response.json() as {code:string}).code, "E_TRIM_UNSUPPORTED");
      assert.equal(await readFile(entry, "utf8"), source);
      assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo, false);
    }
    assert.equal((await post({"data-duration":"3"})).status, 200);
    const saved = await readFile(entry, "utf8");
    assert.match(saved, /data-animation-duration="4"/);
    assert.ok(saved.includes(points));
    const response = await post({"data-duration":"5"});
    assert.equal(response.status, 400);
    assert.equal(await readFile(entry, "utf8"), saved);
  } finally { await studio.close(); }
});
