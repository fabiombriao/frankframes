// FrankFrames — proprietário. Ver LICENSE na raiz.
// Inspetor de clip e de composição (EDT-85): reescreve só o atributo que o usuário mudou e nunca arredonda o que veio da fonte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { activeCueIndex, captionFrame, captionMatches, captionsSrt, captionsSrtCanReimport, displayNumber, numericChanges } from "../src/studio/inspector.js";
import { compositionFields, compositionPatch } from "../src/studio/composition.js";

/** Um campo como o inspetor o preenche: `shown` é o texto exibido; `text` é o que o usuário deixou no campo. */
function field(key: string, original: number | null, edited?: string): { key: string; shown: string; text: string; original: number | null } {
  const shown = displayNumber(original);
  return { key, shown, text: edited ?? shown, original };
}

test("displayNumber arredonda a milissegundo só para exibir e esvazia o ausente", () => {
  assert.equal(displayNumber(68.164583), "68.165");
  assert.equal(displayNumber(2), "2");
  assert.equal(displayNumber(0.0004), "0");
  assert.equal(displayNumber(null), "");
  assert.equal(displayNumber(undefined), "");
});

test("EDT-85: mudar só o início não reescreve a duração derivada da fonte (68,164583 não vira 68.165)", () => {
  const { attributes, errors } = numericChanges([
    field("data-start", 0, "3"),
    field("data-duration", 68.164583),
    field("data-media-start", null),
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(attributes, { "data-start": "3" });
  assert.ok(!("data-duration" in attributes), "a duração não foi tocada e não pode ser regravada");
});

test("EDT-85: nada editado não gera nenhuma mudança, por mais arredondado que seja o texto exibido", () => {
  const { attributes, errors } = numericChanges([field("data-start", 1.0004), field("data-duration", 68.164583), field("data-volume", 0.3333333)]);
  assert.deepEqual({ attributes, errors }, { attributes: {}, errors: [] });
});

test("EDT-85: o campo que o usuário editou é gravado exatamente como digitado", () => {
  const { attributes } = numericChanges([field("data-start", 0), field("data-duration", 68.164583, "10.5")]);
  assert.deepEqual(attributes, { "data-duration": "10.5" });
});

test("EDT-85: digitar o valor arredondado exibido não é edição; digitar valor com mais casas é", () => {
  assert.deepEqual(numericChanges([field("data-duration", 68.164583, "68.165")]).attributes, {}, "texto igual ao exibido");
  assert.deepEqual(numericChanges([field("data-duration", 68.164583, "68.164583")]).attributes, {}, "texto diferente, mesmo valor da fonte");
  assert.deepEqual(numericChanges([field("data-duration", 68.164583, "68.1646")]).attributes, { "data-duration": "68.1646" });
});

test("EDT-85: esvaziar um campo existente remove o atributo; esvaziar um ausente não faz nada", () => {
  assert.deepEqual(numericChanges([field("data-media-start", 4, "")]).attributes, { "data-media-start": null });
  assert.deepEqual(numericChanges([field("data-media-start", null, "")]).attributes, {});
});

test("EDT-85: preencher um atributo que não existia grava o valor", () => {
  assert.deepEqual(numericChanges([field("data-media-start", null, "2")]).attributes, { "data-media-start": "2" });
});

test("EDT-85: texto que não é número vira erro e não vira atributo", () => {
  const { attributes, errors } = numericChanges([field("data-start", 1, "abc"), field("data-duration", 2, "3")]);
  assert.deepEqual(attributes, { "data-duration": "3" });
  assert.equal(errors.length, 1);
  assert.match(errors[0] as string, /data-start/);
});

test("EDT-85: o inspetor da composição também não regrava a duração arredondada da fonte", () => {
  // Raiz com data-duration de 7 casas: o campo mostra 6, mudar só a largura não pode reenviar a duração.
  const data = { durationKind: "authored" as const, duration: 68.1645833, width: 1920, height: 1080, fps: { num: 30, den: 1 } };
  const fields = compositionFields(data);
  assert.equal(fields.duration, "68.164583");
  assert.deepEqual(compositionPatch(data, { ...fields, width: "1280" }), { body: { width: 1280 }, error: null });
  assert.deepEqual(compositionPatch(data, fields), { body: null, error: null });
  assert.deepEqual(compositionPatch(data, { ...fields, duration: "70" }), { body: { duration: 70 }, error: null });
});

test("legendas: o playhead vai ao primeiro frame que já mostra a legenda (EDT-97)", () => {
  assert.equal(captionFrame(0, { num: 30, den: 1 }), 0);
  assert.equal(captionFrame(2, { num: 30, den: 1 }), 60);
  assert.equal(captionFrame(1.1 + 0.5, { num: 30, den: 1 }), 48, "1,6000000000000003 s não pula para o frame 49");
  assert.equal(captionFrame(2.01, { num: 30, den: 1 }), 61, "início entre frames: o seguinte, não o anterior");
  assert.equal(captionFrame(1.001, { num: 30000, den: 1001 }), 30);
  assert.equal(captionFrame(-0.5, { num: 30, den: 1 }), 0);
});

test("legendas: a linha sob o playhead vale do início até antes do fim (EDT-97)", () => {
  const cues = [{ start: 0.2, end: 1.5 }, { start: 1.5, end: 3 }, { start: 3.4, end: 4 }];
  assert.deepEqual(
    [0, 0.2, 1.499, 1.5, 2.2 - 0.7, 3, 3.2, 3.4, 4, 9].map((local) => activeCueIndex(cues, local)),
    [-1, 0, 0, 1, 1, -1, -1, 2, -1, -1],
  );
  assert.equal(activeCueIndex([], 1), -1);
});

test("fades: editar entrada e remover saída preserva valores não alterados", () => {
  assert.deepEqual(numericChanges([field("data-fade-in", 0.123456, "0.5"), field("data-fade-out", 0.75, "")]).attributes, { "data-fade-in": "0.5", "data-fade-out": null });
  assert.deepEqual(numericChanges([field("data-fade-in", 0.123456)]).attributes, {});
});


test("EDT-130: SRT preserva texto e desloca tempos locais pelo início do host", () => {
  assert.equal(captionsSrt([{ start: 0.9996, end: 2.1254, text: "Olá mundo" }, { start: 2.1254, end: 4, text: "Próxima frase" }], 3599, 10),
    "1\n01:00:00,000 --> 01:00:01,125\nOlá mundo\n\n2\n01:00:01,125 --> 01:00:03,000\nPróxima frase\n");
  assert.equal(captionsSrt([{ start: 1, end: 2, text: "  Olá & <ação>  \n\n fim " }], 0, 10), "1\n00:00:01,000 --> 00:00:02,000\n  Olá & <ação>  \n\n fim \n");
  assert.throws(() => captionsSrt([{ start: 1, end: 1, text: "inválida" }], 0, 10));
  assert.throws(() => captionsSrt([{ start: 1, end: 2, text: "" }], 0, 10));
  assert.throws(() => captionsSrt([{ start: 1, end: 1.0001, text: "curta" }], 0, 10));
});

test("EDT-130: busca ignora maiúsculas sem alterar o texto", () => {
  assert.equal(captionMatches("Olá Mundo", " MUNDO "), true);
  assert.equal(captionMatches("Olá Mundo", "outra"), false);
  assert.equal(captionMatches("Ação e coração", "ACAO"), true);
  assert.equal(captionMatches("Acao", "ação"), true);
  assert.equal(captionMatches("Coração", "coracaoz"), false);
  assert.equal(captionMatches("Olá Mundo", ""), true);
});


test("SRT limita cues à duração do host", () => {
  assert.equal(captionsSrt([{start: 0, end: 2, text: "primeira"}, {start: 2, end: 4, text: "cortada"}, {start: 4, end: 5, text: "fora"}], 3, 3), "1\n00:00:03,000 --> 00:00:05,000\nprimeira\n\n2\n00:00:05,000 --> 00:00:06,000\ncortada\n");
});

test("SRT identifica sobreposições e ordem após arredondamento e corte", () => {
  assert.equal(captionsSrtCanReimport([{ start: 0, end: 1 }, { start: 1, end: 2 }], 0, 3), true);
  assert.equal(captionsSrtCanReimport([{ start: 0, end: 1.0004 }, { start: 1, end: 2 }], 0, 3), true);
  assert.equal(captionsSrtCanReimport([{ start: 0, end: 1.001 }, { start: 1, end: 2 }], 0, 3), false);
  assert.equal(captionsSrtCanReimport([{ start: 2, end: 3 }, { start: 1, end: 2 }], 0, 4), false);
  assert.equal(captionsSrtCanReimport([{ start: 0, end: 4 }, { start: 3, end: 4 }], 0, 2), true);
});

test("legendas simultâneas e fora de ordem são todas identificadas no playhead", async () => {
  const { activeCueIndices } = await import("../src/studio/inspector.js");
  const cues = [{ start: 2, end: 4 }, { start: 0, end: 3 }, { start: 3, end: 5 }];
  assert.deepEqual(activeCueIndices(cues, 2.5), [0, 1]);
  assert.deepEqual(activeCueIndices(cues, 3), [0, 2]);
  assert.deepEqual(activeCueIndices(cues, 5), []);
});
