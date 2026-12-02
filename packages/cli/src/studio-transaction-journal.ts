// FrankFrames — proprietário. Ver LICENSE na raiz.
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { parseChangeManifest, type ChangeManifest } from "./studio-change-manifest.ts";

export class JournalError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
export interface Journal { version: 1; manifest: ChangeManifest; completed: number; project: string; transactionId?: string; markerRequired?: true; projectIdentity?: {dev:string;ino:string} }

/** Exclusão cooperativa liberada pelo sistema operacional ao encerrar o processo. */
export function withJournalLock<T>(directory: string, action: () => T): T {
  const absolute = resolve(directory);
  let current = parse(absolute).root;
  for (const part of absolute.slice(current.length).split(/[\\/]+/).filter(Boolean)) {
    current = join(current, part);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new JournalError("E_TRANSACTION_PATH", "diretório do journal contém link ou não é diretório");
  }
  try {
    lstatSync(join(absolute, "lock"));
    throw new JournalError("E_JOURNAL_LOCKED", "bloqueio de uma versão anterior do Studio; encerre os processos antes de removê-lo");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const lock = join(absolute, ".studio-lock.sqlite");
  try { closeSync(openSync(lock, "wx", 0o600)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(lock);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
    throw new JournalError("E_TRANSACTION_PATH", "bloqueio do journal não é arquivo regular exclusivo");
  }
  const database = new DatabaseSync(lock);
  try {
    try { database.exec("BEGIN IMMEDIATE"); }
    catch (error) {
      // SQLITE_BUSY / SQLITE_LOCKED (inclui códigos estendidos).
      const code = (error as { errcode?: number }).errcode;
      if (code !== undefined && ((code & 0xff) === 5 || (code & 0xff) === 6)) {
        throw new JournalError("E_JOURNAL_LOCKED", "outra sessão está usando o journal; aguarde o salvamento");
      }
      throw error;
    }
    return action();
  } finally {
    database.close();
  }
}

function validate(value: unknown): Journal {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new JournalError("E_JOURNAL_INVALID", "journal inválido");
  const data = value as Record<string, unknown>;
  const manifest = parseChangeManifest(data.manifest);
  if (data.version !== 1 || typeof data.project !== "string" || !isAbsolute(data.project) || !Number.isInteger(data.completed) || (data.completed as number) < 0 || (data.completed as number) > manifest.changes.length)
    throw new JournalError("E_JOURNAL_INVALID", "etapa do journal inválida");
  if (data.transactionId !== undefined && (typeof data.transactionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.transactionId)))
    throw new JournalError("E_JOURNAL_INVALID", "identificador de transação inválido");
  if (data.markerRequired !== undefined && (data.markerRequired !== true || !data.transactionId)) throw new JournalError("E_JOURNAL_INVALID", "identificador obrigatório inválido");
  const identity=data.projectIdentity;
  if(identity!==undefined&&(!identity||typeof identity!=="object"||Array.isArray(identity)||typeof (identity as Record<string,unknown>).dev!=="string"||!/^\d+$/.test((identity as {dev:string}).dev)||typeof (identity as Record<string,unknown>).ino!=="string"||!/^\d+$/.test((identity as {ino:string}).ino)||data.markerRequired!==true))throw new JournalError("E_JOURNAL_INVALID","identidade do projeto inválida");
  return { version: 1, manifest, completed: data.completed as number, project: data.project as string, ...(data.transactionId ? { transactionId: data.transactionId as string } : {}), ...(data.markerRequired ? {markerRequired:true as const} : {}), ...(identity ? {projectIdentity:{dev:(identity as {dev:string}).dev,ino:(identity as {ino:string}).ino}} : {}) };
}

/** Deve ser chamado apenas dentro de withJournalLock. */
export function readJournal(directory: string): Journal | null {
  const file = join(directory, "journal.json");
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw new JournalError("E_TRANSACTION_PATH", "journal não é arquivo regular exclusivo");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return validate(JSON.parse(readFileSync(file, "utf8")));
}

/** Publica uma etapa inteira; não executa alterações nos arquivos do projeto. */
export function writeJournal(directory: string, value: Journal): void {
  const next = validate(value);
  const current = readJournal(directory);
  if (current && (current.project !== next.project || current.transactionId !== next.transactionId || current.markerRequired !== next.markerRequired || JSON.stringify(current.projectIdentity)!==JSON.stringify(next.projectIdentity) || JSON.stringify(current.manifest) !== JSON.stringify(next.manifest) || next.completed !== current.completed + 1))
    throw new JournalError("E_JOURNAL_CONFLICT", "journal já existe ou etapa não é sequencial");
  if (!current && next.completed !== 0) throw new JournalError("E_JOURNAL_CONFLICT", "journal deve iniciar na etapa zero");
  const temporary = join(directory, `journal-${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx");
  try { writeFileSync(fd, JSON.stringify(next), "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, join(directory, "journal.json"));
}
