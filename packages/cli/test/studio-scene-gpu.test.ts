import { test } from "node:test";
import assert from "node:assert/strict";
import { sceneGpuPolicy } from "../src/studio-scene-gpu.ts";

test("política distingue placas físicas e sondagem inconclusiva", async () => {
  const run = (ids: string[]) => () => Promise.resolve(JSON.stringify(ids));
  assert.equal(await sceneGpuPolicy(run(["PCI\\VEN_10DE&DEV_1234"])), "nvidia");
  for (const id of ["PCI\\VEN_1002&DEV_1234", "PCI\\VEN_8086&DEV_1234"]) await assert.rejects(sceneGpuPolicy(run([id])), /E_SCENES_GPU_UNSUPPORTED/);
  assert.equal(await sceneGpuPolicy(run([]), "linux"), "cpu");
  await assert.rejects(sceneGpuPolicy(async () => { throw new Error("falha"); }), /E_SCENES_GPU_PROBE/);
  await assert.rejects(sceneGpuPolicy(async () => "null"), /E_SCENES_GPU_PROBE/);
});

test("sondagem vazia no Windows é inconclusiva", async () => {
  await assert.rejects(sceneGpuPolicy(async () => "[]", "win32"), /E_SCENES_GPU_PROBE/);
});

test("cancelamento alcança sondagem de GPU e impede fallback tardio", async () => {
  const controller = new AbortController(); let received: AbortSignal | undefined;
  const probe = sceneGpuPolicy as unknown as (runner: (signal?: AbortSignal) => Promise<string>, platform: NodeJS.Platform, signal: AbortSignal) => Promise<string>;
  await assert.rejects(probe(async signal => { received = signal; controller.abort(); return "[]"; }, "linux", controller.signal), { name: "AbortError" });
  assert.equal(received, controller.signal);
});
