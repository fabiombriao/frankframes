// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Conteúdo ausente é representado por null, distinto de um arquivo vazio. */
export interface FileChange { path: string; before: string | null; after: string | null }
export interface ChangeManifest { version: 1; changes: FileChange[] }

export class ManifestError extends Error {
  readonly code = "E_TRANSACTION_MANIFEST";
  constructor() { super("manifesto de transação inválido"); }
}
export class TransactionConflictError extends Error {
  readonly code = "E_TRANSACTION_CONFLICT";
  constructor() { super("um arquivo da transação mudou; verifique o journal antes de continuar"); }
}

/** Valida e copia o manifesto, inclusive ao recuperá-lo de dados não confiáveis. */
export function parseChangeManifest(value: unknown): ChangeManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ManifestError();
  const data = value as Record<string, unknown>;
  if (data.version !== 1 || !Array.isArray(data.changes) || data.changes.length === 0) throw new ManifestError();
  const paths = new Set<string>();
  const changes: FileChange[] = [];
  for (const item of data.changes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new ManifestError();
    const change = item as Record<string, unknown>;
    if (typeof change.path !== "string" || !isPortablePath(change.path) || paths.has(change.path.toLowerCase()) ||
        !(change.before === null || typeof change.before === "string") ||
        !(change.after === null || typeof change.after === "string") || change.before === change.after) throw new ManifestError();
    paths.add(change.path.toLowerCase());
    changes.push({ path: change.path, before: change.before, after: change.after });
  }
  return { version: 1, changes };
}

/** Caminhos relativos canônicos, interpretados igualmente no Windows e no Linux. */
function isPortablePath(path: string): boolean {
  return path.length > 0 && !path.includes("\\") && !path.includes("\0") &&
    path.split("/").every(part => part !== "" && part !== "." && part !== ".." &&
      !/[<>:"|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

/** Prepara undo ou redo somente depois de conferir todos os arquivos; não faz I/O. */
export function planManifestChanges(manifest: unknown, current: ReadonlyMap<string, string>, direction: "undo" | "redo"): FileChange[] {
  if (direction !== "undo" && direction !== "redo") throw new ManifestError();
  const { changes } = parseChangeManifest(manifest);
  const planned = changes.map(({ path, before, after }) => direction === "undo"
    ? { path, before: after, after: before } : { path, before, after });
  for (const change of planned) {
    const actual = current.has(change.path) ? current.get(change.path) : null;
    if (actual !== change.before) throw new TransactionConflictError();
  }
  return planned;
}
