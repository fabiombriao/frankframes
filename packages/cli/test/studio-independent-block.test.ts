import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { loadComposition } from "@frankframes/contract";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("API duplica bloco em arquivo independente e desfaz/refaz", async t => {
  const dir = await tempDir(t, "ff-independent-api-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html");
  const original = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-id="sub" data-composition-src="block.html" data-start="0" data-duration="3"></div></main>';
  const block = '<main data-composition-id="sub" data-duration="3"><div data-clip-id="card" data-start="0" data-duration="3">Olá</div></main>';
  await writeFile(entry, original); await writeFile(blockPath, block);
  const studio = await startStudio({ entry });
  const post = (path: string, body: object = {}) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const response = await post("/api/clips/host/duplicate");
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json() as { id: string };
    const copied = loadComposition(await readFile(entry, "utf8")).clips.find(c => c.id === body.id); assert.ok(copied?.src);
    assert.notEqual(copied.src, "block.html");
    const copy = join(dir, copied.src);
    assert.equal(await readFile(copy, "utf8"), block);
    const payload = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; sourceId: string; revision: string }> };
    const layer = payload.layers.find(item => item.clipId === "card" && item.sourceId === createHash("sha256").update(copy).digest("hex"));
    assert.ok(layer);
    const edit = await post("/api/layers", { id: layer.id, revision: layer.revision, text: [{ index: 0, original: "Olá", text: "Editado" }] });
    assert.equal(edit.status, 200, await edit.clone().text());
    assert.match(await readFile(copy, "utf8"), /Editado/);
    assert.equal(await readFile(blockPath, "utf8"), block);
    assert.equal((await post("/api/undo")).status, 200);
    assert.equal(await readFile(copy, "utf8"), block);
    assert.equal((await post("/api/undo")).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
    await assert.rejects(access(copy));
    assert.equal((await post("/api/redo")).status, 200);
    assert.equal(await readFile(copy, "utf8"), block);
    assert.equal((await post("/api/redo")).status, 200);
    assert.match(await readFile(copy, "utf8"), /Editado/);
    assert.equal(await readFile(blockPath, "utf8"), block);
  } finally { await studio.close(); }
});

test("API recusa bloco com CSS compartilhado sem alterar arquivos", async t => {
  const dir = await tempDir(t, "ff-independent-css-");
  const entry = join(dir, "index.html"), blockPath = join(dir, "block.html");
  const original = '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="host" data-composition-id="sub" data-composition-src="block.html" data-start="0" data-duration="3"></div></main>';
  const block = '<style>.card { color:red }</style><main data-composition-id="sub" data-duration="3"><div class="card" data-start="0" data-duration="3">Olá</div></main>';
  await writeFile(entry, original); await writeFile(blockPath, block);
  const studio = await startStudio({ entry });
  try {
    const response = await fetch(new URL("/api/clips/host/duplicate", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, "E_COPY_UNSUPPORTED");
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal(await readFile(blockPath, "utf8"), block);
  } finally { await studio.close(); }
});
