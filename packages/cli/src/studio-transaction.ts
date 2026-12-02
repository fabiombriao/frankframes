// FrankFrames — proprietário. Ver LICENSE na raiz.
import { closeSync, fsyncSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { parseChangeManifest, TransactionConflictError, type ChangeManifest, type FileChange } from "./studio-change-manifest.ts";
import { JournalError, readJournal, withJournalLock, writeJournal } from "./studio-transaction-journal.ts";

const markerName = ".ff-studio-pending-transaction.json";
interface PendingTransaction { version: 1; project: string; journal: string; transactionId: string; dev: string; ino: string }

/** Identifica uma transação pendente sem confiar em links ou numa cópia do projeto. */
export function pendingTransaction(project: string): PendingTransaction | null {
  const root=realpathSync(project),file=join(root,markerName);
  let info;
  try { info=lstatSync(file); } catch(error) { if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error; }
  if(info.isSymbolicLink()||!info.isFile()||info.nlink!==1||info.size>16384)throw new JournalError("E_TRANSACTION_PATH","identificador de transação não é arquivo regular exclusivo");
  let value: unknown;try{value=JSON.parse(readFileSync(file,"utf8"));}catch{throw new JournalError("E_JOURNAL_INVALID","identificador de transação inválido");}
  if(!value||typeof value!=="object"||Array.isArray(value))throw new JournalError("E_JOURNAL_INVALID","identificador de transação inválido");
  const item=value as Record<string,unknown>;
  if(item.version!==1||typeof item.project!=="string"||!isAbsolute(item.project)||typeof item.journal!=="string"||!isAbsolute(item.journal)||
    typeof item.transactionId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(item.transactionId)||
    typeof item.dev!=="string"||!/^\d+$/.test(item.dev)||typeof item.ino!=="string"||!/^\d+$/.test(item.ino))throw new JournalError("E_JOURNAL_INVALID","identificador de transação inválido");
  const identity=statSync(root,{bigint:true});
  if(identity.dev.toString()!==item.dev||identity.ino.toString()!==item.ino||(item.project!==root&&identity.ino===0n))
    throw new JournalError("E_JOURNAL_PROJECT","a transação pertence a outra pasta; não é possível recuperar uma cópia automaticamente");
  return item as unknown as PendingTransaction;
}

function writePending(root:string,directory:string,transactionId:string):void {
  const identity=statSync(root,{bigint:true});
  const marker:PendingTransaction={version:1,project:root,journal:realpathSync(directory),transactionId,dev:identity.dev.toString(),ino:identity.ino.toString()};
  const fd=openSync(join(root,markerName),"wx",0o600);
  try{writeFileSync(fd,JSON.stringify(marker),"utf8");fsyncSync(fd);}finally{closeSync(fd);}
}

/** Completa somente o prefixo de uma escrita interrompida, antes de qualquer publicação. */
function repairPartialPending(root:string,directory:string,transactionId:string,origin=root):void {
  const identity=statSync(root,{bigint:true});
  const expected=Buffer.from(JSON.stringify({version:1,project:origin,journal:realpathSync(directory),transactionId,dev:identity.dev.toString(),ino:identity.ino.toString()}));
  const file=join(root,markerName),info=lstatSync(file,{bigint:true});
  if(info.isSymbolicLink()||!info.isFile()||info.nlink!==1n||info.size>=BigInt(expected.length))throw new JournalError("E_JOURNAL_INVALID","identificador parcial não é seguro para recuperar");
  const actual=readFileSync(file);
  if(!actual.equals(expected.subarray(0,actual.length)))throw new JournalError("E_JOURNAL_INVALID","identificador parcial não corresponde ao journal");
  const fd=openSync(file,"r+");
  try{
    const opened=fstatSync(fd,{bigint:true});
    if(opened.dev!==info.dev||opened.ino!==info.ino||opened.nlink!==1n||opened.size!==info.size)throw new JournalError("E_JOURNAL_INVALID","identificador mudou durante a recuperação");
    let position=actual.length;while(position<expected.length){const written=writeSync(fd,expected,position,expected.length-position,position);if(written<=0)throw new JournalError("E_JOURNAL_INVALID","não foi possível completar o identificador");position+=written;}
    fsyncSync(fd);
  }finally{closeSync(fd);}
}

function target(root: string, path: string, allowHardlink = false): string {
  let current = root;
  const parts = path.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]!);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : (!stat.isFile() || (!allowHardlink && stat.nlink !== 1))))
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

