// FrankFrames — proprietário. Ver LICENSE na raiz.
import test from "node:test";
import assert from "node:assert/strict";
import { probeVram, renderComposition, RenderError } from "../src/render.ts";

test("sondagem rejeita codec e GPU incompatíveis antes de ler a composição", async () => {
  for (const options of [{ codec: "vp9" as const }, { gpu: "software" as const }]) {
    const result = await probeVram({ entry: "inexistente.html", ...options });
    assert.equal(result.available, false);
    assert.match(result.reason!, /AV1/);
    assert.equal(result.proof, "unavailable");
  }
});

test("sondagem cancelada informa E_CANCELED", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(probeVram({ entry: "inexistente.html", signal: controller.signal }), (error: unknown) => error instanceof RenderError && error.code === "E_CANCELED");
});

test("rota estrita exige pedido explícito de VRAM e não inicia render", async () => {
  await assert.rejects(renderComposition({ entry: "inexistente.html", outPath: "out.mp4", strictVram: true }), /strictVram exige/);
  await assert.rejects(renderComposition({ entry: "inexistente.html", outPath: "out.mp4", strictVram: true, vram: true, codec: "vp9" }), /rota CEF\/Vulkan indisponível/);
});
