// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Teto de passos guardados; o mais antigo sai primeiro. */
export const HISTORY_LIMIT = 200;

export interface HistoryEntry {
  label: string;
  /** Arquivo escrito: a entrada ou uma sub-composição (legendas). */
  file: string;
  before: string;
  after: string;
  extra?: Array<{ file: string; before: string | null; after: string | null }>;
}

export interface HistorySnapshot { version: 1; cursor: number; entries: HistoryEntry[] }

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  /** Rótulo do passo que o próximo desfazer reverte. */
  undo: string | null;
  redo: string | null;
}

/** Histórico inválido: o arquivo mudou fora do Studio depois da última escrita. */
export class HistoryStaleError extends Error {
  readonly code = "E_HISTORY_STALE";

  constructor() {
    super("o arquivo mudou fora do Studio; o histórico foi descartado para não sobrescrever essa mudança");
    this.name = "HistoryStaleError";
  }
}

/** Snapshot inválido ou incompatível; nunca inclui conteúdo do projeto na mensagem. */
export class HistorySnapshotError extends Error {
  readonly code = "E_HISTORY_SNAPSHOT";
  constructor() {
    super("snapshot de histórico inválido ou incompatível");
    this.name = "HistorySnapshotError";
  }
}

/**
 * Pilha de versões completas dos arquivos escritos. Guardar o texto inteiro custa memória,
 * mas torna desfazer exato e independente do tipo de edição.
 */
export class StudioHistory {
  private entries: HistoryEntry[] = [];
  /** Quantos passos estão aplicados; `entries.slice(cursor)` é o que dá para refazer. */
  private cursor = 0;

  /** Representação independente da instância; contém dados privados do projeto. */
  snapshot(): HistorySnapshot {
    return { version: 1, cursor: this.cursor, entries: this.entries.map((entry) => ({ ...entry, ...(entry.extra ? { extra: entry.extra.map(change => ({ ...change })) } : {}) })) };
  }

