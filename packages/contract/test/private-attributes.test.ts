import { test } from "node:test";
import assert from "node:assert/strict";
import { loadComposition } from "../src/index.ts";

test("atributos internos autorais não redirecionam identidade nem tempo legado", () => {
  const html = `<main data-composition-id="root" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="2" data-ff-instance-id="fake"></div><div data-clip-id="b" data-start="a" data-duration="1" data-ff-start-ref="fake + 5"></div></main>`;
  const result = loadComposition(html);
  assert.equal(result.ok, true);
  assert.deepEqual(result.clips.map(c => [c.id, c.start]), [["a", 1], ["b", 3]]);
});


test("marcador interno autoral não transforma clip comum em host", () => {
  const result = loadComposition(`<main data-composition-id="root" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="3" data-ff-subcomposition="true"><div data-start="1" data-duration="1"></div></div></main>`);
  assert.equal(result.clips[0]!.children.length, 0);
  assert.equal(result.diagnostics.some(d => d.code === "W_NESTED_START_IGNORED"), true);
});
