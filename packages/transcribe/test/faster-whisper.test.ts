import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { resolveProvider, wordsToTimeline } from "../src/index.ts";

test("Faster Whisper selecionado explicitamente retorna palavras e configura isolamento", async t => {
  const dir = await tempDir(t, "ff-faster-");
  const worker = join(dir, "worker.cjs");
  await writeFile(worker, `if (process.env.HF_HUB_OFFLINE !== '1' || process.env.TRANSFORMERS_OFFLINE !== '1' || process.env.OMP_NUM_THREADS !== '2' || !process.env.PATH.split(require('path').delimiter).includes(process.argv[2])) process.exit(2); console.log(JSON.stringify([{start:0,end:1,text:'Olá',words:[{start:0.1,end:0.8,word:' Olá '}]}]));`);
  const provider = await resolveProvider({ provider: "faster-whisper", fasterWhisper: { python: process.execPath, modelPath: dir, cudaPaths: [dir], workerPath: worker }, language: "pt" });
  assert.deepEqual(await provider.transcribe("audio.wav"), { provider: "faster-whisper", text: "Olá", segments: [{ start: 0, end: 1, text: "Olá" }], words: [{ start: 0.1, end: 0.8, word: "Olá" }] });
});

test("Faster Whisper informa falhas e rejeita saída inválida", async t => {
  const dir = await tempDir(t, "ff-faster-error-"); const worker = join(dir, "worker.cjs");
  const provider = await resolveProvider({ provider: "faster-whisper", fasterWhisper: { python: process.execPath, modelPath: dir, cudaPaths: [dir], workerPath: worker } });
  await writeFile(worker, `console.error('CUDA indisponível'); process.exit(1)`);
  await assert.rejects(provider.transcribe("x"), (e: any) => e.code === "E_WHISPER_FAILED");
  await writeFile(worker, `console.log(JSON.stringify([{start:0,end:1,text:'a',words:[{start:1,end:0.5,word:'a'}]}]))`);
  await assert.rejects(provider.transcribe("x"), (e: any) => e.code === "E_WHISPER_OUTPUT");
  await writeFile(worker, `console.log('inválido')`);
  await assert.rejects(provider.transcribe("x"), (e: any) => e.code === "E_WHISPER_OUTPUT");
});

test("palavra pontual divide espaço vizinho sem perder texto ou duração total", async t => {
  const dir = await tempDir(t, "ff-faster-zero-"); const worker = join(dir, "worker.cjs");
  await writeFile(worker, `console.log(JSON.stringify([{start:0,end:1,text:'a b c',words:[{start:0.1,end:0.4,word:'a'},{start:0.4,end:0.4,word:'b'},{start:0.4,end:0.8,word:'c'}]}]))`);
  const provider = await resolveProvider({ provider: "faster-whisper", fasterWhisper: { python: process.execPath, modelPath: dir, cudaPaths: [dir], workerPath: worker } });
  const result = await provider.transcribe("x");
  assert.deepEqual(result.words?.map(w => w.word), ["a", "b", "c"]);
  assert.equal(result.words?.[0]?.start, 0.1);
  assert.equal(result.words?.[2]?.end, 0.8);
  assert.ok(result.words![1]!.end > result.words![1]!.start);
  assert.equal(result.words![0]!.end, result.words![1]!.start);
  assert.equal(result.words![1]!.end, result.words![2]!.start);
  assert.equal(wordsToTimeline(result.words!, { start: 0, offset: 0, duration: 1, playbackRate: 1 }).length, 3);
  await writeFile(worker, `console.log(JSON.stringify([{start:0,end:0,text:'a',words:[{start:0,end:0,word:'a'}]}]))`);
  await assert.rejects(provider.transcribe("x"), (e: any) => e.code === "E_WHISPER_OUTPUT");
});

test("cancelamento encerra processo Faster Whisper", { timeout: 15000 }, async t => {
  const dir = await tempDir(t, "ff-faster-cancel-"); const worker = join(dir, "worker.cjs"), marker = join(dir, "pid");
  await writeFile(worker, `require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const provider = await resolveProvider({ provider: "faster-whisper", fasterWhisper: { python: process.execPath, modelPath: dir, cudaPaths: [dir], workerPath: worker } });
  const controller = new AbortController(); const promise = provider.transcribe("x", { signal: controller.signal });
  let pid = ""; for (let i = 0; i < 200 && !pid; i++) { pid = await readFile(marker, "utf8").catch(() => ""); if (!pid) await new Promise(r => setTimeout(r, 20)); }
  assert.ok(pid); controller.abort(); await assert.rejects(promise); assert.throws(() => process.kill(Number(pid), 0));
});

test("Faster Whisper real opcional", async t => {
  const { FF_TEST_PYTHON, FF_TEST_MODEL, FF_TEST_CUDA_PATHS, FF_TEST_AUDIO } = process.env;
  if (!FF_TEST_PYTHON || !FF_TEST_MODEL || !FF_TEST_CUDA_PATHS || !FF_TEST_AUDIO) return t.skip("defina FF_TEST_PYTHON, FF_TEST_MODEL, FF_TEST_CUDA_PATHS e FF_TEST_AUDIO");
  const { delimiter } = await import("node:path");
  const provider = await resolveProvider({ provider: "faster-whisper", fasterWhisper: { python: FF_TEST_PYTHON, modelPath: FF_TEST_MODEL, cudaPaths: FF_TEST_CUDA_PATHS.split(delimiter) } });
  const result = await provider.transcribe(FF_TEST_AUDIO, { language: "pt" }); assert.ok(result.words?.length);
});

test("limita saída e não expõe stderr do processo", { timeout: 15000 }, async t => {
  const dir = await tempDir(t, "ff-faster-limit-"); const worker = join(dir, "worker.cjs");
  const provider = await resolveProvider({ provider: "faster-whisper", fasterWhisper: { python: process.execPath, modelPath: dir, cudaPaths: [dir], workerPath: worker } });
  await writeFile(worker, `console.error('TOKEN_SECRETO'); process.exit(1)`);
  await assert.rejects(provider.transcribe("x"), (e: any) => e.code === "E_WHISPER_FAILED" && !e.message.includes("TOKEN_SECRETO"));
  await writeFile(worker, `process.stdout.write('x'.repeat(20 * 1024 * 1024)); setInterval(() => {}, 1000)`);
  await assert.rejects(provider.transcribe("x"), (e: any) => e.code === "E_WHISPER_OUTPUT");
});

test("configura diretórios de bibliotecas no Linux e cancela processo que ignora SIGTERM", { timeout: 15000, skip: process.platform !== "linux" }, async t => {
  const dir = await tempDir(t, "ff-faster-linux-"); const worker = join(dir, "worker.cjs"), marker = join(dir, "ready");
  await writeFile(worker, `if (!process.env.LD_LIBRARY_PATH.split(':').includes(process.argv[2])) process.exit(2); process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok'); setInterval(() => {}, 1000)`);
  const provider = await resolveProvider({ provider: "faster-whisper", fasterWhisper: { python: process.execPath, modelPath: dir, cudaPaths: [dir], workerPath: worker } });
  const controller = new AbortController(); const promise = provider.transcribe("x", { signal: controller.signal });
  for (let i = 0; i < 200; i++) { if (await readFile(marker, "utf8").catch(() => "")) break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(await readFile(marker, "utf8"), "ok"); controller.abort(); await assert.rejects(promise);
});
