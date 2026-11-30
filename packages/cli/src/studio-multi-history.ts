// FrankFrames — proprietário. Ver LICENSE na raiz.
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseChangeManifest, type ChangeManifest } from "./studio-change-manifest.ts";
import { StudioHistory } from "./studio-history.ts";
import { applyTransaction, withConsistentRead } from "./studio-transaction.ts";

/** Coordena histórico em memória e transações; histórico usa caminhos absolutos. */
export class StudioMultiHistory {
  private readonly project: string;
  private readonly journal: string;
  private readonly history: StudioHistory;
  constructor(project: string, journal: string, history: StudioHistory) {
    this.project = resolve(project); this.journal = journal; this.history = history;
  }

  commit(label: string, value: ChangeManifest): void {
    const manifest = parseChangeManifest(value);
    if (manifest.changes.length < 2) throw new Error("operação precisa de múltiplos arquivos");
    applyTransaction(this.project, this.journal, manifest);
    this.history.recordMulti(label, manifest.changes.map(({ path, before, after }) => ({ file: join(this.project, path), before, after })));
  }

  travel(direction: "undo" | "redo"): boolean {
    const files = this.history.multiTargets(direction);
    if (!files) return false;
    // Revalida caminhos do histórico antes de fazer qualquer leitura.
    const pathCheck = parseChangeManifest({ version: 1, changes: files.map(file => ({ path: relative(this.project, file).replaceAll("\\", "/"), before: null, after: "" })) });
    const current = withConsistentRead(this.project, this.journal, () => new Map(pathCheck.changes.map(({ path }) => {
      const file = join(this.project, path);
      try { return [file, readFileSync(file, "utf8")] as const; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return [file, null] as const; throw error; }
    })));
    const changes = this.history.planMulti(direction, current);
    if (!changes) return false;
    const manifest = parseChangeManifest({ version: 1, changes: changes.map(({ file, before, after }) => ({ path: relative(this.project, file).replaceAll("\\", "/"), before, after })) });
    applyTransaction(this.project, this.journal, manifest);
    this.history.confirmMulti(direction);
    return true;
  }
}
