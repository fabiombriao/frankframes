// FrankFrames — proprietário. Ver LICENSE na raiz.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectFrames, renderComposition, resolveFfmpeg } from "@frankframes/producer";
import type { FramesMetricsReport, RenderOptions, RenderResult } from "@frankframes/producer";
import { physicalVideoGpuPolicy } from "@frankframes/producer/video-gpu-policy";
import { runStudioPrimary } from "./studio-proxy.ts";

export interface InspectionJob {
  id: string;
  generationId: string;
  status: "queued" | "running" | "done" | "failed" | "canceled";
  stage: string;
  percent: number;
  message?: string;
  result?: { frames: FramesMetricsReport["frames"]; processing: FramesMetricsReport["processing"]; videoRoute?: RenderResult["videoRoute"] };
}

export function createGenerationInspections(options: {
  entry: string;
  readSource: (file: string) => Promise<string>;
  render?: typeof renderComposition;
  inspect?: typeof inspectFrames;
  policy?: typeof physicalVideoGpuPolicy;
  pair?: typeof resolveFfmpeg;
  primary?: typeof runStudioPrimary;
}) {
  const jobs = new Map<string, { state: InspectionJob; controller: AbortController; task: Promise<void> }>();
  let closed = false;
  let tail = Promise.resolve();
  return {
    list: () => [...jobs.values()].map(item => structuredClone(item.state)),
    start(generationId: string, source: string) {
      if (closed) throw new Error("Inspeção encerrada.");
      const id = randomUUID();
      const controller = new AbortController();
      const state: InspectionJob = { id, generationId, status: "queued", stage: "na fila", percent: 0 };
      const item = { state, controller, task: Promise.resolve() };
      jobs.set(id, item);
      const previous = tail;
      item.task = (async () => {
        let dir: string | undefined;
        try {
          await new Promise<void>((resolve, reject) => {
            const abort = () => { controller.signal.removeEventListener("abort", abort); reject(controller.signal.reason); };
            controller.signal.addEventListener("abort", abort, { once: true });
            previous.then(() => { controller.signal.removeEventListener("abort", abort); resolve(); });
            if (controller.signal.aborted) abort();
          });
          controller.signal.throwIfAborted();
          state.status = "running";
          state.stage = "preparando";
          await (options.primary ?? runStudioPrimary)(async () => {
            const signal = controller.signal;
            signal.throwIfAborted();
            const route = await (options.policy ?? physicalVideoGpuPolicy)("FRAMES", undefined, process.platform, signal);
            const pair = await (options.pair ?? resolveFfmpeg)();
            signal.throwIfAborted();
            dir = await mkdtemp(join(tmpdir(), "ff-generation-inspection-"));
            const output = join(dir, "draft.mp4");
            const renderOptions: RenderOptions = {
              ...pair, entry: options.entry, outPath: output, preset: "draft", codec: "av1", signal,
              ...(route === "nvidia" ? { gpu: "hardware", vram: true, strictVram: true } : { gpu: "software" }),
              readSource: file => file === options.entry ? Promise.resolve(source) : options.readSource(file),
              onProgress: (stage, percent) => { state.stage = stage; state.percent = Math.min(85, Math.max(0, percent * 0.85)); },
            };
            const render = await (options.render ?? renderComposition)(renderOptions);
            signal.throwIfAborted();
            state.stage = "inspecionando";
            state.percent = 90;
            const report = await (options.inspect ?? inspectFrames)({ ...pair, input: output, outDir: join(dir, "frames"), at: "10%,50%,90%", statsOnly: true, signal });
            signal.throwIfAborted();
            state.result = { frames: report.frames, processing: report.processing, videoRoute: render.videoRoute };
            state.stage = "concluído";
            state.percent = 100;
            state.status = "done";
          }, controller.signal);
        } catch (error) {
          state.status = controller.signal.aborted ? "canceled" : "failed";
          state.message = controller.signal.aborted ? "Inspeção cancelada." : (error instanceof Error ? error.message : "Falha na inspeção.");
        } finally {
          if (dir) {
            try { await rm(dir, { recursive: true, force: true }); }
            catch (error) {
              state.status = "failed";
              state.message = `Não foi possível remover o rascunho temporário: ${error instanceof Error ? error.message : String(error)}`;
            }
          }
        }
      })();
      tail = previous.then(() => item.task);
      return id;
    },
    async cancel(id: string) {
      const item = jobs.get(id);
      if (!item) throw new Error("Inspeção não encontrada.");
      if (item.state.status === "running" || item.state.status === "queued") item.controller.abort();
      await item.task;
    },
    async close() {
      closed = true;
      for (const item of jobs.values()) if (item.state.status === "running" || item.state.status === "queued") item.controller.abort();
      await Promise.all([...jobs.values()].map(item => item.task));
    },
  };
}