/** A leitura usa as mesmas regras de caminho e tipo do alvo de uma transação. */
export function readTransactionFile(project: string, path: string): string | null {
  const change = parseChangeManifest({ version: 1, changes: [{ path, before: null, after: "" }] }).changes[0]!;
  return contents(project, change);
}
function check(root: string, changes: FileChange[], completed: number, allowPublished = false): void {
  changes.forEach((change, i) => {
    const actual = contents(root, change);
    if (i < completed ? actual !== change.after : i === completed && allowPublished ? actual !== change.before && actual !== change.after : actual !== change.before)
      throw new TransactionConflictError();
  });
}
function tempPath(change: FileChange, id: string, index: number): string {
  const parts = change.path.split("/"); parts.pop();
  return [...parts, `.ff-transaction-${id}-${index}.tmp`].join("/");
}
function cleanupInterruptedTemp(root: string, change: FileChange, id: string, index: number): void {
  const temporary = target(root, tempPath(change, id, index), true);
  let tempStat;
  try { tempStat = lstatSync(temporary); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (change.after === null) throw new TransactionConflictError();
  const actual = readFileSync(temporary);
  const expected = Buffer.from(change.after, "utf8");
  // Uma queda durante writeFile pode deixar inclusive um caractere UTF-8 incompleto.
  if (actual.length > expected.length || !actual.equals(expected.subarray(0, actual.length))) throw new TransactionConflictError();
  if (tempStat.nlink === 2) {
    if (actual.length !== expected.length) throw new TransactionConflictError();
    const destination = target(root, change.path, true);
    let destStat;
    try { destStat = lstatSync(destination); } catch { throw new TransactionConflictError(); }
    if (destStat.dev !== tempStat.dev || destStat.ino !== tempStat.ino || destStat.nlink !== 2) throw new TransactionConflictError();
  } else if (tempStat.nlink !== 1) throw new TransactionConflictError();
  unlinkSync(temporary);
}
function publish(root: string, change: FileChange, id: string, index: number, step?: (name: string, index: number) => void): void {
  const file = target(root, change.path);
  if (change.after === null) {
    if (contents(root, change) !== change.before) throw new TransactionConflictError();
    unlinkSync(file);
    return;
  }
  const temporary = target(root, tempPath(change, id, index));
  const fd = openSync(temporary, "wx");
  try {
    try { writeFileSync(fd, change.after, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
    if (change.before === null) {
      // A criação precisa ser exclusiva mesmo se outro processo criar o destino
      // entre a última conferência e a publicação.
      try { linkSync(temporary, file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new TransactionConflictError();
        throw error;
      }
      step?.("linked", index);
    } else {
      if (contents(root, change) !== change.before) throw new TransactionConflictError();
      renameSync(temporary, file);
    }
  } finally { rmSync(temporary, { force: true }); }
}
function roots(project: string, journal: string): string {
  const root = realpathSync(project);
  const journalRoot = realpathSync(journal);
  const rel = relative(root, journalRoot);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) throw new JournalError("E_TRANSACTION_PATH", "journal deve ficar fora do projeto");
  return root;
}
/** Leitura cooperativa: mantém o mesmo bloqueio da escrita e recusa journal pendente. */
export function withConsistentRead<T>(project: string, directory: string, read: () => T): T {
  roots(project, directory);
  return withJournalLock(directory, () => {
    roots(project, directory);
    if (readJournal(directory) || pendingTransaction(project)) throw new JournalError("E_JOURNAL_PENDING", "recupere a transação antes de ler o projeto");
    return read();
  });
}
/** Inicia a aplicação sob bloqueio; diretórios de destino e journal devem existir. */
export function applyTransaction(project: string, directory: string, value: unknown, step?: (name: string, index: number) => void): void {
  roots(project, directory);
  withJournalLock(directory, () => {
    const root = roots(project, directory);
    if (readJournal(directory)) throw new JournalError("E_JOURNAL_CONFLICT", "recupere o journal existente");
    if (pendingTransaction(root)) throw new JournalError("E_JOURNAL_PENDING", "recupere a transação antes de editar o projeto");
    const manifest = parseChangeManifest(value);
    if (manifest.changes.some(change=>change.path.toLowerCase()===markerName)) throw new JournalError("E_TRANSACTION_PATH", "nome reservado para identificar a transação pendente");
    for (const change of manifest.changes) if (contents(root, change) !== change.before) throw new TransactionConflictError();
    step?.("checked", 0);
    const transactionId = randomUUID();
    const identity=statSync(root,{bigint:true}),projectIdentity={dev:identity.dev.toString(),ino:identity.ino.toString()};
    writeJournal(directory, { version: 1, manifest, completed: 0, project: root, transactionId, markerRequired:true,projectIdentity });
    writePending(root,directory,transactionId);
    step?.("journal", 0);
    finish(root, directory, manifest, 0, false, transactionId, step, root, true,projectIdentity);
  });
}
/** Retoma uma transação interrompida; não sobrescreve conteúdo externo detectado. */
export function recoverTransaction(
  project: string, directory: string, step?: (name: string, index: number) => void, { allowAbsent = false, allowMoved = false } = {},
): void {
  roots(project, directory);
  withJournalLock(directory, () => {
    const root = roots(project, directory);
    const journal = readJournal(directory);
    let marker:PendingTransaction|null;
    try { marker=pendingTransaction(root); }
    catch(error){
      const identity=statSync(root,{bigint:true}),expected=journal?.projectIdentity;
      if(!(error instanceof JournalError)||error.code!=="E_JOURNAL_INVALID"||!journal?.markerRequired||journal.completed!==0||(journal.project!==root&&!allowMoved)||
         !journal.transactionId||!expected||identity.ino===0n||identity.dev.toString()!==expected.dev||identity.ino.toString()!==expected.ino)throw error;
      check(root,journal.manifest.changes,0);
      repairPartialPending(root,directory,journal.transactionId,journal.project);marker=pendingTransaction(root);
    }
    if (!journal) {
      if (allowAbsent && !marker) return;
      throw new JournalError("E_JOURNAL_MISSING", "não há transação para recuperar");
    }
    if (marker && (marker.project!==journal.project||marker.journal!==realpathSync(directory)||marker.transactionId!==journal.transactionId||
        (journal.projectIdentity && (marker.dev!==journal.projectIdentity.dev||marker.ino!==journal.projectIdentity.ino))))
      throw new JournalError("E_JOURNAL_PROJECT","identificador não corresponde ao journal");
    if(journal.markerRequired && !marker && journal.completed<journal.manifest.changes.length){
      const identity=statSync(root,{bigint:true}),expected=journal.projectIdentity;
      if(journal.project!==root||!expected||identity.ino===0n||identity.dev.toString()!==expected.dev||identity.ino.toString()!==expected.ino||!journal.transactionId)
        throw new JournalError("E_JOURNAL_PROJECT","identificador do projeto ausente; preserve o journal e a pasta original para recuperação");
      writePending(root,directory,journal.transactionId);marker=pendingTransaction(root);
    }
    if (journal.project !== root && (!allowMoved || !marker)) throw new JournalError("E_JOURNAL_PROJECT", "journal pertence a outro projeto");
    finish(root, directory, journal.manifest, journal.completed, true, journal.transactionId, step, journal.project, journal.markerRequired===true,journal.projectIdentity);
  });
}
function finish(root: string, directory: string, manifest: ChangeManifest, completed: number, recovering: boolean, transactionId: string | undefined, step?: (name: string, index: number) => void, journalProject = root, markerRequired = false,projectIdentity?: {dev:string;ino:string}): void {
  const verifyMarker=(allowMissing=false)=>{
    const marker=pendingTransaction(root);
    if(!marker){if(markerRequired&&!allowMissing)throw new JournalError("E_JOURNAL_PROJECT","identificador da transação desapareceu durante a publicação");return null;}
    if(marker.transactionId!==transactionId||marker.project!==journalProject||marker.journal!==realpathSync(directory)||
       (projectIdentity&&(marker.dev!==projectIdentity.dev||marker.ino!==projectIdentity.ino)))throw new JournalError("E_JOURNAL_PROJECT","identificador não corresponde ao journal");
    return marker;
  };
  for (let i = completed; i < manifest.changes.length; i++) {
    verifyMarker();
    if (recovering && i === completed && transactionId) cleanupInterruptedTemp(root, manifest.changes[i]!, transactionId, i);
    check(root, manifest.changes, i, recovering && i === completed);
    const change = manifest.changes[i]!;
    const actual = contents(root, change);
    if (actual === change.before) { step?.("before-publish", i); verifyMarker(); publish(root, change, transactionId ?? randomUUID(), i, step); }
    else if (!(recovering && i === completed && actual === change.after)) throw new TransactionConflictError();
    step?.("published", i);
    verifyMarker();
    writeJournal(directory, { version: 1, manifest, completed: i + 1, project: journalProject, ...(transactionId ? { transactionId } : {}), ...(markerRequired ? {markerRequired:true} : {}), ...(projectIdentity?{projectIdentity}: {}) });
    step?.("advanced", i);
  }
  check(root, manifest.changes, manifest.changes.length);
  step?.("complete", manifest.changes.length);
  const marker=verifyMarker(recovering&&completed===manifest.changes.length);
  if(marker){
    unlinkSync(join(root,markerName));
  }
  unlinkSync(join(directory, "journal.json"));
  step?.("committed", manifest.changes.length);
}
