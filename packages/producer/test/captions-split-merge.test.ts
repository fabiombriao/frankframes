import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCaptionComposition, splitCaption, mergeCaptions, readCaptionFile } from "../src/captions.ts";
import { captionsSrt } from "../../cli/src/studio/inspector.js";

test("divide e reúne karaokê preservando palavras e exportação SRT", () => {
  const html = buildCaptionComposition([{start: 0, end: 2, text: "um dois", words: [{word:"um",start:0,end:0.8},{word:"dois",start:1,end:2}]}]);
  const original = readCaptionFile(html).cues[0]!;
  const split = splitCaption(html, original.id, 1);
  const cues = readCaptionFile(split).cues;
  assert.deepEqual(cues.flatMap(c => c.words!), original.words);
  assert.match(captionsSrt(cues, 0, 2), /00:00:01,000 --> 00:00:02,000\ndois/);
  assert.deepEqual(readCaptionFile(mergeCaptions(split,cues[0]!.id,cues[1]!.id)).cues, [original]);
});

test("frase exige instante e rejeita posições e efeitos incompatíveis", () => {
  const html = buildCaptionComposition([{start: 0,end: 2,text:"um dois"}]);
  const id = readCaptionFile(html).cues[0]!.id;
  assert.throws(() => splitCaption(html,id,1));
  assert.throws(() => splitCaption(html,id,0,1));
  const split = splitCaption(html,id,1,1);
  assert.equal(readCaptionFile(mergeCaptions(split,id,`${id}-2`)).cues[0]!.text,"um dois");
  assert.throws(() => splitCaption(html.replace(`data-clip-id="${id}"`,`data-extra="x" data-clip-id="${id}"`),id,1,1));
  assert.throws(() => mergeCaptions(split.replace('data-start="1"','data-start="1.1"'),id,`${id}-2`));
});
