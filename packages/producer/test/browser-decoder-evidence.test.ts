import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserDecoderEvidence } from "../src/browser-decoder-evidence.ts";

test("evidência do decoder exige propriedade e nome do player correto", () => {
  const evidence = new BrowserDecoderEvidence("target");
  const update = (playerId: string, name: string, value: string) => evidence.observe({ playerId, properties: [{ name, value }] });
  assert.equal(evidence.result().state, "unknown");
  update("other", "kIsPlatformVideoDecoder", "true");
  update("target", "kVideoDecoderName", '"D3D11VideoDecoder"');
  assert.equal(evidence.result().state, "unknown");
  update("target", "kIsPlatformVideoDecoder", "true");
  assert.deepEqual(evidence.result(), { state: "hardware", decoder: "D3D11VideoDecoder" });
  update("target", "kIsPlatformVideoDecoder", "indefinido");
  assert.equal(evidence.result().state, "unknown");
});

test("fallback observado não é apagado por posterior retorno a hardware", () => {
  const evidence = new BrowserDecoderEvidence("target");
  evidence.observe({ playerId: "target", properties: [{ name: "kIsPlatformVideoDecoder", value: "true" }, { name: "kVideoDecoderName", value: "D3D11VideoDecoder" }] });
  assert.equal(evidence.result().state, "hardware");
  evidence.observe({ playerId: "target", properties: [{ name: "kIsPlatformVideoDecoder", value: "false" }] });
  evidence.observe({ playerId: "target", properties: [{ name: "kIsPlatformVideoDecoder", value: "true" }] });
  assert.equal(evidence.result().state, "software");
});

test("nome de decoder conhecido como software não comprova hardware", () => {
  const evidence = new BrowserDecoderEvidence("target");
  evidence.observe({ playerId: "target", properties: [{ name: "kIsPlatformVideoDecoder", value: "true" }, { name: "kVideoDecoderName", value: '"FFmpegVideoDecoder"' }] });
  assert.equal(evidence.result().state, "unknown");
});
