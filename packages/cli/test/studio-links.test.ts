import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { loadComposition, sampleTracks } from "@frankframes/contract";
import { clipLinkGroups } from "@frankframes/producer";

test("duplicar grupo conserva transição e movimento com uma única entrada de histórico", async t => {
  const dir = await tempDir(t, "ff-duplicate-group-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="9">
    <div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="2" data-track="1">
      <div data-clip-id="fundo" class="box"></div>
    </div>
    <div data-clip-id="b" data-ff-link-group="g" data-start="a - 0.25" data-duration="2" data-track="1" data-transition="empurrar" data-enter="subir dur=0.4"></div>
    <div data-clip-id="outro" data-start="b + 0.5" data-duration="1" data-track="2"></div>
  </main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const revision = (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
    assert.equal((await post("/api/clips/b/duplicate", { revision: "stale" })).status, 409);
    assert.equal((await post("/api/clips/b/paste", { at: 6 })).status, 400);
    assert.equal(await readFile(entry, "utf8"), source);

    const response = await post("/api/clips/b/duplicate", { revision });
    assert.equal(response.status, 200, await response.clone().text());
    const { id, ids, history } = await response.json() as { id: string; ids: string[]; history: { undo: string } };
    const [a, b] = ids;
    assert.equal(id, b);
    assert.equal(history.undo, "duplicar grupo g");
    const result = await readFile(entry, "utf8");
    assert.match(result, new RegExp(`data-clip-id="${a}-fundo"`));
    const groups = clipLinkGroups(result);
    assert.equal(groups.get("a"), "g");
    assert.equal(groups.get("b"), "g");
    assert.notEqual(groups.get(a!), "g");
    assert.ok(groups.get(a!));
    assert.equal(groups.get(a!), groups.get(b!));
    const original = loadComposition(source);
    const copied = loadComposition(result);
    assert.equal(copied.ok, true, JSON.stringify(copied.diagnostics));
    assert.deepEqual(copied.clips.filter(clip => !ids.includes(clip.id)), original.clips);
    assert.deepEqual(copied.clips.filter(clip => ids.includes(clip.id)).map(clip => [clip.id, clip.start, clip.end, clip.track]), [
      [a, 3.75, 5.75, 1],
      [b, 5.5, 7.5, 1],
    ]);
    assert.deepEqual(copied.clips.find(clip => clip.id === b)?.startExpr, { kind: "reference", refId: a, offset: -0.25 });
    assert.deepEqual(copied.motion[b!], original.motion.b);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("/api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), result);
    await writeFile(entry, source.replace('data-clip-id="a" data-ff-link-group="g"', 'data-clip-id="a"')
      .replace('data-clip-id="outro" data-start=', 'data-clip-id="outro" data-ff-link-group="g" data-start='));
    const external = await readFile(entry, "utf8");
    const externalRevision = (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
    const refusal = await post("/api/clips/b/duplicate", { revision: externalRevision });
    assert.equal(refusal.status, 400);
    assert.match(await refusal.text(), /parceiro fora do grupo/);
    assert.equal(await readFile(entry, "utf8"), external);
  } finally { await studio.close(); }
});

test("corte vinculado de voz e música preserva janela de mixagem e histórico", async t => {
  const dir = await tempDir(t, "ff-links-voice-music-"); const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="m" data-ff-link-group="g" src="m.wav" data-start="0" data-duration="4" data-audio-role="music"></audio><audio data-clip-id="v" data-ff-link-group="g" src="v.wav" data-start="0.5" data-duration="3" data-audio-role="voice"></audio></main>`;
  await writeFile(entry, source); let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const revision = (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
    const cut = await post("/api/clips/m/split", { at: 2, revision }); assert.equal(cut.status, 200, await cut.clone().text());
    const edited = await readFile(entry, "utf8"), composition = loadComposition(edited);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const music = composition.clips.filter(c => c.audioRole === "music"), voice = composition.clips.filter(c => c.audioRole === "voice");
    assert.deepEqual(music.map(c => [c.fadeElapsed, c.fadeDuration]), [[0, 4], [2, 4]]);
    assert.deepEqual(voice.map(c => [c.fadeElapsed, c.fadeDuration]), [[0, 3], [1.5, 3]]);
    assert.equal((await post("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
    await studio.close(); studio = await startStudio({ entry }); assert.equal(await readFile(entry, "utf8"), edited);
  } finally { await studio.close(); }
});

test("corte vinculado após transição mantém movimento e histórico", async t => {
  const dir = await tempDir(t, "ff-links-transition-");
  const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="p" src="p.mp4" data-start="0" data-duration="3"></video><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="p - 1" data-duration="5" data-offset="1" data-transition="empurrar"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="2" data-duration="5" data-offset="1"></audio></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string };
    const cut = await post("api/clips/v/split", { at: 4, revision: (await info()).revision });
    assert.equal(cut.status, 200, await cut.clone().text());
    const edited = await readFile(entry, "utf8");
    const before = loadComposition(source), after = loadComposition(edited);
    for (const t of [2.1, 2.5, 2.9]) assert.deepEqual(sampleTracks(after.motion.v![0]!, t - 2), sampleTracks(before.motion.v![0]!, t - 2));
    assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
    await studio.close(); studio = await startStudio({ entry });
    assert.equal(await readFile(entry, "utf8"), edited);
  } finally { await studio.close(); }
});

test("corte vinculado preserva referência entre membros e histórico", async t => {
  const dir = await tempDir(t, "ff-links-internal-reference-");
  const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="0" data-duration="4"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="v - 3" data-duration="4"></audio><div data-clip-id="n" data-start="a + 1" data-duration="1"></div></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string; clips: { id: string; start: number }[] };
    const before = await info();
    const cut = await post("api/clips/v/split", { at: 2.5, revision: before.revision });
    assert.equal(cut.status, 200, await cut.clone().text());
    const result = await info();
    assert.equal(result.clips.find(c => c.id === "a")!.start, 1);
    assert.equal(result.clips.find(c => c.id === "n")!.start, 6);
    const edited = await readFile(entry, "utf8");
    assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
    await studio.close(); studio = await startStudio({ entry });
    assert.equal((await info()).clips.find(c => c.id === "n")!.start, 6);
  } finally { await studio.close(); }
});

test("corte vinculado mantém referências externas no histórico e ao reabrir", async t => {
  const dir = await tempDir(t, "ff-links-external-reference-");
  const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4"></audio><div data-clip-id="n" data-start="v + 1" data-duration="1"></div></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string; clips: { id: string; start: number }[] };
    const before = await info();
    const cut = await post("api/clips/v/split", { at: 3, revision: before.revision });
    assert.equal(cut.status, 200, await cut.clone().text());
    assert.equal((await info()).clips.find(c => c.id === "n")!.start, before.clips.find(c => c.id === "n")!.start);
    const edited = await readFile(entry, "utf8");
    assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
    await studio.close(); studio = await startStudio({ entry });
    assert.equal((await info()).clips.find(c => c.id === "n")!.start, 6);
  } finally { await studio.close(); }
});

test("corte vinculado rejeitado no segundo membro não altera projeto nem histórico", async t => {
  const dir = await tempDir(t, "ff-links-atomic-failure-");
  const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="0" data-duration="4"></audio><audio data-clip-id="b" data-ff-link-group="g" src="b.wav" data-start="0" data-duration="0.75"></audio></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const initial = await (await fetch(studio.url + "api/composition")).json() as { revision: string };
    const cut = await post("api/clips/a/split", { at: 1, revision: initial.revision });
    assert.equal(cut.status, 400, await cut.clone().text());
    assert.match(await cut.text(), /E_SPLIT_OUT_OF_RANGE/);
    assert.equal(await readFile(entry, "utf8"), source);
    const after = await (await fetch(studio.url + "api/composition")).json() as { revision: string };
    assert.equal(after.revision, initial.revision);
    await post("api/undo", {});
    assert.equal(await readFile(entry, "utf8"), source);
  } finally { await studio.close(); }
});

test("cortes vinculados sucessivos com fades preservam histórico", async t => {
  const dir = await tempDir(t, "ff-links-fades-");
  const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="2"><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="0" data-duration="2" data-fade-in="0.8" data-fade-out="0.8"></audio><audio data-clip-id="b" data-ff-link-group="g" src="b.wav" data-start="0" data-duration="2" data-fade-in="0.6" data-fade-out="0.6"></audio></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string; clips: { id: string; start: number; linkGroup: string | null }[] };
    const first = await post("api/clips/a/split", { at: 0.4, revision: (await info()).revision });
    assert.equal(first.status, 200, await first.clone().text());
    const firstSource = await readFile(entry, "utf8");
    const state = await info();
    const right = state.clips.find(c => c.start === 0.4 && c.linkGroup !== "g")!;
    assert.ok(right);
    const second = await post(`api/clips/${right.id}/split`, { at: 1.6, revision: state.revision });
    assert.equal(second.status, 200, await second.clone().text());
    const secondSource = await readFile(entry, "utf8");
    assert.equal((await info()).clips.length, 6);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), firstSource);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), secondSource);
  } finally { await studio.close(); }
});

test("corte vinculado com keyframes mantém animação no histórico e após reabrir", async t => {
  const dir = await tempDir(t, "ff-links-keyframes-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><video data-clip-id="v" data-ff-link-group="g" data-start="0" data-duration="4" src="v.mp4" data-keyframes='[{"time":0,"x":0},{"time":4,"x":100}]'></video><audio data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="4" src="a.wav" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string };
    const cut = await post("api/clips/v/split", { at: 2, revision: (await info()).revision });
    assert.equal(cut.status, 200, await cut.clone().text());
    const edited = await readFile(entry, "utf8");
    const before = loadComposition(source), after = loadComposition(edited);
    const right = after.clips.find(c => c.tag === "video" && c.start === 2)!;
    assert.ok(right);
    assert.deepEqual(sampleTracks(after.motion[right.id]![0]!, 1 + (right.animationElapsed ?? 0)), sampleTracks(before.motion.v![0]!, 3));
    const audioRight = after.clips.find(c => c.tag === "audio" && c.start === 2)!;
    assert.equal(audioRight.volumeElapsed, 2);
    assert.deepEqual(audioRight.keyframes, before.clips.find(c => c.id === "a")!.keyframes);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), edited);
    await studio.close(); studio = await startStudio({ entry });
    assert.equal(await readFile(entry, "utf8"), edited);
  } finally { await studio.close(); }
});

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
    for (const [path, body] of [["api/clips/a/trim", { start: 1.2, revision: current.revision }], ["api/clips/a", { attributes: { "data-start": "2" } }], ["api/clips/move-batch", { ids: ["a"], delta: 1, revision: current.revision }]] as const) {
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


test("EDT-120 impede mutações assimétricas e colagem de um só membro", async t => {
  const dir = await tempDir(t, "ff-links-guard-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="a" data-ff-link-group="g" src="video.mp4" data-start="1" data-duration="2" data-has-audio="true"></video><div data-clip-id="b" data-ff-link-group="g" data-start="4" data-duration="2"></div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const info = await (await fetch(studio.url + "api/composition")).json() as { revision: string };
    const duplicate = await fetch(studio.url + "api/clips/a/duplicate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: info.revision }),
    });
    assert.equal(duplicate.status, 400);
    assert.match(await duplicate.text(), /ultrapassaria a duração fixa/);
    assert.equal(await readFile(entry, "utf8"), source);
    for (const [path, body] of [
      ["api/clips/a", { attributes: { "data-playback-rate": "2" } }],
      ["api/clips/a/delete", {}], ["api/clips/delete-batch", { ids: ["a"], revision: info.revision }],
      ["api/clips/a/paste", { at: 7 }],
      ["api/clips/a/extract-audio", { revision: info.revision }],
    ] as const) {
      const response = await fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(response.status, 400, path);
      assert.equal((await response.json() as { code: string }).code, "E_LINKED_TIMING_UNSUPPORTED", path);
      assert.equal(await readFile(entry, "utf8"), source, path);
    }
  } finally { await studio.close(); }
});


test("EDT-120 recusa alteração indireta de tempo por referência", async t => {
  const dir = await tempDir(t, "ff-links-reference-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="anchor" data-start="1" data-duration="2"></div><div data-clip-id="a" data-ff-link-group="g" data-start="anchor" data-duration="2"></div><div data-clip-id="b" data-ff-link-group="g" data-start="8" data-duration="2"></div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(studio.url + "api/clips/anchor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-duration": "3" } }) });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, "E_LINKED_TIMING_UNSUPPORTED");
    assert.equal(await readFile(entry, "utf8"), source);
  } finally { await studio.close(); }
});

test("EDT-120 corte e movimento vinculados são atômicos e preservam vizinhos", async t => {
  const dir = await tempDir(t, "ff-linked-edit-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4" data-offset="2" data-playback-rate="2" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4" data-offset="1" data-playback-rate="2"></audio><div data-clip-id="neighbor" data-start="8" data-duration="1"></div></main>';
  await writeFile(entry, source);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as {revision: string; clips: {id: string; linkGroup: string | null; start: number; offset: number}[]};
    const initial = await info();
    assert.equal((await post("api/clips/v/split", {at: 3, revision: "stale"})).status, 409);
    const cut = await post("api/clips/v/split", {at: 3, revision: initial.revision});
    assert.equal(cut.status, 200, await cut.clone().text());
    const split = await info();
    assert.equal(split.clips.length, 5);
    assert.equal(split.clips.find(c => c.id === "neighbor")!.start, 8);
    const right = split.clips.filter(c => c.linkGroup && c.linkGroup !== "g");
    assert.equal(right.length, 2);
    assert.deepEqual(right.map(c => c.offset).sort(), [5, 6]);
    const cutSource = await readFile(entry, "utf8");
    assert.equal((await post("api/clips/move-batch", {ids: ["v"], delta: 1, revision: split.revision})).status, 400);
    const move = await post("api/clips/move-batch", {ids: ["v", "a"], delta: 1, revision: split.revision});
    assert.equal(move.status, 200, await move.clone().text());
    const moved = await info();
    assert.equal(moved.clips.find(c => c.id === "neighbor")!.start, 8);
    assert.deepEqual(right.map(c => moved.clips.find(x => x.id === c.id)!.start), [3, 3]);
    const movedSource = await readFile(entry, "utf8");
    assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), cutSource);
    assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), cutSource);
    assert.equal((await post("api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), movedSource);
    await studio.close(); studio = await startStudio({ entry });
    assert.equal(await readFile(entry, "utf8"), movedSource);
  } finally { await studio.close(); }
});


test("EDT-120 exclusão de vínculo completo mantém vizinhos, revisão e histórico", async t => {
  const dir = await tempDir(t, "ff-linked-delete-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4"></audio><div data-clip-id="neighbor" data-start="v + 1" data-duration="1"></div></main>';
  await writeFile(entry, source);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as {revision: string; clips: {id: string; start: number}[]};
    const initial = await info();
    assert.equal((await post("api/clips/delete-batch", {ids: ["v"], revision: initial.revision})).status, 400);
    assert.equal((await post("api/clips/delete-batch", {ids: ["v", "a"], revision: "stale"})).status, 409);
    assert.equal(await readFile(entry, "utf8"), source);
    const response = await post("api/clips/delete-batch", {ids: ["v", "a"], revision: initial.revision});
    assert.equal(response.status, 200, await response.clone().text());
    const result = await info();
    assert.deepEqual(result.clips.map(c => [c.id, c.start]), [["neighbor", 6]]);
    const deleted = await readFile(entry, "utf8");
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), deleted);
    await studio.close(); studio = await startStudio({ entry });
    assert.deepEqual((await info()).clips.map(c => [c.id, c.start]), [["neighbor", 6]]);
  } finally { await studio.close(); }
});


test("EDT-120 aparo vinculado preserva sincronismo, revisão e histórico", async t => {
  const dir = await tempDir(t, "ff-linked-trim-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4" data-offset="2" data-playback-rate="2" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4" data-offset="1" data-playback-rate="2" data-fade-in="0.5" data-fade-out="1"></audio><div data-clip-id="n" data-start="8" data-duration="1"></div></main>';
  await writeFile(entry, source);
  let studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as {revision: string; clips: {id: string; start: number; end: number; offset: number}[]};
    const initial = await info();
    assert.equal((await post("api/clips/v/trim", {start: 2, revision: "stale"})).status, 409);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/clips/v/trim", {start: 0, revision: initial.revision})).status, 400);
    assert.equal(await readFile(entry, "utf8"), source);
    // Fase visual ancorada: o aparo fracionário preserva os relógios de fade e volume (edit.test.ts).
    assert.equal((await post("api/clips/v/trim", {start: 1.25, revision: initial.revision})).status, 200);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    const current = await info();
    const response = await post("api/clips/v/trim", {start: 2, revision: current.revision});
    assert.equal(response.status, 200, await response.clone().text());
    const result = await info();
    assert.deepEqual(result.clips.map(c => [c.id, c.start, c.end, c.offset]), [["v", 2, 5, 4], ["a", 2, 5, 3], ["n", 8, 9, 0]]);
    const trimmed = await readFile(entry, "utf8");
    // Janela ancorada conserva o relógio do fade; com elapsed 1 o fade-in de 0,5 s já passou.
    assert.match(trimmed, /data-fade-in="0.5"/);
    assert.match(trimmed, /data-fade-duration="4"/);
    assert.match(trimmed, /data-fade-elapsed="1"/);
    assert.match(trimmed, /data-fade-out="1"/);
    assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), trimmed);
    await studio.close(); studio = await startStudio({ entry });
    assert.deepEqual((await info()).clips.map(c => [c.id, c.start, c.end, c.offset]), [["v", 2, 5, 4], ["a", 2, 5, 3], ["n", 8, 9, 0]]);
  } finally { await studio.close(); }
});

test("EDT-120 preserva tempos precisos e referência após aparo", async t => {
  const dir = await tempDir(t, "ff-linked-precision-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4.00000004" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4.00000004"></audio><div data-clip-id="child" data-start="v + 1" data-duration="1"></div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const getInfo = async () => await (await fetch(studio.url + "api/composition")).json() as {revision: string; clips: {id: string; start: number; end: number; offset: number; playbackRate: number}[]};
    const before = await getInfo();
    const response = await fetch(studio.url + "api/clips/v/trim", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({start: 2, revision: before.revision})});
    assert.equal(response.status, 200, await response.clone().text());
    const after = await getInfo();
    for (const id of ["v", "a"]) {
      const old = before.clips.find(c => c.id === id)!;
      const clip = after.clips.find(c => c.id === id)!;
      assert.equal(clip.start, 2);
      assert.equal(clip.end, old.end);
      assert.equal(clip.offset, old.offset + (clip.start - old.start) * old.playbackRate);
    }
    assert.equal(after.clips.find(c => c.id === "child")!.start, before.clips.find(c => c.id === "child")!.start);
    assert.equal(after.clips.find(c => c.id === "child")!.end, before.clips.find(c => c.id === "child")!.end);
    assert.match(await readFile(entry, "utf8"), /data-start="v \+ 1"/);
  } finally { await studio.close(); }
});

test("EDT-120 aparo preserva referências e outro grupo com velocidades distintas", async t => {
  const dir = await tempDir(t, "ff-linked-cross-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4" data-offset="2" data-playback-rate="2" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="v - 4" data-duration="4" data-offset="3" data-playback-rate="0.5"></audio><audio data-clip-id="x" data-ff-link-group="h" src="x.wav" data-start="v + 1" data-duration="2"></audio><audio data-clip-id="y" data-ff-link-group="h" src="y.wav" data-start="x" data-duration="2"></audio></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as {revision: string; clips: {id: string; start: number; end: number; offset: number}[]};
    const post = (path: string, body: unknown) => fetch(studio.url + path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const initial = await info();
    const response = await post("api/clips/v/trim", {start: 2, revision: initial.revision});
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual((await info()).clips.map(c => [c.id, c.start, c.end, c.offset]), [["v", 2, 5, 4], ["a", 2, 5, 3.5], ["x", 6, 8, 0], ["y", 8, 10, 0]]);
    const updated = await readFile(entry, "utf8");
    assert.equal((await post("api/clips/v/trim", {start: 3, revision: initial.revision})).status, 409);
    assert.equal(await readFile(entry, "utf8"), updated);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), updated);
  } finally { await studio.close(); }
});


test("EDT-120 aceita arredondamento decimal e recusa perda efetiva de sincronismo", async t => {
  const dir = await tempDir(t, "ff-linked-rounding-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="1" data-duration="4" data-playback-rate="100" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="1" data-duration="4" data-playback-rate="100"></audio></main>';
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  try {
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as {revision: string; clips: {id: string; start: number; end: number; offset: number; playbackRate: number}[]};
    const post = (start: number, revision: string) => fetch(studio.url + "api/clips/v/trim", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({start, revision})});
    const initial = await info();
    const rejected = await post(1.2345678901234, initial.revision);
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json() as {code: string}).code, "E_LINKED_TIMING_UNSUPPORTED");
    assert.equal(await readFile(entry, "utf8"), source);
    const safeSource = source.replaceAll('data-playback-rate="100"', 'data-playback-rate="1"');
    await writeFile(entry, safeSource);
    const before = await info();
    const accepted = await post(1.2345678901234, before.revision);
    assert.equal(accepted.status, 200, await accepted.clone().text());
    for (const clip of (await info()).clips) {
      assert.ok(Math.abs(clip.start - 1.2345678901234) <= 0.5e-12);
      assert.ok(Math.abs(clip.end - 5) <= 1e-12);
      assert.ok(Math.abs(clip.offset - (clip.start - 1) * clip.playbackRate) <= 0.5e-12);
    }
  } finally { await studio.close(); }
});
