import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { planIndependentBlockCopy } from "../src/studio-duplicate-block.ts";
import { StudioHistory } from "../src/studio-history.ts";
import { StudioMultiHistory } from "../src/studio-multi-history.ts";

test("duplicação independente e histórico preservam bloco original", () => {
  const base = mkdtempSync(join(tmpdir(), "ff-multi-history-"));
  const project = join(base, "project"), journal = join(base, "journal");
  try {
    mkdirSync(project); mkdirSync(journal); mkdirSync(join(project, "parts"));
    const entry = `<div data-composition-id="main" data-root="true" data-duration="8"><div data-clip-id="sub" data-composition-src="parts/card.html" data-start="0" data-duration="3"></div></div>`;
    const block = `<div data-composition-id="card" data-root="true" data-duration="3"><div data-clip-id="text" data-start="0" data-duration="3">original</div></div>`;
    writeFileSync(join(project, "index.html"), entry); writeFileSync(join(project, "parts", "card.html"), block);
    const history = new StudioHistory(), multi = new StudioMultiHistory(project, journal, history);
    const { manifest } = planIndependentBlockCopy({ entryPath: "index.html", entry, block, copyPath: "parts/copy.html", clipId: "sub", newId: "copy", at: 3 });
    multi.commit("duplicar bloco", manifest);
    const copy = join(project, "parts", "copy.html");
    assert.equal(readFileSync(copy, "utf8"), block);
    const edited = block.replace("original", "alterado");
    writeFileSync(copy, edited); history.record("editar cópia", "parts/copy.html", block, edited);
    writeFileSync(copy, history.undo(edited)!);
    assert.equal(multi.travel("undo"), true);
    assert.equal(readFileSync(join(project, "index.html"), "utf8"), entry);
    assert.equal(existsSync(copy), false);
    assert.equal(readFileSync(join(project, "parts", "card.html"), "utf8"), block);
    assert.equal(multi.travel("redo"), true);
    assert.equal(readFileSync(copy, "utf8"), block);
    assert.equal(history.redo(block), edited);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("desfazer recusa alteração externa sem apagar a cópia", () => {
  const base = mkdtempSync(join(tmpdir(), "ff-multi-conflict-"));
  const project = join(base, "project"), journal = join(base, "journal");
  try {
    mkdirSync(project); mkdirSync(journal); writeFileSync(join(project, "index.html"), "antes");
    const history = new StudioHistory(), multi = new StudioMultiHistory(project, journal, history);
    multi.commit("duplicar", { version: 1, changes: [{ path: "copy.html", before: null, after: "cópia" }, { path: "index.html", before: "antes", after: "depois" }] });
    writeFileSync(join(project, "copy.html"), "externo");
    assert.throws(() => multi.travel("undo"), { code: "E_HISTORY_STALE" });
    assert.equal(readFileSync(join(project, "copy.html"), "utf8"), "externo");
    assert.equal(readFileSync(join(project, "index.html"), "utf8"), "depois");
  } finally { rmSync(base, { recursive: true, force: true }); }
});
