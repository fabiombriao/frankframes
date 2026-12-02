// FrankFrames — proprietário. Ver LICENSE na raiz.
import { lstat, realpath, stat } from "node:fs/promises";
import type { ProxyResult } from "@frankframes/producer";
import { ProxyError } from "@frankframes/producer";
import { withStudioGpuSlot } from "./studio-gpu-slot.ts";

type ActiveProxy = ProxyResult & { stamp: string };

export async function studioVideoStamp(file: string): Promise<string | undefined> {
  try {
    const actual = await realpath(file);
    const info = await stat(actual, { bigint: true });
    if (info.isFile()) return [actual, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("|");
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  return undefined;
}

export class StudioProxies {
  #active = new Map<string, ActiveProxy>();
  #generating = new Set<string>();

  async get(file: string): Promise<ProxyResult | undefined> {
    const active = this.#active.get(file);
    if (!active) return undefined;
    const cached = await lstat(active.file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const unchanged = active.stamp === await studioVideoStamp(file);
    if (this.#active.get(file) !== active) return undefined;
    if (unchanged && cached?.isFile()) return active;
    this.#active.delete(file);
    return undefined;
  }

  async snapshot(): Promise<Map<string, ProxyResult>> {
    const current = new Map<string, ProxyResult>();
    await Promise.all([...this.#active.keys()].map(async file => {
      const proxy = await this.get(file);
      if (proxy) current.set(file, proxy);
    }));
    return current;
  }

  async enable(file: string, generate: (verifySource: () => Promise<void>) => Promise<ProxyResult>, signal: AbortSignal): Promise<ProxyResult> {
    if (this.#generating.has(file)) throw new ProxyError("E_STUDIO_PROXY_BUSY", "Já existe uma geração para este vídeo.", "Aguarde a geração ou cancele no Studio que a solicitou.");
    this.#generating.add(file);
    try {
      const sourceStamp = await studioVideoStamp(file);
      if (sourceStamp === undefined) throw new ProxyError("E_PROXY_SOURCE", "Arquivo de vídeo ausente.", "Atualize a Biblioteca.");
      signal.throwIfAborted();
      const verifySource = async () => {
        signal.throwIfAborted();
        const current = await studioVideoStamp(file);
        signal.throwIfAborted();
        if (current !== sourceStamp) throw new ProxyError("E_PROXY_CHANGED", "O vídeo foi substituído durante a espera ou geração.", "Atualize a Biblioteca e gere de novo.");
      };
      const result = await generate(verifySource);
      await verifySource();
      this.#active.set(file, { ...result, stamp: sourceStamp });
      return result;
    } finally { this.#generating.delete(file); }
  }

  disable(file: string): void {
    if (this.#generating.has(file)) throw new ProxyError("E_STUDIO_PROXY_BUSY", "Já existe uma geração para este vídeo.", "Aguarde a geração ou cancele no Studio que a solicitou.");
    this.#active.delete(file);
  }
}

// Os projetos abertos no mesmo processo compartilham a capacidade para proxies.
let activeProxy: { abort: AbortController; done: Promise<void> } | undefined;
let primaryJobs = 0;
let primaryTail: Promise<void> = Promise.resolve();
const slotWaiters = new Set<() => void>();

function releaseSlot(): void {
  if (primaryJobs || activeProxy) return;
  for (const ready of slotWaiters) ready();
}

async function waitForSlot(signal: AbortSignal): Promise<void> {
  while (primaryJobs || activeProxy) {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        slotWaiters.delete(ready);
      };
      const ready = () => { cleanup(); resolve(); };
      const abort = () => { cleanup(); reject(signal.reason); };
      slotWaiters.add(ready);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}

export async function runStudioProxy<T>(signal: AbortSignal, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  if (primaryJobs || activeProxy) throw new ProxyError("E_STUDIO_PROXY_BUSY", "A geração de proxies está ocupada.", "Tente novamente após terminar a geração, exportação ou análise em andamento.");
  const abort = new AbortController();
  const combined = AbortSignal.any([signal, abort.signal]);
  const { promise: done, resolve } = Promise.withResolvers<void>();
  activeProxy = { abort, done };
  try {
    return await withStudioGpuSlot(() => task(combined), combined);
  } catch (error) {
    if (abort.signal.aborted && !signal.aborted) throw new ProxyError("E_STUDIO_PROXY_PREEMPTED", "A geração de proxy foi interrompida para liberar a GPU.", "Gere o proxy novamente depois da exportação ou análise.");
    throw error;
  } finally {
    activeProxy = undefined;
    resolve();
    releaseSlot();
  }
}

/** A timeline espera quando ocupada e retoma após uma preempção, mantendo os hits fora da fila. */
export async function runStudioPreviewExtraction<T>(task: (signal: AbortSignal) => Promise<T>, signal = new AbortController().signal): Promise<T> {
  for (;;) {
    await waitForSlot(signal);
    try { return await runStudioProxy(signal, task); }
    catch (error) {
      if (!(error instanceof ProxyError) || !["E_STUDIO_PROXY_BUSY", "E_STUDIO_PROXY_PREEMPTED"].includes(error.code)) throw error;
    }
  }
}

async function waitPrimary(turn: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return turn;
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    turn.then(() => { signal.removeEventListener("abort", abort); resolve(); }, error => { signal.removeEventListener("abort", abort); reject(error); });
  });
}

export async function runStudioPrimary<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  primaryJobs++;
  const previous = primaryTail;
  const { promise: finished, resolve } = Promise.withResolvers<void>();
  // Mesmo uma tarefa cancelada aguarda sua predecessora na cadeia, para não
  // liberar a próxima enquanto a GPU ainda está ocupada.
  primaryTail = previous.then(() => finished);
  try {
    const proxy = activeProxy;
    if (proxy) {
      proxy.abort.abort();
      await waitPrimary(proxy.done, signal);
    }
    await waitPrimary(previous, signal);
    signal?.throwIfAborted();
    return await withStudioGpuSlot(task, signal);
  } finally {
    resolve();
    primaryJobs--;
    releaseSlot();
  }
}
