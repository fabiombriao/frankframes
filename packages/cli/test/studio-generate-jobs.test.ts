// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createGenerationJobs } from "../src/studio-generate-jobs.ts";
import type { GenerateOptions, GenerateReport } from "../src/generate.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("cancelar variante preserva origem e variante concluída e permite nova tentativa", async t => {
  const dir = await tempDir(t, "ff-generation-jobs-");
  const entry = join(dir, "index.html");
  await writeFile(entry, "projeto original");
  const started = Promise.withResolvers<void>();
  const run = async (options: GenerateOptions): Promise<GenerateReport> => {
    options.onEvent?.({ kind: "attempt-start", n: 1, total: 3, repair: false });
    if (options.request === "cancelar") {
      started.resolve();
      await new Promise<void>((resolve, reject) => options.signal!.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
    }
    if (options.request === "falhar") throw new Error("geração falhou");
    await writeFile(join(options.outDir, "index.html"), options.request);
    return {} as GenerateReport;
  };
  const jobs = createGenerationJobs({ root: join(dir, "jobs"), run });
  const format = { name: "16:9" as const, width: 640, height: 360, fps: 30 };
  const wait = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const job = jobs.list().find(item => item.id === id)!;
      if (job.status !== "running" && job.status !== "queued") return job;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("tarefa não terminou");
  };
  try {
    const first = jobs.start({ request: "primeira", format });
    assert.equal((await wait(first)).status, "done");
    const canceled = jobs.start({ request: "cancelar", format });
    await started.promise;
    assert.equal(jobs.list().find(item => item.id === canceled)?.event?.kind, "attempt-start");
    await jobs.cancel(canceled);
    assert.equal((await wait(canceled)).status, "canceled");
    assert.equal(await jobs.html(first), "primeira");
    assert.equal(await readFile(entry, "utf8"), "projeto original");
    const failed = jobs.start({ request: "falhar", format });
    assert.equal((await wait(failed)).status, "failed");
    const retry = jobs.start({ request: "segunda", format });
    assert.equal((await wait(retry)).status, "done");
    assert.equal(await jobs.html(retry), "segunda");
    assert.equal(await jobs.html(first), "primeira");
  } finally { await jobs.close(); }
});
