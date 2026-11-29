import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnoseProxyFailure, ProxyError } from "../src/proxy.ts";

test("diagnostica disco cheio e preserva falhas de codec e cancelamento", () => {
  const codec = '{"codec_name":"ffv1"}';
  const cases = [
    [Object.assign(new Error("write"), { code: "ENOSPC" }), "E_PROXY_DISK"],
    [Object.assign(new Error("FFmpeg falhou"), { stderr: "Error writing trailer: No space left on device" }), "E_PROXY_DISK"],
    [Object.assign(new Error("FFmpeg falhou"), { stderr: "No decoder available for codec ffv1" }), "E_PROXY_GPU_UNSUPPORTED"],
  ] as const;
  for (const [cause, code] of cases) {
    const error = diagnoseProxyFailure(cause, "nvidia", codec);
    assert.equal(error.code, code);
    assert.equal(error.cause, cause);
  }
  assert.throws(() => diagnoseProxyFailure(cases[1][0], "nvidia", codec, AbortSignal.abort()),
    (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_CANCELED");
});
