import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFaceAnalyzer } from "../src/face-analysis.ts";

test("reutiliza somente fonte e intervalo iguais e exige GPU no reuso", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-test-"));
  try {
    const file = join(dir, "video.mp4");
    await writeFile(file, "primeira fonte");
    let calls = 0;
    let gpu = true;
    const analyze = createFaceAnalyzer({
      modelId: "modelo-a", cacheDir: join(dir, "cache"),
      checkGpu: async () => { if (!gpu) throw new Error("sem GPU"); return "GPU atual"; },
      analyze: async (snapshot, start, duration) => {
        calls++;
        return { aspect: 2, duration: duration ?? 1, adapter: "GPU original", samples: Array.from({ length: Math.ceil((duration ?? 1) / 0.25) }, (_, index) => ({ time: index * 0.25, faces: [{ x: 1, y: 0, width: 1, height: 1, score: 1 }] })) };
      },
    });
    const first = await analyze(file, 0, 1);
    first.samples[0]!.faces[0]!.x = -1;
    assert.notEqual((await analyze(file, 0, 1)).samples[0]!.faces[0]!.x, -1);
    assert.equal(calls, 1);
    gpu = false;
    await assert.rejects(analyze(file, 0, 1), /sem GPU/);
    gpu = true;
    await analyze(file, 0.25, 1);
    await analyze(file, 0, 2);
    await writeFile(file, "outra fonte");
    await analyze(file, 0, 1);
    assert.equal(calls, 4);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("cancelar um consumidor preserva a análise compartilhada", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-abort-"));
  try {
    const file = join(dir, "video.mp4"); await writeFile(file, "fonte");
    let start!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { start = resolve; });
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let calls = 0, workerSignal: AbortSignal | undefined;
    const analyzer = createFaceAnalyzer({ modelId: "a", cacheDir: join(dir, "cache"), checkGpu: async () => "GPU",
      analyze: async (_file, _start, _duration, signal) => { calls++; workerSignal = signal; start(); await barrier; signal?.throwIfAborted(); return { aspect: 2, duration: 1, adapter: "GPU", samples: Array.from({ length: 4 }, (_, i) => ({ time: i * 0.25, faces: [] })) }; } });
    const controller = new AbortController();
    const cancelled = analyzer(file, 0, 1, controller.signal);
    const retained = analyzer(file, 0, 1);
    await entered;
    await new Promise(resolve => setTimeout(resolve, 30));
    controller.abort();
    await assert.rejects(cancelled, error => error instanceof Error && error.name === "AbortError");
    assert.equal(workerSignal?.aborted, false);
    release();
    assert.equal((await retained).duration, 1);
    assert.equal(calls, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("cancelar último consumidor interrompe o trabalho sem publicar cache", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-abort-"));
  try {
    const file = join(dir, "video.mp4"), cacheDir = join(dir, "cache"); await writeFile(file, "fonte");
    let start!: () => void, stopped!: () => void, releaseCleanup!: () => void;
    const entered = new Promise<void>(resolve => { start = resolve; });
    const stoppedPromise = new Promise<void>(resolve => { stopped = resolve; });
    const cleanup = new Promise<void>(resolve => { releaseCleanup = resolve; });
    const analyzer = createFaceAnalyzer({ modelId: "a", cacheDir, checkGpu: async () => "GPU",
      analyze: async (_file, _start, _duration, signal) => {
        start();
        await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), { once: true }));
        stopped(); await cleanup; throw signal!.reason;
      } });
    const controller = new AbortController();
    const pending = analyzer(file, 0, 1, controller.signal);
    let finished = false;
    void pending.then(() => { finished = true; }, () => { finished = true; });
    await entered; controller.abort();
    await stoppedPromise;
    await Promise.resolve(); assert.equal(finished, false);
    releaseCleanup();
    await assert.rejects(pending, error => error instanceof Error && error.name === "AbortError");
    assert.deepEqual(await readdir(cacheDir).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error)), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("persiste entre instâncias, isola modelo e reúne concorrência", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-test-"));
  try {
    const file = join(dir, "video.mp4");
    await writeFile(file, "fonte");
    let calls = 0;
    const deps = {
      modelId: "a", cacheDir: join(dir, "cache"), checkGpu: async () => "GPU",
      analyze: async () => { calls++; await new Promise((resolve) => setTimeout(resolve, 30));
        return { aspect: 2, duration: 1, adapter: "GPU", samples: Array.from({ length: 4 }, (_, index) => ({ time: index * 0.25, faces: [] })) }; },
    };
    const analyzer = createFaceAnalyzer(deps);
    await Promise.all(Array.from({ length: 8 }, () => analyzer(file, 0, 1)));
    assert.equal(calls, 1);
    await createFaceAnalyzer(deps)(file, 0, 1);
    assert.equal(calls, 1);
    await createFaceAnalyzer({ ...deps, modelId: "b" })(file, 0, 1);
    assert.equal(calls, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("rejeita fonte alterada durante a análise", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-test-"));
  try {
    const file = join(dir, "video.mp4");
    await writeFile(file, "original");
    const analyzer = createFaceAnalyzer({ modelId: "a", cacheDir: join(dir, "cache"), checkGpu: async () => "GPU",
      analyze: async () => { await writeFile(file, "alterada"); return { aspect: 2, duration: 1, adapter: "GPU", samples: Array.from({ length: 4 }, (_, index) => ({ time: index * 0.25, faces: [] })) }; } });
    await assert.rejects(analyzer(file, 0, 1), /fonte mudou/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("descarta cache corrompido ou expirado e preserva chamadas concorrentes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-test-"));
  try {
    const file = join(dir, "video.mp4"), cacheDir = join(dir, "cache");
    await writeFile(file, "fonte");
    let calls = 0;
    const analyzer = createFaceAnalyzer({ modelId: "a", cacheDir, checkGpu: async () => "GPU",
      analyze: async () => { calls++; await new Promise((resolve) => setTimeout(resolve, 10));
        return { aspect: 2, duration: 1, adapter: "GPU", samples: Array.from({ length: 4 }, (_, index) => ({ time: index * 0.25, faces: [] })) }; } });
    await analyzer(file, 0, 1);
    const cache = join(cacheDir, (await readdir(cacheDir)).find((name) => name.endsWith(".json"))!);
    for (const broken of ["{", JSON.stringify({ aspect: 2, duration: 1, adapter: "GPU", samples: [{ time: 0, faces: [null] }, { time: 0.25, faces: [] }, { time: 0.5, faces: [] }, { time: 0.75, faces: [] }] })]) {
      await writeFile(cache, broken);
      await Promise.all(Array.from({ length: 8 }, () => analyzer(file, 0, 1)));
    }
    assert.equal(calls, 3);
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await utimes(cache, old, old);
    await analyzer(file, 0, 1);
    assert.equal(calls, 4);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("invalida cache após alteração do mesmo tamanho com mtime restaurado", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-test-"));
  try {
    const file = join(dir, "video.mp4");
    await writeFile(file, "original");
    const fixed = new Date("2020-01-01T00:00:00Z");
    await utimes(file, fixed, fixed);
    let calls = 0;
    const analyzer = createFaceAnalyzer({ modelId: "a", cacheDir: join(dir, "cache"), checkGpu: async () => "GPU",
      analyze: async () => { calls++; return { aspect: 2, duration: 1, adapter: "GPU", samples: Array.from({ length: 4 }, (_, index) => ({ time: index * 0.25, faces: [] })) }; } });
    await analyzer(file, 0, 1);
    await writeFile(file, "alterada");
    await utimes(file, fixed, fixed);
    await analyzer(file, 0, 1);
    assert.equal(calls, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("rejeita todas as análises concorrentes quando a fonte muda", async () => {
  const dir = await mkdtemp(join(tmpdir(), "face-test-"));
  try {
    const file = join(dir, "video.mp4");
    await writeFile(file, "original");
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    let waiting = 0;
    const analyzer = createFaceAnalyzer({ modelId: "a", cacheDir: join(dir, "cache"),
      checkGpu: async () => { if (++waiting === 8) started(); await barrier; return "GPU"; },
      analyze: async () => ({ aspect: 2, duration: 1, adapter: "GPU", samples: Array.from({ length: 4 }, (_, index) => ({ time: index * 0.25, faces: [] })) }) });
    await analyzer(file, 0, 1);
    const outcomes = Promise.allSettled(Array.from({ length: 8 }, () => analyzer(file, 0, 1)));
    await entered;
    await writeFile(file, "alterada");
    release();
    const results = await outcomes;
    assert.ok(results.every((result) => result.status === "rejected" && /fonte mudou/.test(String(result.reason))));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
