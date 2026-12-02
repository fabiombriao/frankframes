// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { warnCleanup } from "@frankframes/engine";
import { ManifestError, parseChangeManifest, type ChangeManifest, type FileChange } from "./studio-change-manifest.ts";
import { HISTORY_LIMIT, HistorySnapshotError, HistoryStaleError, StudioHistory, type HistoryEntry } from "./studio-history.ts";
import { applyTransaction, readTransactionFile, withConsistentRead } from "./studio-transaction.ts";

const storeName = ".ff-studio-history";
const recordId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
interface HistoryIndex { version: 1; cursor: number; records: string[] }
const emptyIndex = (): HistoryIndex => ({ version: 1, cursor: 0, records: [] });

function parseIndex(raw: string): HistoryIndex {
  const parsed = JSON.parse(raw) as Partial<HistoryIndex> | null;
  if (!parsed || parsed.version !== 1 || !Number.isSafeInteger(parsed.cursor) || !Array.isArray(parsed.records) ||
      parsed.cursor! < 0 || parsed.cursor! > parsed.records.length || parsed.records.length > HISTORY_LIMIT ||
      parsed.records.some(id => typeof id !== "string" || !recordId.test(id)) ||
      new Set(parsed.records).size !== parsed.records.length) throw new HistorySnapshotError();
  return { version: 1, cursor: parsed.cursor!, records: parsed.records };
}

/** Guarda um registro por edição e publica o índice por último, no mesmo journal da composição. */
export class StudioProjectHistory {
  private readonly project: string;
  private readonly journal: string;
  private readonly directory: string;
  private readonly entryName: string;
  private index = emptyIndex();
  private indexRaw: string | null = null;
  private history = new StudioHistory();
  private notice: { code: string; message: string } | undefined;

  constructor(project: string, journal: string, entry: string) {
    this.project = project;
    this.journal = journal;
    this.entryName = basename(entry);
    const name = process.platform === "win32" ? this.entryName.toLowerCase() : this.entryName;
    this.directory = storeName + "/" + createHash("sha256").update(name).digest("hex");
    this.refresh();
  }

  private get indexPath(): string { return this.directory + "/index.json"; }
  private recordPath(id: string): string { return this.directory + "/" + id + ".json"; }

