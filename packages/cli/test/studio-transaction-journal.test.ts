// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readJournal, withJournalLock, writeJournal } from "../src/studio-transaction-journal.ts";

const manifest = { version: 1 as const, changes: [{ path: "index.html", before: "a", after: "b" }, { path: "copy.html", before: null, after: "c" }] };
const project = process.cwd();
const moduleUrl = new URL("../src/studio-transaction-journal.ts", import.meta.url).href;
const child = (code: string, directory: string) => spawn(process.execPath, ["--input-type=module", "-e", `import * as j from ${JSON.stringify(moduleUrl)}; ${code}`, directory], { stdio: ["pipe", "pipe", "pipe"] });

test("journal recupera última etapa integral após crash entre gravações", () => {
  const dir = mkdtempSync(join(tmpdir(), "ff-journal-"));
  try {
    const code = `j.withJournalLock(process.argv[1], () => { j.writeJournal(process.argv[1], ${JSON.stringify({ version: 1, manifest, project, completed: 0 })}); process.exit(23); });`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", code.replace("j.withJournalLock", `j.withJournalLock`).replace(/^/, `import * as j from ${JSON.stringify(moduleUrl)}; `), dir]);
    assert.equal(result.status, 23);
    assert.throws(() => withJournalLock(dir, () => {}), { code: "E_JOURNAL_LOCKED" });
    // O processo terminou; a remoção exige que todos os participantes estejam parados.
    rmSync(join(dir, "lock"), { recursive: true });
    withJournalLock(dir, () => {
      assert.deepEqual(readJournal(dir), { version: 1, manifest, project, completed: 0 });
      assert.throws(() => writeJournal(dir, { version: 1, manifest, project, completed: 2 }), { code: "E_JOURNAL_CONFLICT" });
      writeJournal(dir, { version: 1, manifest, project, completed: 1 });
      assert.equal(readJournal(dir)?.completed, 1);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("dois processos não possuem o bloqueio simultaneamente", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ff-journal-"));
  const first = child(`j.withJournalLock(process.argv[1], () => { process.stdout.write('locked'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000); });`, dir);
  try {
    await once(first.stdout!, "data");
    const second = spawnSync(process.execPath, ["--input-type=module", "-e", `import * as j from ${JSON.stringify(moduleUrl)}; try { j.withJournalLock(process.argv[1], () => {}); process.exit(1); } catch (e) { if (e.code !== 'E_JOURNAL_LOCKED') throw e; }`, dir]);
    assert.equal(second.status, 0, second.stderr.toString());
    await once(first, "exit");
    withJournalLock(dir, () => {});
  } finally { first.kill(); rmSync(dir, { recursive: true, force: true }); }
});
