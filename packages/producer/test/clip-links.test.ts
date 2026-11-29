import { test } from "node:test";
import assert from "node:assert/strict";
import { loadComposition } from "@frankframes/contract";
import { linkClips, unlinkClips, linkedClipMembers } from "../src/edit.ts";

const source = `<!doctype html><!-- intacto --><main data-composition-id="main" data-duration="10">
<video data-clip-id="v" data-start="1" data-duration="2" src="a.mp4"></video>
<audio data-clip-id="a" data-start="v + 1" data-duration="2" src="a.wav"></audio>
<div data-clip-id="c" data-start="0" data-duration="1">Texto &amp; mais</div></main>`;

test("vínculos persistem, são idempotentes e preservam tempos e HTML", () => {
  const linked = linkClips(source, ["v", "a"], "g-1");
  assert.deepEqual(linkedClipMembers(linked, "g-1"), ["v", "a"]);
  assert.equal(linkClips(linked, ["a", "v"], "g-1"), linked);
  const extended = linkClips(linked, ["v", "c"], "g-1");
  assert.deepEqual(linkedClipMembers(extended, "g-1"), ["v", "a", "c"]);
  assert.deepEqual(loadComposition(extended).clips.map(c => [c.start, c.end]), loadComposition(source).clips.map(c => [c.start, c.end]));
  const unlinked = unlinkClips(extended, ["v", "a", "c"]);
  assert.deepEqual(linkedClipMembers(unlinked, "g-1"), []);
  assert.equal(unlinkClips(unlinked, ["v"]), unlinked);
  assert.equal(extended.replaceAll(' data-ff-link-group="g-1"', ''), source);
  assert.equal(unlinked, source.replace('data-duration="2" src="a.mp4"', 'data-duration="2" src="a.mp4" ').replace('data-duration="2" src="a.wav"', 'data-duration="2" src="a.wav" ').replace('data-duration="1">', 'data-duration="1" >'));
});

test("recusa IDs inválidos, conflitos, ambiguidades e subcomposições", () => {
  const linked = linkClips(source, ["v", "a"], "g");
  for (const run of [
    () => linkClips(linked, ["v", "c"], "outro"),
    () => linkClips(source, ["v", "v"], "g"),
    () => linkClips(source, ["v", "a"], "bad id"),
    () => unlinkClips(source, ["inexistente"]),
    () => linkedClipMembers(source.replace('data-clip-id="v"', 'data-clip-id="v" data-ff-link-group="bad id"'), "g"),
    () => linkClips(source.replace('data-clip-id="v"', 'data-clip-id="v" data-clip-id="v"'), ["v", "a"], "g"),
    () => linkClips(source.replace('data-clip-id="v"', 'data-clip-id="v" data-composition-src="child.html"'), ["v", "a"], "g"),
  ]) assert.throws(run);
});