  /** Restaura apenas estado confirmado, sem executar ou gravar qualquer transação. */
  static restore(snapshot: unknown, current: ReadonlyMap<string, string | null>): StudioHistory {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new HistorySnapshotError();
    const data = snapshot as Record<string, unknown>;
    if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > HISTORY_LIMIT ||
        !Number.isInteger(data.cursor) || (data.cursor as number) < 0 || (data.cursor as number) > data.entries.length) throw new HistorySnapshotError();
    const entries: HistoryEntry[] = [];
    const chain = new Map<string, string | null>();
    for (const value of data.entries) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new HistorySnapshotError();
      const entry = value as Record<string, unknown>;
      if (typeof entry.label !== "string" || typeof entry.file !== "string" || !entry.file ||
          typeof entry.before !== "string" || typeof entry.after !== "string") throw new HistorySnapshotError();
      if (entry.extra !== undefined) {
        if (!Array.isArray(entry.extra) || entry.extra.length < 2) throw new HistorySnapshotError();
        const extra: NonNullable<HistoryEntry["extra"]> = [];
        for (const value of entry.extra) {
          if (!value || typeof value !== "object" || Array.isArray(value)) throw new HistorySnapshotError();
          const change = value as Record<string, unknown>;
          if (typeof change.file !== "string" || !change.file || extra.some(item => item.file === change.file) ||
              !(change.before === null || typeof change.before === "string") || !(change.after === null || typeof change.after === "string") || change.before === change.after) throw new HistorySnapshotError();
          extra.push({ file: change.file, before: change.before as string | null, after: change.after as string | null });
        }
        if (extra[0]!.file !== entry.file || entry.before !== "" || entry.after !== "") throw new HistorySnapshotError();
        for (const change of extra) {
          if (chain.has(change.file) && chain.get(change.file) !== change.before) throw new HistorySnapshotError();
          chain.set(change.file, change.after);
        }
        entries.push({ label: entry.label, file: entry.file, before: entry.before, after: entry.after, extra });
      } else {
        if (chain.has(entry.file) && chain.get(entry.file) !== entry.before) throw new HistorySnapshotError();
        chain.set(entry.file, entry.after);
        entries.push({ label: entry.label, file: entry.file, before: entry.before, after: entry.after });
      }
    }
    const history = new StudioHistory();
    history.entries = entries;
    history.cursor = data.cursor as number;
    for (const file of chain.keys()) {
      if (!current.has(file) || current.get(file) !== history.expectedMulti(file)) throw new HistoryStaleError();
    }
    return history;
  }

  /** Os registros são imutáveis dentro da pilha. Preparar uma edição não altera a pilha ativa. */
  fork(): StudioHistory {
    const staged = new StudioHistory();
    staged.entries = this.entries.slice();
    staged.cursor = this.cursor;
    return staged;
  }

  /** Registra uma escrita. Mudança externa anterior zera o histórico em vez de encadear errado. */
  record(label: string, file: string, before: string, after: string): void {
    const expected = this.expectedMulti(file);
    if (expected !== undefined && expected !== before) this.clear();
    this.entries = this.entries.slice(0, this.cursor);
    this.entries.push({ label, file, before, after });
    if (this.entries.length > HISTORY_LIMIT) this.entries.shift();
    this.cursor = this.entries.length;
  }

  /** Registra uma operação que cria, altera ou remove vários arquivos juntos. */
  recordMulti(label: string, changes: Array<{ file: string; before: string | null; after: string | null }>): void {
    if (changes.length < 2 || new Set(changes.map(change => change.file)).size !== changes.length ||
        changes.some(change => !change.file || change.before === change.after)) throw new HistorySnapshotError();
    for (const change of changes) {
      const expected = this.expectedMulti(change.file);
      if (expected !== undefined && expected !== change.before) { this.clear(); break; }
    }
    this.entries = this.entries.slice(0, this.cursor);
    // A primeira alteração também fica em extra: os campos legados não são usados neste passo.
    this.entries.push({ label, file: changes[0]!.file, before: "", after: "", extra: changes.map(change => ({ ...change })) });
    if (this.entries.length > HISTORY_LIMIT) this.entries.shift();
    this.cursor = this.entries.length;
  }

  private expectedMulti(file: string): string | null | undefined {
    for (let i = this.cursor - 1; i >= 0; i--) {
      const entry = this.entries[i]!;
      const change = entry.extra?.find(item => item.file === file);
      if (change) return change.after;
      if (!entry.extra && entry.file === file) return entry.after;
    }
    for (const entry of this.entries) {
      const change = entry.extra?.find(item => item.file === file);
      if (change) return change.before;
      if (!entry.extra && entry.file === file) return entry.before;
    }
    return undefined;
  }

  /** Planeja sem mover o cursor; confirmação só ocorre após a gravação integral. */
  multiTargets(direction: "undo" | "redo"): string[] | undefined {
    const entry = this.entries[direction === "undo" ? this.cursor - 1 : this.cursor];
    return entry?.extra?.map(change => change.file);
  }

  planMulti(direction: "undo" | "redo", current: ReadonlyMap<string, string | null>): Array<{ file: string; before: string | null; after: string | null }> | undefined {
    const entry = this.entries[direction === "undo" ? this.cursor - 1 : this.cursor];
    if (!entry?.extra) return undefined;
    const changes = entry.extra.map(change => direction === "undo" ? { file: change.file, before: change.after, after: change.before } : { ...change });
    if (changes.some(change => !current.has(change.file) || current.get(change.file) !== change.before)) {
      this.clear();
      throw new HistoryStaleError();
    }
    return changes;
  }

  confirmMulti(direction: "undo" | "redo"): void {
    const entry = this.entries[direction === "undo" ? this.cursor - 1 : this.cursor];
    if (!entry?.extra) throw new HistorySnapshotError();
    this.cursor += direction === "undo" ? -1 : 1;
  }

  /** Arquivo que o próximo desfazer/refazer grava; `undefined` sem passo nessa direção. */
  target(direction: "undo" | "redo"): string | undefined {
    return this.entries[direction === "undo" ? this.cursor - 1 : this.cursor]?.file;
  }

  /** Devolve o conteúdo a gravar para desfazer; `current` é o que está no disco em `target("undo")`. */
  undo(current: string | undefined): string | undefined {
    if (this.cursor === 0) return undefined;
    const entry = this.entries[this.cursor - 1]!;
    if (entry.extra) throw new HistorySnapshotError();
    this.assertFresh(entry.file, current);
    this.cursor -= 1;
    return entry.before;
  }

  /** Como `undo`, com `current` lido de `target("redo")`; `undefined` = o arquivo sumiu. */
  redo(current: string | undefined): string | undefined {
    if (this.cursor >= this.entries.length) return undefined;
    const entry = this.entries[this.cursor]!;
    if (entry.extra) throw new HistorySnapshotError();
    this.assertFresh(entry.file, current);
    this.cursor += 1;
    return entry.after;
  }

  /** Volta o cursor quando a escrita do desfazer/refazer falhou. */
  revert(direction: "undo" | "redo"): void {
    this.cursor += direction === "undo" ? 1 : -1;
  }

  clear(): void {
    this.entries = [];
    this.cursor = 0;
  }

  state(): HistoryState {
    const canUndo = this.cursor > 0;
    const canRedo = this.cursor < this.entries.length;
    return {
      canUndo,
      canRedo,
      undo: canUndo ? this.entries[this.cursor - 1]!.label : null,
      redo: canRedo ? this.entries[this.cursor]!.label : null,
    };
  }

  private assertFresh(file: string, current: string | undefined): void {
    if (current !== this.expectedMulti(file)) {
      this.clear();
      throw new HistoryStaleError();
    }
  }
}
