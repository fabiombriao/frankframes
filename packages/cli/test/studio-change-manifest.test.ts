// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ManifestError, TransactionConflictError, parseChangeManifest, planManifestChanges } from "../src/studio-change-manifest.ts";

const manifest = { version: 1, changes: [
  { path: "index.html", before: "original", after: "original + cópia" },
  { path: "copia.html", before: null, after: "conteúdo" },
] };

test("manifesto prepara undo e redo completos sem alterar o original", () => {
  const initial = new Map([["index.html", "original"], ["fonte.html", "conteúdo"]]);
  const redo = planManifestChanges(manifest, initial, "redo");
  assert.deepEqual(redo, manifest.changes);
  const edited = new Map([["index.html", "original + cópia"], ["copia.html", "conteúdo"], ["fonte.html", "conteúdo"]]);
  assert.deepEqual(planManifestChanges(manifest, edited, "undo"), [
    { path: "index.html", before: "original + cópia", after: "original" },
    { path: "copia.html", before: "conteúdo", after: null },
  ]);
  assert.equal(edited.get("fonte.html"), "conteúdo");
});

test("colisão e alteração externa rejeitam o plano inteiro", () => {
  assert.throws(() => planManifestChanges(manifest, new Map([["index.html", "original"], ["copia.html", "existente"]]), "redo"), TransactionConflictError);
  assert.throws(() => planManifestChanges(manifest, new Map([["index.html", "original + cópia"], ["copia.html", "externo"]]), "undo"), TransactionConflictError);
});

test("manifesto inválido ou com caminhos repetidos é recusado", () => {
  assert.throws(() => parseChangeManifest({ version: 1, changes: [...manifest.changes, manifest.changes[0]] }), ManifestError);
  assert.throws(() => parseChangeManifest({ version: 1, changes: [{ path: "a", before: null }] }), ManifestError);
});

test("manifesto recusa caminhos ambíguos ou fora do projeto", () => {
  for (const path of ["../fora", "/absoluto", "C:/fora", "a\\b", "a/./b", "a//b", "NUL.txt", "pasta./a"]) {
    assert.throws(() => parseChangeManifest({ version: 1, changes: [{ path, before: null, after: "x" }] }), ManifestError, path);
  }
  assert.throws(() => parseChangeManifest({ version: 1, changes: [
    { path: "Cena.html", before: null, after: "x" },
    { path: "cena.html", before: null, after: "y" },
  ] }), ManifestError);
});
