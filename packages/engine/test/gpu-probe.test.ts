import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRenderer } from "../src/probe.ts";

test("sonda não declara GPU quando o renderizador não pôde ser identificado", () => {
  assert.equal(classifyRenderer("ANGLE (NVIDIA GeForce RTX 4060)").hardware, true);
  assert.equal(classifyRenderer("ANGLE (Google SwiftShader)").hardware, false);
  for (const name of ["sem WebGL", "sem extensão de debug", "", "null", "undefined"]) {
    assert.throws(() => classifyRenderer(name), { code: "E_GPU_PROBE" });
  }
});
