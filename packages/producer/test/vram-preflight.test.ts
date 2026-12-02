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

test("taxa manual é validada e exige CEF/Vulkan estrito antes de ler a edição", async () => {
  const isBitrateError = (error: unknown) => error instanceof RenderError && error.code === "E_VIDEO_BITRATE";
  for (const targetVideoBitrate of [0, -5, 0.75, 536_870_912]) {
    await assert.rejects(probeVram({ entry: "inexistente.html", targetVideoBitrate }), isBitrateError);
  }
  const options = { entry: "inexistente.html", outPath: "out.mp4", targetVideoBitrate: 900_000 };
  await assert.rejects(renderComposition(options), isBitrateError);
  await assert.rejects(renderComposition({ ...options, strictVram: true, vram: true, codec: "vp9" }), isBitrateError);
  await assert.rejects(renderComposition({ ...options, strictVram: true, vram: true, gpu: "software" }), isBitrateError);
});

test("resolução de saída inválida ou sem Vulkan estrito é recusada antes de ler a edição", async () => {
  const isSizeError = (error: unknown) => error instanceof RenderError && error.code === "E_OUTPUT_SIZE";
  for (const outputSize of [{ width: 125, height: 64 }, { width: 0, height: 64 }, { width: 8194, height: 1080 }]) {
    await assert.rejects(probeVram({ entry: "inexistente.html", outputSize }), isSizeError);
  }
  const options = { entry: "inexistente.html", outPath: "out.mp4", outputSize: { width: 1280, height: 720 } };
  await assert.rejects(renderComposition(options), isSizeError);
  await assert.rejects(renderComposition({ ...options, strictVram: true, vram: true, gpu: "software" }), isSizeError);
});

test("FPS de saída inválido ou sem Vulkan estrito é recusado antes de ler a edição", async () => {
  const isFpsError = (error: unknown) => error instanceof RenderError && error.code === "E_OUTPUT_FPS";
  for (const outputFps of [{ num: 24, den: 0 }, { num: 24001, den: 100 }, { num: 29.97, den: 1 }, { num: 0x8000_0000, den: 10_000_000 }]) {
    await assert.rejects(probeVram({ entry: "inexistente.html", outputFps }), isFpsError);
  }
  await assert.rejects(renderComposition({ entry: "inexistente.html", outPath: "out.mp4", outputFps: { num: 30000, den: 1001 } }), isFpsError);
});

test("perfil Rec.709 exige Vulkan estrito e perfis desconhecidos são recusados", async () => {
  const isProfileError = (error: unknown) => error instanceof RenderError && error.code === "E_OUTPUT_COLOR_PROFILE";
  await assert.rejects(probeVram({ entry: "inexistente.html", outputColorProfile: "hdr" as "rec709" }), isProfileError);
  await assert.rejects(renderComposition({ entry: "inexistente.html", outPath: "out.mp4", outputColorProfile: "rec709" }), isProfileError);
});

test("capa só admite um quadro da composição em AV1 Vulkan estrito", async () => {
  const options = { entry: "inexistente.html", outPath: "cover.avif", cover: true, strictVram: true, vram: true };
  const frameRange = { startFrame: 1, endFrame: 2 };
  const isCoverError = (error: unknown) => error instanceof RenderError && error.code === "E_COVER_FRAME";
  await assert.rejects(renderComposition(options), isCoverError);
  await assert.rejects(renderComposition({ ...options, frameRange: { startFrame: 0, endFrame: 2 } }), isCoverError);
  await assert.rejects(renderComposition({ ...options, frameRange, strictVram: false }), isCoverError);
  await assert.rejects(renderComposition({ ...options, frameRange, outputFps: { num: 25, den: 1 } }), isCoverError);
  await assert.rejects(renderComposition({ ...options, frameRange, outPath: "cover.mp4" }), isCoverError);
});

