import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { duplicateStudioLayer } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const html = '<!doctype html><style>.box { color: red }</style><main data-composition-id="x" data-width="100" data-height="100" data-fps="30" data-duration="5"><div class="box" style="position:absolute;left:4px;top:5px">Olá</div></main>';

test("duplicar camada conserva trecho e rejeita estruturas inseguras", () => {
  const copy = '<div class="box" style="position:absolute;left:4px;top:5px">Olá</div>';
  assert.equal(duplicateStudioLayer(html, 0), html.replace(copy, copy + copy));
  for (const input of [html.replace('.box {', '.box:nth-child(1) {'), html.replace('class="box"', 'id="x" class="box"'), html.replace('</main>', '<script></script></main>'), html.replace('position:absolute', 'position:relative')]) {
    assert.throws(() => duplicateStudioLayer(input, 0), { code: "E_LAYER_COPY_UNSUPPORTED" });
  }
});

test("duplicação usa revisão, histórico e persiste na reabertura", async () => {
  await withTempDir("ff-duplicate-layer-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, html);
    let studio = await startStudio({ entry });
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const layers = await (await fetch(studio.url + "api/layers")).json() as { layers: Array<{ id: string; revision: string }> };
      const layer = layers.layers[0]!;
      assert.equal((await post("api/layers/duplicate", { id: layer.id, revision: "stale" })).status, 409);
      assert.equal((await post("api/layers/duplicate", layer)).status, 200);
      const copied = await readFile(entry, "utf8");
      assert.equal(copied, duplicateStudioLayer(html, 0));
      assert.equal((await post("api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), html);
      assert.equal((await post("api/redo", {})).status, 200);
      await studio.close();
      studio = await startStudio({ entry });
      assert.equal(await readFile(entry, "utf8"), copied);
    } finally { await studio.close(); }
  });
});

test("duplicação rejeita CSS e HTML que podem alterar irmãos ou executar código", () => {
  for (const input of [
    html.replace('left:4px;top:5px', ''),
    html.replace('left:4px', 'left:1..2px'),
    html.replace('position:absolute', 'position:absolute;animation:spin 1s'),
    html.replace('color: red', 'background: url(javascript:alert(1))'),
    html.replace('color: red', 'p\\6fsition:relative'),
    html.replace('</main>', '<a href="javascript:alert(1)">x</a></main>'),
    html.replace('</main>', '<svg><animate onbegin="alert(1)"></animate></svg></main>'),
    html.replace('position:absolute', 'position:absolute;position:relative'),
  ]) assert.throws(() => duplicateStudioLayer(input, 0), { code: 'E_LAYER_COPY_UNSUPPORTED' });
});


test("API não grava documento inseguro ao duplicar", async () => {
  await withTempDir("ff-duplicate-unsafe-", async dir => {
    const entry = join(dir, "index.html");
    const unsafe = html.replace("</main>", '<a href="javascript:alert(1)">x</a></main>');
    await writeFile(entry, unsafe);
    const studio = await startStudio({ entry });
    try {
      const data = await (await fetch(studio.url + "api/layers")).json() as { layers: Array<{ id: string; revision: string }> };
      const response = await fetch(studio.url + "api/layers/duplicate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data.layers[0]) });
      assert.equal(response.status, 400);
      assert.equal(await readFile(entry, "utf8"), unsafe);
    } finally { await studio.close(); }
  });
});
