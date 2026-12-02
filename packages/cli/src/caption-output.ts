// FrankFrames — proprietário. Ver LICENSE na raiz.
import { randomUUID } from 'node:crypto';
import { lstat, open, realpath, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function assertCaptionOutputDistinct(input: string, output: string): Promise<void> {
  const source = await stat(input, { bigint: true });
  try {
    if ((await lstat(output)).isSymbolicLink()) throw new Error('E_CAPTIONS: a saída não pode ser um link simbólico');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  let target;
  try { target = await stat(output, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const [sourcePath, targetPath] = await Promise.all([realpath(input), realpath(output)]);
  const normalize = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
  if (normalize(sourcePath) === normalize(targetPath) || (source.ino !== 0n && source.ino === target.ino && source.dev === target.dev))
    throw new Error('E_CAPTIONS: a saída não pode ser a mesma mídia de entrada');
}

export async function publishCaption(input: string, output: string, html: string,
  options: { signal?: AbortSignal; beforePublish?: () => Promise<void> } = {}): Promise<void> {
  options.signal?.throwIfAborted();
  const temporary = join(dirname(output), `.frankframes-caption-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx');
  let owned = true;
  try {
    try { await handle.writeFile(html, 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
    options.signal?.throwIfAborted();
    await assertCaptionOutputDistinct(input, output);
    await options.beforePublish?.();
    options.signal?.throwIfAborted();
    await rename(temporary, output);
    owned = false;
  } finally {
    if (owned) try { await unlink(temporary); }
    catch (error) { process.stderr.write(`[frankframes] não consegui remover ${temporary}: ${error instanceof Error ? error.message : String(error)}\n`); }
  }
}