test("sonda informa etapa e resolução inválida sem divulgar stderr", async () => {
  const { probeLayeredVram } = await import("../src/layered-encode.ts");
  const { withTempDir } = await import("../../../scripts/test-support/temp.ts");
  await withTempDir("ff-probe-test-", async (dir) => {
    const fail = async () => { throw Object.assign(new Error("segredo"), { stderr: "Invalid frame dimensions 128x64 token=segredo" }); };
    const reason = await probeLayeredVram("fake", [], { width: 128, height: 64 }, { num: 30, den: 1 }, "draft", dir, undefined, fail);
    assert.match(reason!, /codificação.*128x64.*resolução/i);
    assert.doesNotMatch(reason!, /segredo/);
    const actual = async () => { throw Object.assign(new Error('falhou'), { stderr: 'Input of 128x64 too large for encoder limits: 192x128 max' }); };
    const actualReason = await probeLayeredVram("fake", [], { width: 128, height: 64 }, { num: 30, den: 1 }, "draft", dir, undefined, actual);
    assert.match(actualReason!, /resolução rejeitada/i);
  });
});

test("sonda distingue decodificação e preserva cancelamento", async () => {
  const { probeLayeredVram } = await import("../src/layered-encode.ts");
  const { withTempDir } = await import("../../../scripts/test-support/temp.ts");
  await withTempDir("ff-probe-test-", async (dir) => {
    let calls = 0;
    let decodeCommand: string[] = [];
    const failDecode = async (_file: string, command: string[]) => { if (++calls === 2) { decodeCommand = command; throw new Error("privado"); } return { stdout: "", stderr: "" }; };
    const args: [string, [], { width: number; height: number }, { num: number; den: number }, "draft", string] = ["fake", [], { width: 128, height: 64 }, { num: 30, den: 1 }, "draft", dir];
    const reason = (await probeLayeredVram(...args, undefined, failDecode))!;
    assert.ok(decodeCommand.includes("vulkan")); assert.ok(decodeCommand.includes("av1_vulkan"));
    assert.match(reason, /decodificação.*AV1.*Vulkan/i);
    assert.doesNotMatch(reason, /privado/i);
    const controller = new AbortController();
    const cancel = async () => { controller.abort(); throw new Error("privado"); };
    await assert.rejects(probeLayeredVram(...args, controller.signal, cancel), { name: "AbortError" });
  });
});

test("sonda Vulkan amplia a textura mínima na GPU até a resolução solicitada", async () => {
  const { probeLayeredVram } = await import("../src/layered-encode.ts");
  const { withTempDir } = await import("../../../scripts/test-support/temp.ts");
  await withTempDir("ff-probe-vram-scale-", async dir => {
    const commands: string[][] = [];
    const result = await probeLayeredVram("fake", [], { width: 1920, height: 1080 }, { num: 30, den: 1 }, "draft", dir, undefined, async (_exe, args) => {
      commands.push(args);
    });
    assert.equal(result, undefined);
    const encode = commands[0]!;
    assert.ok(encode.includes("testsrc2=s=32x32:r=30/1"));
    const filter = encode[encode.indexOf("-vf") + 1]!;
    assert.match(filter, /hwupload,format=vulkan,libplacebo=w=1920:h=1080/);
    assert.doesNotMatch(filter, /hwdownload/);
  });
});

test("sonda verifica espelhamento Vulkan da fonte e informa falha sem fallback", async () => {
  const { probeLayeredVram } = await import("../src/layered-encode.ts");
  const { withTempDir } = await import("../../../scripts/test-support/temp.ts");
  await withTempDir("ff-probe-mirror-", async dir => {
    const sources = [{ input: "espelhado.mp4", timing: { orientation: { rotation: 0, displayWidth: 128, displayHeight: 64, mirrored: true } } }] as Parameters<typeof probeLayeredVram>[1];
    const commands: string[][] = [];
    const reason = await probeLayeredVram("fake", sources, { width: 128, height: 64 }, { num: 30, den: 1 }, "draft", dir, undefined, async (_exe, args) => {
      commands.push(args);
      if (args.includes("espelhado.mp4")) throw new Error("filtro indisponível");
    });
    const sourceCommand = commands.find(args => args.includes("espelhado.mp4"));
    assert.ok(sourceCommand);
    assert.match(sourceCommand[sourceCommand.indexOf("-vf") + 1]!, /vflip_vulkan/);
    assert.match(reason!, /falha na decodificação Vulkan/i);
    assert.equal(commands.filter(args => args.includes("espelhado.mp4")).length, 1);
  });
});
