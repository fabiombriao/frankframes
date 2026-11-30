import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { planIndependentBlockCopy } from "../src/studio-duplicate-block.ts";
import { StudioProjectHistory } from "../src/studio-project-history.ts";

test("duplicação independente e histórico preservam bloco original", () => {
  const base = mkdtempSync(join(tmpdir(), "ff-multi-history-"));
  const project = join(base, "project"), journal = join(base, "journal");
  try {
    mkdirSync(project); mkdirSync(journal); mkdirSync(join(project, "parts"));
    const entry = `<div data-composition-id="main" data-root="true" data-duration="8"><div data-clip-id="sub" data-composition-src="parts/card.html" data-start="0" data-duration="3"></div></div>`;
    const block = `<div data-composition-id="card" data-root="true" data-duration="3"><div data-clip-id="text" data-start="0" data-duration="3">original</div></div>`;
    writeFileSync(join(project, "index.html"), entry); writeFileSync(join(project, "parts", "card.html"), block);
    const root = join(project, "index.html");
    let history = new StudioProjectHistory(project, journal, root);
    const { manifest } = planIndependentBlockCopy({ entryPath: "index.html", entry, block, copyPath: "parts/copy.html", clipId: "sub", newId: "copy", at: 3 });
    history.commit("duplicar bloco", manifest);
    const copy = join(project, "parts", "copy.html");
    assert.equal(readFileSync(copy, "utf8"), block);
    const edited = block.replace("original", "alterado");
    history.edit("editar cópia", copy, block, edited);
    history = new StudioProjectHistory(project, journal, root);
    assert.equal(history.travel("undo"), true);
    assert.equal(readFileSync(copy, "utf8"), block);
    assert.equal(history.travel("undo"), true);
    assert.equal(readFileSync(join(project, "index.html"), "utf8"), entry);
    assert.equal(existsSync(copy), false);
    assert.equal(readFileSync(join(project, "parts", "card.html"), "utf8"), block);
    history = new StudioProjectHistory(project, journal, root);
    assert.equal(history.travel("redo"), true);
    assert.equal(readFileSync(copy, "utf8"), block);
    assert.equal(history.travel("redo"), true);
    assert.equal(readFileSync(copy, "utf8"), edited);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("desfazer recusa alteração externa sem apagar a cópia", () => {
  const base = mkdtempSync(join(tmpdir(), "ff-multi-conflict-"));
  const project = join(base, "project"), journal = join(base, "journal");
  try {
    mkdirSync(project); mkdirSync(journal); writeFileSync(join(project, "index.html"), "antes");
    const history = new StudioProjectHistory(project, journal, join(project, "index.html"));
    history.commit("duplicar", { version: 1, changes: [{ path: "copy.html", before: null, after: "cópia" }, { path: "index.html", before: "antes", after: "depois" }] });
    writeFileSync(join(project, "copy.html"), "externo");
    assert.throws(() => history.travel("undo"), { code: "E_HISTORY_STALE" });
    assert.equal(history.state().canUndo, false);
    assert.equal(readFileSync(join(project, "copy.html"), "utf8"), "externo");
    assert.equal(readFileSync(join(project, "index.html"), "utf8"), "depois");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("nova edição após desfazer substitui o futuro no disco e mantém o último HTML legível", () => {
  const base = mkdtempSync(join(tmpdir(), "ff-history-branch-"));
  const project = join(base, "project"), journal = join(base, "journal");
  const entry = join(project, "index.html");
  try {
    mkdirSync(project); mkdirSync(journal);
    writeFileSync(entry, "primeiro");
    let history = new StudioProjectHistory(project, journal, entry);
    history.edit("intermediário", entry, "primeiro", "segundo");
    history.edit("descartado", entry, "segundo", "terceiro");
    history.travel("undo");
    history.edit("novo fim", entry, "segundo", "quarto");
    const data = join(project, ".ff-studio-history");
    const store = join(data, readdirSync(data)[0]!);
    assert.equal(readdirSync(store).length, 3);
    history = new StudioProjectHistory(project, journal, entry);
    assert.equal(history.state().canRedo, false);
    assert.equal(history.state().undo, "novo fim");
    const index = join(store, "index.json");
    writeFileSync(index, "{inválido");
    history = new StudioProjectHistory(project, journal, entry);
    assert.equal(history.state().canUndo, false);
    assert.equal(history.state().notice?.code, "E_HISTORY_SNAPSHOT");
    assert.equal(readFileSync(entry, "utf8"), "quarto");
    assert.equal(readFileSync(index, "utf8"), "{inválido");
    history.edit("nova etapa", entry, "quarto", "quinto");
    history.travel("undo");
    assert.equal(readFileSync(entry, "utf8"), "quarto");
  } finally { rmSync(base, { recursive: true, force: true }); }
});