  private read(path: string): string | null {
    try { return readTransactionFile(this.project, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  private historyPath(path: unknown): string {
    if (typeof path !== "string" || (path !== this.entryName && path.split("/").some(part => part.startsWith(".")))) {
      throw new HistorySnapshotError();
    }
    return parseChangeManifest({ version: 1, changes: [{ path, before: null, after: "" }] }).changes[0]!.path;
  }

  private refresh(): void {
    withConsistentRead(this.project, this.journal, () => {
      const raw = this.read(this.indexPath);
      if (raw === this.indexRaw) return;
      try {
        const index = raw === null ? emptyIndex() : parseIndex(raw);
        const current = new Map<string, string | null>();
        const entries = index.records.map(id => {
          const record = this.read(this.recordPath(id));
          if (record === null) throw new HistorySnapshotError();
          const entry = JSON.parse(record) as HistoryEntry | null;
          if (!entry || typeof entry !== "object") throw new HistorySnapshotError();
          const paths = [entry.file, ...(Array.isArray(entry.extra) ? entry.extra.map(change => change?.file) : [])];
          for (const value of paths) {
            const path = this.historyPath(value);
            if (!current.has(path)) current.set(path, this.read(path));
          }
          return entry;
        });
        this.history = StudioHistory.restore({ version: 1, cursor: index.cursor, entries }, current);
        this.index = index;
        this.notice = undefined;
      } catch (error) {
        if (!(error instanceof HistoryStaleError || error instanceof HistorySnapshotError || error instanceof SyntaxError || error instanceof ManifestError)) throw error;
        const diagnostic = error instanceof HistoryStaleError ? error : new HistorySnapshotError();
        this.notice = { code: diagnostic.code, message: diagnostic.message };
        this.history = new StudioHistory();
        this.index = emptyIndex();
      }
      this.indexRaw = raw;
    });
  }

  state(refresh = false) {
    if (refresh) this.refresh();
    return { ...this.history.state(), ...(this.notice && { notice: this.notice }) };
  }

  private save(history: StudioHistory, index: HistoryIndex, changes: FileChange[], record?: HistoryEntry): void {
    for (const path of [storeName, this.directory]) {
      const directory = join(this.project, path);
      try { mkdirSync(directory, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new HistorySnapshotError();
    }
    const next = JSON.stringify(index);
    const transaction: FileChange[] = [];
    // Um índice inválido ou divergente pode conter histórico recuperável. Guarde
    // seus bytes antes de substituí-lo, na mesma transação da próxima edição.
    if (this.notice && this.indexRaw !== null) transaction.push({ path: this.directory + "/recovery-" + randomUUID() + ".json", before: null, after: this.indexRaw });
    transaction.push(...changes);
    if (record) transaction.push({ path: this.recordPath(index.records.at(-1)!), before: null, after: JSON.stringify(record) });
    transaction.push({ path: this.indexPath, before: this.indexRaw, after: next });
    const obsolete = this.index.records.filter(id => !index.records.includes(id));
    applyTransaction(this.project, this.journal, { version: 1, changes: transaction }, step => {
      if (step !== "committed") return;
      for (const id of obsolete) {
        const file = join(this.project, this.recordPath(id));
        try { unlinkSync(file); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnCleanup(file, error);
        }
      }
    });
    this.index = index;
    this.indexRaw = next;
    this.history = history;
    this.notice = undefined;
  }

  commit(label: string, manifest: ChangeManifest): void {
    this.refresh();
    const { changes } = parseChangeManifest(manifest);
    const history = this.history.fork();
    const records = changes.map(({ path, before, after }) => ({ file: this.historyPath(path), before, after }));
    if (records.length === 1) {
      const { file, before, after } = records[0]!;
      if (before === null || after === null) throw new HistorySnapshotError();
      history.record(label, file, before, after);
    } else history.recordMulti(label, records);
    const { cursor, entries } = history.snapshot();
    const kept = this.index.records.slice(Math.max(0, this.index.cursor - cursor + 1), this.index.cursor);
    this.save(history, { version: 1, cursor, records: [...kept, randomUUID()] }, changes, entries.at(-1)!);
  }

  /** Mesmo caminho de validação para clipe simples ou alteração que atravessa vários arquivos. */
  travel(direction: "undo" | "redo"): boolean {
    this.refresh();
    const history = this.history.fork();
    const file = history.target(direction);
    if (file === undefined) return false;
    let changes: FileChange[];
    try {
      changes = withConsistentRead(this.project, this.journal, () => {
        const multi = history.multiTargets(direction);
        if (multi) {
          const planned = history.planMulti(direction, new Map(multi.map(path => [path, this.read(path)])))!;
          history.confirmMulti(direction);
          return planned.map(({ file: path, before, after }) => ({ path, before, after }));
        }
        const before = this.read(file);
        const after = direction === "undo" ? history.undo(before ?? undefined) : history.redo(before ?? undefined);
        return [{ path: file, before, after: after! }];
      });
    } catch (error) {
      if (error instanceof HistoryStaleError) {
        this.history = new StudioHistory();
        this.index = emptyIndex();
        this.notice = { code: error.code, message: error.message };
      }
      throw error;
    }
    this.save(history, { ...this.index, cursor: this.index.cursor + (direction === "undo" ? -1 : 1) }, changes);
    return true;
  }

  edit(label: string, file: string, before: string, after: string): void {
    if (before === after) return;
    const path = relative(this.project, file).replaceAll("\\", "/");
    this.commit(label, { version: 1, changes: [{ path, before, after }] });
  }
}
