import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCaptionComposition, changeCaptionAlignment, changeCaptionTextAlignment, changeCaptionFont, changeCaptionPreset, changeCaptionTextColor, changeCaptionHighlightColor, changeCaptionBackground, changeCaptionStroke, changeCaptionShadow, editCaptionText, readCaptionFile, CAPTION_STYLES } from "../src/captions.ts";

const segments = [{ start: 0, end: 2, text: 'a <b> & "c"', words: [{ word: 'a', start: 0, end: 0.5 }, { word: '<b>', start: 0.5, end: 1 }, { word: '&', start: 1, end: 1.5 }, { word: '"c"', start: 1.5, end: 2 }] }];
const cues = (html: string) => html.match(/    <div class="caption"[^\n]*/g);

test("troca cada preset preservando texto editado, markup escapado, tempos e motion", () => {
  let html = buildCaptionComposition(segments, { motion: { enter: "subir dur=0.3" } });
  html = editCaptionText(html, "cap-0", 'x <tag> & "y"');
  const original = cues(html);
  const before = readCaptionFile(html).cues;
  for (const preset of Object.keys(CAPTION_STYLES) as Array<keyof typeof CAPTION_STYLES>) {
    html = changeCaptionPreset(html, preset);
    assert.deepEqual(cues(html), original);
    assert.deepEqual(readCaptionFile(html).cues, before);
    assert.match(html, /&lt;tag&gt;/);
    assert.equal(readCaptionFile(html).options.highlight, CAPTION_STYLES[preset].highlight);
    assert.ok(html.includes(`background: ${CAPTION_STYLES[preset].background};`));
    assert.ok(html.includes(`text-shadow: ${CAPTION_STYLES[preset].shadow};`));
    assert.ok(html.includes(`-webkit-text-stroke: ${CAPTION_STYLES[preset].stroke};`));
    assert.ok(html.includes(`to { color: ${CAPTION_STYLES[preset].highlight}; }`));
    assert.equal(changeCaptionPreset(html, preset), html);
  }
});

test("recusa CSS manual e arquivos legados", () => {
  const html = buildCaptionComposition(segments);
  for (const changed of [html.replace('background: rgba(0, 0, 0, 0.62)', 'background: red'), html.replace('</head>', '<style>.caption { color: red !important }</style></head>'), html.replace('style="font-size:', 'style="color:red;font-size:'), html.replace(/  <meta name="frankframes:caption-css"[^\n]*\n/, '')]) {
    assert.throws(() => changeCaptionPreset(changed, 'box'), (e: any) => e.code === 'E_CAPTIONS_LEGACY' && !!e.hint);
  }
});


