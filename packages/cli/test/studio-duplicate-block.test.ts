import { test } from "node:test";
import assert from "node:assert/strict";
import { loadComposition } from "@frankframes/contract";
import { planIndependentBlockCopy } from "../src/studio-duplicate-block.ts";

const entry = `<div data-composition-id="main" data-root="true" data-duration="8"><div data-clip-id="sub" data-composition-src="parts/card.html" data-start="0" data-duration="3"></div></div>`;
const block = `<div data-composition-id="card" data-root="true" data-duration="3"><div data-clip-id="text" data-start="0" data-duration="3">original</div></div>`;
const input = { entryPath: "index.html", entry, block, copyPath: "parts/card-copy.html", clipId: "sub", newId: "clip-9", at: 3 };

test("plano duplica bloco em arquivo próprio preservando original e tempo", () => {
  const { manifest } = planIndependentBlockCopy(input);
  assert.deepEqual(manifest.changes[0], { path: input.copyPath, before: null, after: block });
  const changed = manifest.changes[1]!;
  assert.equal(changed.before, entry);
  const clips = loadComposition(changed.after!).clips;
  assert.equal(clips.find(c => c.id === "sub")?.src, "parts/card.html");
  assert.equal(clips.find(c => c.id === "clip-9")?.src, input.copyPath);
  assert.equal(clips.find(c => c.id === "clip-9")?.start, 3);
});

test("plano rejeita cópias que substituem originais ou mudam diretório", () => {
  for (const copyPath of ["parts/card.html", "parts/CARD.html", "out/card.html", "../card.html", "index.html"]) {
    assert.throws(() => planIndependentBlockCopy({ ...input, copyPath }));
  }
  assert.throws(() => planIndependentBlockCopy({ ...input, block: '<div data-composition-id="x" data-duration="invalido"></div>' }));
});
