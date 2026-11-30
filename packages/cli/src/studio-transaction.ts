// FrankFrames — proprietário. Ver LICENSE na raiz.
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { parseChangeManifest, TransactionConflictError, type ChangeManifest, type FileChange } from "./studio-change-manifest.ts";
import { JournalError, readJournal, withJournalLock, writeJournal } from "./studio-transaction-journal.ts";

function target(root: string, path: string): string {
  let current = root;
  const parts = path.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]!);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : (!stat.isFile() || stat.nlink !== 1)))
        throw new JournalError("E_TRANSACTION_PATH", "caminho contém link ou não é arquivo regular");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || i < parts.length - 1) throw error;
    }
  }
  return current;
}
function contents(root: string, change: FileChange): string | null {
  const file = target(root, change.path);
  try { return readFileSync(file, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
function check(root: string, changes: FileChange[], completed: number, allowPublished = false): void {
  changes.forEach((change, i) => {
    const actual = contents(root, change);
    if (i < completed ? actual !== change.after : i === completed && allowPublished ? actual !== change.before && actual !== change.after : actual !== change.before)
      throw new TransactionConflictError();
  });
}
function publish(root: string, change: FileChange): void {
  const file = target(root, change.path);
  if (change.after === null) { unlinkSync(file); return; }
  const temporary = join(dirname(file), `.ff-transaction-${randomUUID()}.tmp`);
  try {
    const fd = openSync(temporary, "wx");
    try { writeFileSync(fd, change.after, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
    if (change.before === null) {
      // A criação precisa ser exclusiva mesmo se outro processo criar o destino
      // entre a última conferência e a publicação.
      try { linkSync(temporary, file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new TransactionConflictError();
        throw error;
      }
    } else renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}
function roots(project: string, journal: string): string {
  const root = realpathSync(project);
  const journalRoot = realpathSync(journal);
  const rel = relative(root, journalRoot);
  if (!rel || (!rel.startsWith("..") && !isAbsolute(rel))) throw new JournalError("E_TRANSACTION_PATH", "journal deve ficar fora do projeto");
  return root;
}
/** Leitura cooperativa: mantém o mesmo bloqueio da escrita e recusa journal pendente. */
export function withConsistentRead<T>(project: string, directory: string, read: () => T): T {
  return withJournalLock(directory, () => {
    roots(project, directory);
    if (readJournal(directory)) throw new JournalError("E_JOURNAL_PENDING", "recupere a transação antes de ler o projeto");
    return read();
  });
}
/** Inicia a aplicação sob bloqueio; diretórios de destino e journal devem existir. */
export function applyTransaction(project: string, directory: string, value: unknown, step?: (name: string, index: number) => void): void {
  withJournalLock(directory, () => {
    const root = roots(project, directory);
    if (readJournal(directory)) throw new JournalError("E_JOURNAL_CONFLICT", "recupere o journal existente");
    const manifest = parseChangeManifest(value);
    for (const change of manifest.changes) if (contents(root, change) !== change.before) throw new TransactionConflictError();
    step?.("checked", 0);
    writeJournal(directory, { version: 1, manifest, completed: 0, project: root });
    step?.("journal", 0);
    finish(root, directory, manifest, 0, false, step);
  });
}
/** Retoma uma transação interrompida; não sobrescreve conteúdo externo detectado. */
export function recoverTransaction(project: string, directory: string, step?: (name: string, index: number) => void): void {
  withJournalLock(directory, () => {
    const root = roots(project, directory);
    const journal = readJournal(directory);
    if (!journal) throw new JournalError("E_JOURNAL_MISSING", "não há transação para recuperar");
    if (journal.project !== root) throw new JournalError("E_JOURNAL_PROJECT", "journal pertence a outro projeto");
    finish(root, directory, journal.manifest, journal.completed, true, step);
  });
}
function finish(root: string, directory: string, manifest: ChangeManifest, completed: number, recovering: boolean, step?: (name: string, index: number) => void): void {
  for (let i = completed; i < manifest.changes.length; i++) {
    check(root, manifest.changes, i, recovering && i === completed);
    const change = manifest.changes[i]!;
    const actual = contents(root, change);
    if (actual === change.before) { step?.("before-publish", i); publish(root, change); }
    else if (!(recovering && i === completed && actual === change.after)) throw new TransactionConflictError();
    step?.("published", i);
    writeJournal(directory, { version: 1, manifest, completed: i + 1, project: root });
    step?.("advanced", i);
  }
  check(root, manifest.changes, manifest.changes.length);
  step?.("complete", manifest.changes.length);
  unlinkSync(join(directory, "journal.json"));
}
