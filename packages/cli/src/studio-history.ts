// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Teto de passos guardados; o mais antigo sai primeiro. */
export const HISTORY_LIMIT = 200;

interface Entry {
  label: string;
  /** Arquivo escrito: a entrada ou uma sub-composição (legendas). */
  file: string;
  before: string;
  after: string;
}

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
  private entries: Entry[] = [];
  /** Quantos passos estão aplicados; `entries.slice(cursor)` é o que dá para refazer. */
  private cursor = 0;

  /** Representação independente da instância; contém dados privados do projeto. */
  snapshot(): unknown {
    return { version: 1, cursor: this.cursor, entries: this.entries.map((entry) => ({ ...entry })) };
  }

  /** Restaura apenas estado confirmado, sem executar ou gravar qualquer transação. */
  static restore(snapshot: unknown, current: ReadonlyMap<string, string>): StudioHistory {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new HistorySnapshotError();
    const data = snapshot as Record<string, unknown>;
    if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > HISTORY_LIMIT ||
        !Number.isInteger(data.cursor) || (data.cursor as number) < 0 || (data.cursor as number) > data.entries.length) throw new HistorySnapshotError();
    const entries: Entry[] = [];
    const chain = new Map<string, string>();
    for (const value of data.entries) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new HistorySnapshotError();
      const entry = value as Record<string, unknown>;
      if (typeof entry.label !== "string" || typeof entry.file !== "string" || !entry.file ||
          typeof entry.before !== "string" || typeof entry.after !== "string") throw new HistorySnapshotError();
      if (chain.has(entry.file) && chain.get(entry.file) !== entry.before) throw new HistorySnapshotError();
      chain.set(entry.file, entry.after);
      entries.push({ label: entry.label, file: entry.file, before: entry.before, after: entry.after });
    }
    const history = new StudioHistory();
    history.entries = entries;
    history.cursor = data.cursor as number;
    for (const file of chain.keys()) {
      if (!current.has(file) || current.get(file) !== history.expected(file)) throw new HistoryStaleError();
    }
    return history;
  }

  /** Conteúdo que o Studio espera no disco para `file`, ou `undefined` sem passo desse arquivo. */
  private expected(file: string): string | undefined {
    for (let i = this.cursor - 1; i >= 0; i--) if (this.entries[i]!.file === file) return this.entries[i]!.after;
    return this.entries.find((entry) => entry.file === file)?.before;
  }

  /** Registra uma escrita. Mudança externa anterior zera o histórico em vez de encadear errado. */
  record(label: string, file: string, before: string, after: string): void {
    const expected = this.expected(file);
    if (expected !== undefined && expected !== before) this.clear();
    this.entries = this.entries.slice(0, this.cursor);
    this.entries.push({ label, file, before, after });
    if (this.entries.length > HISTORY_LIMIT) this.entries.shift();
    this.cursor = this.entries.length;
  }

  /** Arquivo que o próximo desfazer/refazer grava; `undefined` sem passo nessa direção. */
  target(direction: "undo" | "redo"): string | undefined {
    return this.entries[direction === "undo" ? this.cursor - 1 : this.cursor]?.file;
  }

  /** Devolve o conteúdo a gravar para desfazer; `current` é o que está no disco em `target("undo")`. */
  undo(current: string | undefined): string | undefined {
    if (this.cursor === 0) return undefined;
    const entry = this.entries[this.cursor - 1]!;
    this.assertFresh(entry.file, current);
    this.cursor -= 1;
    return entry.before;
  }

  /** Como `undo`, com `current` lido de `target("redo")`; `undefined` = o arquivo sumiu. */
  redo(current: string | undefined): string | undefined {
    if (this.cursor >= this.entries.length) return undefined;
    const entry = this.entries[this.cursor]!;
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
    if (current !== this.expected(file)) {
      this.clear();
      throw new HistoryStaleError();
    }
  }
}
