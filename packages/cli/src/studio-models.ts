// FrankFrames — proprietário. Ver LICENSE na raiz.
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

const ids = ['base', 'small', 'medium', 'large-v3'] as const;
export type ModelId = typeof ids[number];
export function isModelId(value: unknown): value is ModelId { return typeof value === 'string' && (ids as readonly string[]).includes(value); }
const contained = (root: string, path: string) => { const r = relative(root, path); return r !== '' && r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r); };

/** Resolve somente snapshots completos do cache local; nunca consulta a rede. */
export async function resolveCachedModel(id: ModelId, hub = join(homedir(), '.cache', 'huggingface', 'hub')): Promise<string | undefined> {
  if (!isModelId(id)) return undefined;
  try {
    const hubRoot = await realpath(hub);
    const repo = await realpath(join(hub, `models--Systran--faster-whisper-${id}`));
    if (!contained(hubRoot, repo)) return undefined;
    const ref = await realpath(join(repo, 'refs', 'main'));
    if (!contained(repo, ref) || !(await stat(ref)).isFile()) return undefined;
    const hash = (await readFile(ref, 'utf8')).trim();
    if (!/^[a-f0-9]{40}$/.test(hash)) return undefined;
    const snapshots = await realpath(join(repo, 'snapshots'));
    if (!contained(repo, snapshots)) return undefined;
    const snapshot = await realpath(join(snapshots, hash));
    if (!contained(snapshots, snapshot) || !(await stat(snapshot)).isDirectory()) return undefined;
    for (const name of ['model.bin', 'config.json', 'tokenizer.json']) {
      const file = await realpath(join(snapshot, name));
      if (!contained(repo, file) || !(await stat(file)).isFile()) return undefined;
    }
    let vocabulary = false;
    for (const name of ['vocabulary.json', 'vocabulary.txt']) {
      const candidate = join(snapshot, name);
      try {
        await lstat(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const file = await realpath(candidate);
      if (!contained(repo, file) || !(await stat(file)).isFile()) return undefined;
      vocabulary = true;
    }
    if (!vocabulary) return undefined;
    return snapshot;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw error;
  }
}
export async function discoverCachedModels(hub?: string) {
  return Promise.all(ids.map(async id => ({ id, name: `Faster Whisper ${id}`, available: !!await resolveCachedModel(id, hub) })));
}
