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