test("cor base preserva legendas e destaque e recusa CSS personalizado", () => {
  const original = buildCaptionComposition(segments, { style: "karaoke" });
  const changed = changeCaptionTextColor(original, "#12AbEf");
  assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
  assert.equal(readCaptionFile(changed).options.textColor, "#12abef");
  assert.match(changed, /to \{ color: #ffd400; \}/);
  assert.match(changed, /to \{ color: #12abef; \}/);
  assert.throws(() => changeCaptionTextColor(original, "red"));
  assert.throws(() => changeCaptionTextColor(original.replace("color: #ffffff", "color: red"), "#123456"));
  assert.equal(readCaptionFile(changeCaptionPreset(changed, "box")).options.textColor, "#ffffff");
});

 test("destaque preserva cues e cor base e recusa CSS customizado", () => {
  const original = changeCaptionTextColor(buildCaptionComposition(segments, { style: "karaoke" }), "#123456");
  const changed = changeCaptionHighlightColor(original, "#AbCdEf");
  assert.equal(readCaptionFile(changed).options.highlight, "#abcdef");
  assert.equal(readCaptionFile(changed).options.textColor, "#123456");
  assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
  assert.match(changed, /@keyframes hl-on \{\s*to \{ color: #abcdef; \}/);
  assert.throws(() => changeCaptionHighlightColor(original, "red"));
  assert.throws(() => changeCaptionHighlightColor(original.replace("color: #123456", "color: red"), "#123456"));
  assert.equal(readCaptionFile(changeCaptionPreset(changed, "karaoke")).options.highlight, "#ffd400");
});


test("fonte local preserva texto, tempos e opções, e recusa CSS alterado ou fonte não autorizada", () => {
  const original = changeCaptionTextColor(buildCaptionComposition(segments), "#123456");
  const changed = changeCaptionFont(original, "Poppins", ["Poppins"]);
  assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
  assert.deepEqual(readCaptionFile(changed).options, { ...readCaptionFile(original).options, font: "Poppins" });
  assert.match(changed, /font-family: "Poppins", sans-serif/);
  assert.throws(() => changeCaptionFont(original, "Poppins", []), /Fonte indisponível/);
  assert.throws(() => changeCaptionFont(original.replace('font-family: "Inter"', 'font-family: "Outro"'), "Poppins", ["Poppins"]));
  assert.throws(() => changeCaptionFont(buildCaptionComposition(segments, { font: "Outra" }), "Poppins", ["Poppins"]), /fonte personalizada/);
});


test("fundo validado preserva legendas e recusa CSS alterado", () => {
  const original = changeCaptionTextColor(buildCaptionComposition(segments), "#123456");
  const changed = changeCaptionBackground(original, "#AbCdEf", 0);
  assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
  assert.equal(readCaptionFile(changed).options.textColor, "#123456");
  assert.equal(readCaptionFile(changed).options.backgroundColor, "#abcdef");
  assert.match(changed, /background: rgba\(171, 205, 239, 0\)/);
  assert.throws(() => changeCaptionBackground(original, "red", 0));
  assert.throws(() => changeCaptionBackground(original, "#123456", 101));
  assert.throws(() => changeCaptionBackground(original.replace("background: rgba", "background: rgba "), "#123456", 50));
  assert.equal(readCaptionFile(changeCaptionPreset(changed, "box")).options.backgroundOpacity, 82);
});


test("alinhamento preserva cues e opções e protege CSS", () => {
  const original = buildCaptionComposition(segments, { style: "box" });
  let html = original;
  for (const [align, margin] of [["left", "0 auto"], ["center", "auto"], ["right", "auto 0"]] as const) {
    html = changeCaptionAlignment(html, align);
    assert.deepEqual(readCaptionFile(html).cues, readCaptionFile(original).cues);
    assert.deepEqual(readCaptionFile(html).options, { ...readCaptionFile(original).options, align });
    assert.ok(html.includes(`margin-inline: ${margin};`));
    assert.match(html, /text-align: center/);
    assert.equal(changeCaptionAlignment(html, align), html);
    assert.equal(readCaptionFile(changeCaptionPreset(html, "glow")).options.align, align);
  }
  assert.throws(() => changeCaptionAlignment(original, "invalid"));
  assert.throws(() => changeCaptionAlignment(original.replace("margin-inline: auto", "margin-inline: 1px"), "left"));
});


test("alinhamento interno altera apenas text-align no CSS e preserva opções", () => {
  const original = changeCaptionAlignment(buildCaptionComposition(segments), "right");
  let html = original;
  for (const align of ["left", "center", "right"]) {
    html = changeCaptionTextAlignment(html, align);
    assert.deepEqual(readCaptionFile(html).cues, readCaptionFile(original).cues);
    assert.deepEqual(readCaptionFile(html).options, { ...readCaptionFile(original).options, textAlign: align });
    assert.equal(html.match(/<style>([\s\S]*?)<\/style>/)![1]!.replace(`text-align: ${align}`, "text-align: center"), original.match(/<style>([\s\S]*?)<\/style>/)![1]);
    assert.equal(readCaptionFile(changeCaptionPreset(html, "glow")).options.textAlign, align);
    assert.equal(changeCaptionTextAlignment(html, align), html);
  }
  assert.throws(() => changeCaptionTextAlignment(original, "bad"));
  assert.throws(() => changeCaptionTextAlignment(original.replace("text-align: center", "text-align: left"), "left"));
});


test("contorno assinado preserva cues e rejeita CSS alterado", () => {
  const original = buildCaptionComposition(segments, { style: "outline" });
  const changed = changeCaptionStroke(original, "#AbCdEf", 0);
  assert.equal(readCaptionFile(changed).options.strokeColor, "#abcdef");
  assert.equal(readCaptionFile(changed).options.strokeWidth, 0);
  assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
  assert.match(changed, /-webkit-text-stroke: 0px #abcdef/);
  assert.throws(() => changeCaptionStroke(original, "red", 1));
  assert.throws(() => changeCaptionStroke(original, "#123456", -1));
  assert.throws(() => changeCaptionStroke(original.replace("2px #000", "3px #000"), "#123456", 2));
  assert.equal(readCaptionFile(changeCaptionPreset(changed, "outline")).options.strokeWidth, 2);
});


test("sombra simples preserva conteúdo e atributos e restaura glow", () => {
  const original = changeCaptionStroke(changeCaptionTextColor(buildCaptionComposition(segments, { style: "glow" }), "#123456"), "#abcdef", 3);
  assert.equal(readCaptionFile(original).options.shadow, undefined);
  const changed = changeCaptionShadow(original, "#AbCdEf", 37, 50);
  assert.deepEqual(readCaptionFile(changed).cues, readCaptionFile(original).cues);
  assert.deepEqual(readCaptionFile(changed).options, { ...readCaptionFile(original).options, shadow: { color: "#abcdef", opacity: 37, blur: 50 } });
  assert.match(changed, /text-shadow: 0 2px 50px rgba\(171, 205, 239, 0.37\)/);
  assert.equal(readCaptionFile(changeCaptionPreset(changed, "glow")).options.shadow, undefined);
  assert.match(changeCaptionPreset(changed, "glow"), /text-shadow: 0 0 8px #a5d8ff, 0 2px 4px #000/);
  for (const args of [["red", 50, 5], ["#123456", 101, 5], ["#123456", 50, 51], ["#123456", 50, 1.5]] as const) assert.throws(() => changeCaptionShadow(original, args[0], args[1], args[2]));
  assert.throws(() => changeCaptionShadow(original.replace("0 0 8px", "0 0 9px"), "#123456", 50, 5));
});
