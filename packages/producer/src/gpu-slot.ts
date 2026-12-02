// FrankFrames — proprietário. Ver LICENSE na raiz.
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const context = new AsyncLocalStorage<{ active: boolean }>();
let renderTail: Promise<void> = Promise.resolve();
let queuedWork = 0;

/** Identidade opaca da reserva atual, somente enquanto permanecer ativa. */
export function currentVideoGpuLease(): object | undefined {
  const lease = context.getStore();
  return lease?.active ? lease : undefined;
}

/** Serializa trabalhos que compartilham a mesma reserva reentrante no processo. */
export async function withExclusiveVideoWork<T>(task: (waited: boolean) => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const waited = queuedWork > 0;
  queuedWork++;
  const previous = renderTail;
  const { promise: finished, resolve } = Promise.withResolvers<void>();
  renderTail = previous.then(() => finished);
  try {
    if (signal) {
      await new Promise<void>((done, reject) => {
        const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) return abort();
        previous.then(() => { signal.removeEventListener("abort", abort); done(); });
      });
    } else await previous;
    signal?.throwIfAborted();
    return await task(waited);
  } finally { queuedWork--; resolve(); }
}

/** Vaga cooperativa por usuário; operações aninhadas compartilham a vaga já adquirida. */
export async function withVideoGpuSlot<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (context.getStore()?.active) return task();
  const directory = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR ?? join(homedir(), ".frankframes", "studio-resources");
  await mkdir(directory, { recursive: true });
  signal?.throwIfAborted();
  const database = new DatabaseSync(join(directory, "gpu-slot.sqlite"));
  const lease = { active: false };
  try {
    database.exec("PRAGMA busy_timeout = 0");
    for (;;) {
      signal?.throwIfAborted();
      try { database.exec("BEGIN IMMEDIATE"); break; }
      catch (error) {
        const code = (error as { errcode?: number }).errcode;
        if (code === undefined || ((code & 0xff) !== 5 && (code & 0xff) !== 6)) throw error;
      }
      try { await delay(100, undefined, signal ? { signal } : undefined); }
      catch (error) { signal?.throwIfAborted(); throw error; }
    }
    signal?.throwIfAborted();
    lease.active = true;
    return await context.run(lease, task);
  } finally {
    lease.active = false;
    database.close();
  }
}
