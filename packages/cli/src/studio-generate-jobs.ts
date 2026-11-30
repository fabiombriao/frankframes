// FrankFrames — proprietário. Ver LICENSE na raiz.
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runGenerate } from "./generate.ts";
import type { GenerateEvent, GenerateOptions } from "./generate.ts";
import { codexAgent } from "./generate-codex.ts";

export type GenerationStatus = "queued" | "running" | "done" | "failed" | "canceled";
export interface GenerationJob {
  id: string;
  status: GenerationStatus;
  event?: GenerateEvent;
  message?: string;
  name?: string;
}

/** Cada tarefa possui seu próprio diretório e controlador de cancelamento. */
export function createGenerationJobs(options: {
  root?: string;
  run?: typeof runGenerate;
  agent?: GenerateOptions["agent"];
} = {}) {
  const jobs = new Map<string, { state: GenerationJob; controller: AbortController; dir?: string; task: Promise<void>; source?: string; defaults?: Record<string, string> }>();
  let closed = false;
  let tail = Promise.resolve();
  const start = (input: { request: string; format: GenerateOptions["format"]; durationSeconds?: number }) => {
    if (closed) throw new Error("A geração foi encerrada.");
    const id = randomUUID();
    const state: GenerationJob = { id, status: "queued" };
    const controller = new AbortController();
    const item = { state, controller, dir: undefined as string | undefined, task: Promise.resolve() };
    jobs.set(id, item);
    const previous = tail;
    item.task = (async () => {
      try {
        if (!controller.signal.aborted) {
          await new Promise<void>((resolve, reject) => {
            const abort = () => reject(controller.signal.reason);
            controller.signal.addEventListener("abort", abort, { once: true });
            previous.then(() => {
              controller.signal.removeEventListener("abort", abort);
              resolve();
            });
            if (controller.signal.aborted) abort();
          });
        }
        controller.signal.throwIfAborted();
        const root = options.root ?? join(tmpdir(), "frankframes-studio-generation");
        await mkdir(root, { recursive: true });
        item.dir = await mkdtemp(join(root, "variant-"));
        controller.signal.throwIfAborted();
        state.status = "running";
        await (options.run ?? runGenerate)({
          request: input.request, outDir: item.dir, format: input.format, durationSeconds: input.durationSeconds,
          attempts: 3, timeoutMs: 300_000, render: false, force: false, keepContext: false,
          agent: options.agent ?? codexAgent(), signal: controller.signal,
          onEvent: event => { state.event = event; },
        });
        controller.signal.throwIfAborted();
        state.status = "done";
      } catch (error) {
        state.status = controller.signal.aborted ? "canceled" : "failed";
        state.message = controller.signal.aborted ? "Geração cancelada." : (error instanceof Error ? error.message : "Falha na geração.");
      }
    })();
    // Uma tarefa cancelada enquanto aguardava não libera as próximas antes da atual.
    tail = previous.then(() => item.task);
    return id;
  };
  return {
    start,
    list: () => [...jobs.values()].map(({ state }) => structuredClone(state)),
    createVariants(source: string, sets: Record<string, string>[]) {
      if (closed) throw new Error("A geração foi encerrada.");
      return sets.map((defaults, index) => {
        const id = randomUUID();
        jobs.set(id, { state: { id, status: "done", name: `Variante ${index + 1}` }, controller: new AbortController(), task: Promise.resolve(), source, defaults: { ...defaults } });
        return id;
      });
    },
    defaults: (id: string) => ({ ...jobs.get(id)?.defaults }),
    async cancel(id: string) {
      const item = jobs.get(id);
      if (!item) throw new Error("Geração não encontrada.");
      if (item.state.status === "queued" || item.state.status === "running") item.controller.abort();
      await item.task;
    },
    async html(id: string) {
      const item = jobs.get(id);
      if (!item || item.state.status !== "done") throw new Error("Geração concluída não encontrada.");
      if (item.source !== undefined) return item.source;
      if (!item.dir) throw new Error("Geração concluída não encontrada.");
      return readFile(join(item.dir, "index.html"), "utf8");
    },
    async close() {
      closed = true;
      for (const item of jobs.values()) if (item.state.status === "queued" || item.state.status === "running") item.controller.abort();
      await Promise.all([...jobs.values()].map(item => item.task));
      await Promise.all([...jobs.values()].map(item => item.dir ? rm(item.dir, { recursive: true, force: true }) : undefined));
    },
  };
}
