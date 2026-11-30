// FrankFrames — proprietário. Ver LICENSE na raiz.
import { DatabaseSync } from "node:sqlite";
import { lstatSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { loadComposition } from "@frankframes/contract";
import type { StudioServer } from "./studio-server.ts";

const sizes = { "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080] } as const;
const recentLimit = 20;
export class StudioProjectError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function localPath(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value.trim()) || value.includes("\0")) {
    throw new StudioProjectError(400, "E_PROJECT_PATH", "Informe o caminho completo da pasta ou do HTML do projeto.");
  }
  return resolve(value.trim());
}

function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === "ENOENT"; }

export async function resolveStudioProject(value: unknown): Promise<string> {
  let file = localPath(value);
  try {
    if ((await stat(file)).isDirectory()) file = join(file, "index.html");
    file = await realpath(file);
    if (!/^\.html?$/i.test(extname(file)) || !(await stat(file)).isFile() || !loadComposition(await readFile(file, "utf8")).ok) {
      throw new StudioProjectError(400, "E_PROJECT_INVALID", "Escolha um HTML com uma composição válida do FrankFrames.");
    }
    return file;
  } catch (error) {
    if (missing(error)) throw new StudioProjectError(404, "E_PROJECT_MISSING", "Projeto não encontrado. Informe o caminho atual.");
    throw error;
  }
}

export async function createStudioProject(value: unknown, format: unknown): Promise<string> {
  const target = localPath(value);
  if (typeof format !== "string" || !Object.hasOwn(sizes, format)) {
    throw new StudioProjectError(400, "E_PROJECT_INVALID", "Escolha um dos três formatos do Studio.");
  }
  let folder: string;
  try {
    const parent = await realpath(dirname(target));
    folder = join(parent, basename(target));
    await mkdir(folder);
  } catch (error) {
    if (missing(error)) throw new StudioProjectError(404, "E_PROJECT_MISSING", "A pasta acima do novo projeto não existe.");
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new StudioProjectError(409, "E_PROJECT_EXISTS", "Já existe uma pasta ou arquivo nesse caminho.");
    }
    throw error;
  }
  const [width, height] = sizes[format as keyof typeof sizes];
  const entry = join(folder, "index.html");
  const html = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>FrankFrames</title></head>
<body style="margin:0;background:#000;color:#fff">
  <main data-root="true" data-composition-id="projeto" data-width="${width}" data-height="${height}" data-fps="30" data-ff-empty-preview="true"></main>
</body>
</html>
`;
  await mkdir(join(folder, "assets"));
  await writeFile(entry, html, { flag: "wx", flush: true });
  return entry;
}

export class StudioProjects {
  private readonly root: string;
  private readonly sessions = new Map<string, Promise<StudioServer>>();
  private closing = false;

  constructor(root: string) { this.root = root; }

  private async recentDb<T>(work: (db: DatabaseSync) => T): Promise<T> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(this.root, "recent.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout = 2000; CREATE TABLE IF NOT EXISTS recent (entry TEXT PRIMARY KEY, visited INTEGER NOT NULL)");
      return work(db);
    } finally { db.close(); }
  }

  async remember(entry: string): Promise<void> {
    await this.recentDb(db => {
      db.prepare("INSERT INTO recent VALUES (?, ?) ON CONFLICT(entry) DO UPDATE SET visited=excluded.visited").run(entry, Date.now());
      db.prepare("DELETE FROM recent WHERE entry IN (SELECT entry FROM recent ORDER BY visited DESC, entry LIMIT -1 OFFSET ?)").run(recentLimit);
    });
  }

  async recent(): Promise<Array<{ entry: string; available: boolean }>> {
    return this.recentDb(db => db.prepare("SELECT entry FROM recent ORDER BY visited DESC, entry").all().map(row => {
      const entry = String(row.entry);
      try { return { entry, available: lstatSync(entry).isFile() }; }
      catch (error) { if (missing(error)) return { entry, available: false }; throw error; }
    }));
  }

  attach(entry: string, studio: StudioServer): void {
    this.sessions.set(entry, Promise.resolve(studio));
  }

  async open(entry: string, start: () => Promise<StudioServer>): Promise<StudioServer> {
    if (this.closing) throw new StudioProjectError(409, "E_PROJECT_CLOSING", "O Studio está encerrando.");
    let session = this.sessions.get(entry);
    if (!session) {
      session = start();
      this.sessions.set(entry, session);
    }
    let studio: StudioServer;
    try { studio = await session; }
    catch (error) {
      if (this.sessions.get(entry) === session) this.sessions.delete(entry);
      throw error;
    }
    await this.remember(entry);
    return studio;
  }

  async close(root: string): Promise<void> {
    this.closing = true;
    const opened = await Promise.allSettled([...this.sessions].filter(([entry]) => entry !== root).map(([, session]) => session));
    await Promise.all(opened.flatMap(session => session.status === "fulfilled" ? [session.value.close()] : []));
    this.sessions.clear();
  }
}
