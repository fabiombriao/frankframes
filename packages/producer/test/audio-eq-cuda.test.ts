// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { experimentalCudaAudioEq } from "../src/audio-eq-cuda.ts";

function pcm(): Buffer {
  const result = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) result.writeFloatLE(i % 2 ? -0.25 : 0.5, i * 4);
  return result;
}

test("EQ publica cópia validada e recusa sobrescrever saída existente", async t => {
  const dir = await tempDir(t, "ff-eq-api-");
  const input = join(dir, "input.f32"), output = join(dir, "output.f32");
  await writeFile(input, pcm());
  const run = async (_helper: string, args: string[]) => { await copyFile(args[0]!, args[1]!); return { stdout: JSON.stringify({ frames: 4 }) }; };
  const options = { input, output, helper: "helper", gainsDb: [0, 0, 0] as const };
  assert.deepEqual(await experimentalCudaAudioEq(options, { run }), { frames: 4, peak: 0.5, exceedsFullScale: false });
  assert.deepEqual(await readFile(output), pcm());
  await assert.rejects(experimentalCudaAudioEq(options, { run }), (error: NodeJS.ErrnoException) => error.code === "EEXIST");
  assert.deepEqual(await readFile(output), pcm());
  assert.deepEqual((await readdir(dir)).sort(), ["input.f32", "output.f32"]);
});

test("EQ não publica resultado quando origem muda durante o processamento", async t => {
  const dir = await tempDir(t, "ff-eq-changed-");
  const input = join(dir, "input.f32"), output = join(dir, "output.f32");
  await writeFile(input, pcm());
  const run = async (_helper: string, args: string[]) => {
    await copyFile(args[0]!, args[1]!);
    await writeFile(input, Buffer.alloc(32));
    return { stdout: JSON.stringify({ frames: 4 }) };
  };
  await assert.rejects(experimentalCudaAudioEq({ input, output, helper: "helper", gainsDb: [0, 0, 0] }, { run }), /E_AUDIO_EQ_SOURCE_CHANGED/);
  assert.deepEqual(await readdir(dir), ["input.f32"]);
});

test("cancelar EQ aguarda encerramento e remove resultado parcial", async t => {
  const dir = await tempDir(t, "ff-eq-cancel-");
  const input = join(dir, "input.f32"), output = join(dir, "output.f32");
  await writeFile(input, pcm());
  const started = Promise.withResolvers<void>();
  const controller = new AbortController();
  const run = async (_helper: string, args: string[], options: { signal?: AbortSignal }) => {
    await writeFile(args[1]!, "parcial");
    started.resolve();
    await new Promise<void>((_resolve, reject) => options.signal!.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
    return { stdout: "" };
  };
  const pending = experimentalCudaAudioEq({ input, output, helper: "helper", gainsDb: [0, 0, 0], signal: controller.signal }, { run });
  await started.promise;
  controller.abort();
  await assert.rejects(pending);
  assert.deepEqual(await readdir(dir), ["input.f32"]);
  assert.deepEqual(await readFile(input), pcm());
});

test("EQ informa pico alto e rejeita amostra não finita sem publicar", async t => {
  const dir = await tempDir(t, "ff-eq-output-");
  const input = join(dir, "input.f32"), output = join(dir, "output.f32");
  await writeFile(input, pcm());
  const data = pcm(); data.writeFloatLE(1.5, 0);
  const run = async (_helper: string, args: string[]) => { await writeFile(args[1]!, data); return { stdout: JSON.stringify({ frames: 4 }) }; };
  assert.deepEqual(await experimentalCudaAudioEq({ input, output, helper: "helper", gainsDb: [6, 0, 0] }, { run }), { frames: 4, peak: 1.5, exceedsFullScale: true });
  const invalid = join(dir, "invalid.f32"); data.writeFloatLE(Infinity, 0);
  await assert.rejects(experimentalCudaAudioEq({ input, output: invalid, helper: "helper", gainsDb: [6, 0, 0] }, { run }), /E_AUDIO_EQ_OUTPUT/);
  assert.deepEqual((await readdir(dir)).sort(), ["input.f32", "output.f32"]);
  assert.deepEqual(await readFile(input), pcm());
});

test("falha de limpeza depois da publicação informa que a saída existe", async t => {
  const dir = await tempDir(t, "ff-eq-cleanup-");
  const input = join(dir, "input.f32"), output = join(dir, "output.f32");
  await writeFile(input, pcm());
  const run = async (_helper: string, args: string[]) => { await copyFile(args[0]!, args[1]!); return { stdout: JSON.stringify({ frames: 4 }) }; };
  const cleanup = async () => { throw new Error("limpeza simulada"); };
  await assert.rejects(experimentalCudaAudioEq({ input, output, helper: "helper", gainsDb: [0, 0, 0] }, { run, cleanup }),
    (error: any) => error.published === true && /E_AUDIO_EQ_CLEANUP/.test(error.message));
  assert.deepEqual(await readFile(output), pcm());
});

test("EQ CUDA real publica PCM neutro sem alterar a origem", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const dir = await tempDir(t, "ff-eq-real-");
  const input = join(dir, "input.f32"), output = join(dir, "output.f32");
  await writeFile(input, pcm());
  const result = await experimentalCudaAudioEq({ input, output, helper, gainsDb: [0, 0, 0] });
  assert.deepEqual(result, { frames: 4, peak: 0.5, exceedsFullScale: false });
  assert.deepEqual(await readFile(input), pcm());
  assert.deepEqual(await readFile(output), pcm());
});

test("cancelamento encerra o helper CUDA real e não publica", { timeout: 30000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const dir = await tempDir(t, "ff-eq-real-cancel-");
  const input = join(dir, "input.f32"), output = join(dir, "output.f32");
  await writeFile(input, Buffer.alloc(8 * 48000));
  const started = Promise.withResolvers<number>();
  const controller = new AbortController();
  const run = async (executable: string, args: string[], opts: { signal?: AbortSignal }) => new Promise<{ stdout: string }>((resolve, reject) => {
    const child = spawn(executable, args, { signal: opts.signal, windowsHide: true });
    let stdout = "", failure: Error | undefined;
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.resume();
    child.once("spawn", () => started.resolve(child.pid!));
    child.once("error", error => { failure = error; });
    child.once("close", code => failure ? reject(failure) : code === 0 ? resolve({ stdout }) : reject(new Error(`helper terminou: ${code}`)));
  });
  const pending = experimentalCudaAudioEq({ input, output, helper, gainsDb: [0, 0, 0], signal: controller.signal }, { run });
  const pid = await started.promise;
  controller.abort();
  await assert.rejects(pending);
  assert.throws(() => process.kill(pid, 0));
  assert.deepEqual(await readdir(dir), ["input.f32"]);
});
