import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, copyFile, appendFile, readdir, writeFile, access, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireProxyPublicationLock, generateProxy, ProxyError } from "../src/proxy.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { physicalVideoGpuPolicy } from "../src/video-gpu-policy.ts";

test("aceite CUDA: proxy preserva a orientação de um MOV e reutiliza o AV1", { timeout: 90000 }, async t => {
  const fixture = process.env.FRANKFRAMES_PROXY_ROTATED_VIDEO;
  if (!fixture) return t.skip("defina FRANKFRAMES_PROXY_ROTATED_VIDEO para um MOV com rotação");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-proxy-rotation-", async dir => {
    const source = join(dir, "original.mov");
    execFileSync(pair.ffmpeg, ["-v", "error", "-xerror", "-nofind_stream_info", "-i", fixture, "-map", "0:v:0",
      "-map", "0:a:0", "-t", "2", "-c", "copy", source], { windowsHide: true });
    const tracks = (path: string) => (JSON.parse(execFileSync(pair.ffprobe, ["-v", "error", "-nofind_stream_info",
      "-show_entries", "stream=codec_type,codec_name,width,height:stream_side_data=rotation", "-of", "json", path],
    { encoding: "utf8", windowsHide: true })) as {
      streams: Array<{ codec_type: string; codec_name: string; width?: number; height?: number; side_data_list?: Array<{ rotation?: number }> }>;
    }).streams;
    const before = await readFile(source);
    const options = { ...pair, source, cacheDir: join(dir, "cache") };
    const result = await generateProxy(options);
    assert.equal(result.route, "nvidia");
    assert.equal(result.cached, false);
    const output = tracks(result.file);
    const original = tracks(source).find(track => track.codec_type === "video")!;
    const proxy = output.find(track => track.codec_type === "video")!;
    assert.equal(proxy.codec_name, "av1");
    assert.equal(output.find(track => track.codec_type === "audio")?.codec_name, "aac");
    const rotation = original.side_data_list?.find(item => item.rotation !== undefined)?.rotation;
    assert.ok(rotation === -90 || rotation === 90, "a amostra deve ter rotação de 90 graus");
    assert.equal(proxy.side_data_list?.find(item => item.rotation !== undefined)?.rotation, rotation);
    assert.ok(Math.abs(proxy.width! / proxy.height! - original.width! / original.height!) < 0.01);
    assert.ok(proxy.width! <= 960);
    assert.deepEqual(await readFile(source), before);
    assert.deepEqual(await generateProxy(options), { ...result, cached: true });
  });
});

test("aceite CUDA: proxy limita o lado maior sem ampliar fontes menores", { timeout: 90000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("ative FRANKFRAMES_GPU_ACCEPTANCE=1");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-proxy-bounds-", async dir => {
    for (const [input, expected] of [["1080x1920", [540, 960]], ["256x448", [256, 448]]] as const) {
      const source = join(dir, input + ".mp4");
      execFileSync(pair.ffmpeg, ["-v", "error", "-xerror", "-init_hw_device", "cuda=ffgpu", "-filter_hw_device", "ffgpu",
        "-f", "lavfi", "-i", `color=c=blue:s=${input}:r=12:d=0.25`, "-vf", "format=nv12,hwupload",
        "-c:v", "av1_nvenc", source], { windowsHide: true });
      const proxy = await generateProxy({ ...pair, source, cacheDir: join(dir, "cache") });
      assert.equal(proxy.route, "nvidia");
      const { streams: [track] } = JSON.parse(execFileSync(pair.ffprobe, ["-v", "error", "-nofind_stream_info",
        "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", proxy.file], { encoding: "utf8", windowsHide: true }));
      assert.deepEqual([track.width, track.height], expected);
    }
  });
});

test("limite temporário rejeita geração sem apagar temporário alheio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy-temp-limit-"));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir, "source.mp4");
    const cacheDir = join(dir, "cache");
    await mkdir(join(cacheDir, ".other.partial"), { recursive: true });
    await writeFile(join(cacheDir, ".other.partial", "active"), "preservado");
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10:duration=1", "-c:v", await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4", source]);
    await assert.rejects(generateProxy({ source, cacheDir, ffmpeg, ffprobe, maxTemporaryBytes: 1 }), (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_LIMIT");
    assert.equal(await readFile(join(cacheDir, ".other.partial", "active"), "utf8"), "preservado");
    assert.deepEqual((await readdir(cacheDir)).filter((name) => name.endsWith(".partial")), [".other.partial"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("proxy real preserva fonte, reutiliza cache e invalida mudança", async () => {
  const dir = await mkdtemp(join(tmpdir(), "frank proxy "));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir, "vídeo original.mp4");
    const cacheDir = join(dir, "cache separado");
    const fixtureEncoder = await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4";
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10", "-t", "1", "-c:v", fixtureEncoder, source]);
    const original = await readFile(source);
    const first = await generateProxy({ source, cacheDir, ffmpeg, ffprobe });
    assert.equal(first.cached, false);
    const encoded = execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "default=nw=1:nk=1", first.file], { encoding: "utf8" }).trim();
    assert.equal(encoded, "av1");
    assert.deepEqual(await readFile(source), original);
    const second = await generateProxy({ source, cacheDir, ffmpeg, ffprobe });
    assert.equal(second.cached, true);
    assert.equal(second.file, first.file);
    const other = join(dir, "cópia.mp4");
    await copyFile(source, other);
    const copy = await generateProxy({ source: other, cacheDir, ffmpeg, ffprobe });
    assert.notEqual(copy.key, first.key);
    await appendFile(source, Buffer.from("alterado"));
    const changed = await generateProxy({ source, cacheDir, ffmpeg, ffprobe });
    assert.notEqual(changed.key, first.key);
    await writeFile(first.file, "cache quebrado");
    await assert.rejects(generateProxy({ source: other, cacheDir, ffmpeg, ffprobe, signal: AbortSignal.abort() }), (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_CANCELED");
    const pristine = join(dir, "outra fonte.mp4");
    await writeFile(pristine, original);
    const pristineResult = await generateProxy({ source: pristine, cacheDir, ffmpeg, ffprobe });
    await writeFile(pristineResult.file, "cache quebrado");
    await assert.rejects(generateProxy({ source: pristine, cacheDir, ffmpeg, ffprobe }), (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_CACHE" && error.hint.includes(pristineResult.file.slice(0, -"proxy.mp4".length).replace(/[\\/]$/, "")) && !error.hint.includes("proxy.mp4"));
    const running = new AbortController();
    const timer = setTimeout(() => running.abort(), 20);
    try {
      await assert.rejects(generateProxy({ source: pristine, cacheDir: join(dir, "cancelado"), ffmpeg, ffprobe, signal: running.signal }), (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_CANCELED");
    } finally { clearTimeout(timer); }
    const controller = new AbortController(); controller.abort();
    await assert.rejects(generateProxy({ source, cacheDir, ffmpeg, ffprobe, signal: controller.signal }), (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_CANCELED");
    assert.equal((await readdir(cacheDir)).some((name) => name.includes("partial")), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("proxy ativo detecta alteração e limpa arquivo após cancelamento", async (t) => {
  const fixture = process.env.FRANKFRAMES_PROXY_TEST_VIDEO ?? "C:/Users/rober/Downloads/video-teste.mp4";
  try { await access(fixture); } catch { t.skip("defina FRANKFRAMES_PROXY_TEST_VIDEO para um vídeo real"); return; }
  const dir = await mkdtemp(join(tmpdir(), "proxy ativo "));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    for (const action of ["change", "cancel"] as const) {
      const source = join(dir, `${action}.mp4`);
      const cacheDir = join(dir, action);
      await copyFile(fixture, source);
      const controller = new AbortController();
      const job = generateProxy({ source, cacheDir, ffmpeg, ffprobe, signal: controller.signal });
      const observed = job.then(() => null, (error: unknown) => error);
      let started = false;
      for (let i = 0; i < 1000; i++) {
        const files = await readdir(cacheDir).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
        if (files.some((name) => name.includes("partial"))) { started = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.ok(started, "FFmpeg não criou saída temporária a tempo");
      if (action === "cancel") controller.abort();
      else await appendFile(source, Buffer.from("alteração durante o job"));
      const error = await observed;
      assert.ok(error instanceof ProxyError);
      assert.equal(error.code, action === "cancel" ? "E_PROXY_CANCELED" : "E_PROXY_CHANGED");
      assert.deepEqual(await readdir(cacheDir), []);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("codec sem NVDEC falha com diagnóstico em GPU NVIDIA", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "proxy codec "));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir, "ffv1.mkv");
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10", "-t", "1", "-c:v", "ffv1", source]);
    try {
      const result = await generateProxy({ source, cacheDir: join(dir, "cache"), ffmpeg, ffprobe });
      if (result.route === "cpu") { t.skip("sem GPU NVIDIA"); return; }
      assert.fail("FFV1 não deveria ser decodificado por NVDEC");
    } catch (error) {
      if (error instanceof ProxyError && (error.code === "E_PROXY_GPU_PROBE" || (error.code === "E_PROXY_GPU_UNSUPPORTED" && !error.message.includes("ffv1")))) { t.skip("GPU NVIDIA não detectada"); return; }
      assert.ok(error instanceof ProxyError && error.code === "E_PROXY_GPU_UNSUPPORTED" && error.message.includes("ffv1"));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("cache rejeita outro vídeo válido e publicação concorrente é íntegra", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy corrida "));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir, "source.mp4");
    const other = join(dir, "other.mp4");
    for (const [file, color] of [[source, "red"], [other, "blue"]] as const)
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=${color}:size=320x180:rate=10:duration=1`, "-c:v", await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4", file]);
    const options = { source, cacheDir: join(dir, "cache"), ffmpeg, ffprobe };
    const [a, b] = await Promise.all([generateProxy(options), generateProxy(options)]);
    assert.equal(a.file, b.file);
    assert.equal((await generateProxy(options)).cached, true);
    await copyFile(other, a.file);
    await assert.rejects(generateProxy(options), (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_CACHE");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("cancelar um publicador não remove o resultado concorrente", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy cancel corrida "));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir, "source.mp4");
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=3", "-c:v", await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4", source]);
    const options = { source, cacheDir: join(dir, "cache"), ffmpeg, ffprobe };
    const controller = new AbortController();
    const canceledJob = generateProxy({ ...options, signal: controller.signal }).then(() => null, (error: unknown) => error);
    const winner = generateProxy(options);
    for (let i = 0; i < 500; i++) {
      const files = await readdir(options.cacheDir).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
      if (files.some((name) => name.endsWith(".partial"))) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    controller.abort();
    const error = await canceledJob;
    assert.ok(error instanceof ProxyError && error.code === "E_PROXY_CANCELED");
    const result = await winner;
    assert.equal((await generateProxy(options)).file, result.file);
    assert.equal((await readdir(options.cacheDir)).some((name) => name.endsWith(".partial")), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

 test("limite de cache impede publicação e preserva entradas existentes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy limite "));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir, "source.mp4");
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10:duration=1", "-c:v", await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4", source]);
    const options = { source, cacheDir: join(dir, "cache"), ffmpeg, ffprobe, maxCacheBytes: 1 };
    await assert.rejects(generateProxy(options), (error: unknown) => error instanceof ProxyError && error.code === "E_PROXY_LIMIT");
    assert.deepEqual(await readdir(options.cacheDir), [".publish-lock.sqlite"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

 test("NVDEC recusa proxy AV1 abaixo da altura mínima sem recorrer à CPU", async (t) => {
  if (process.platform !== "win32") { t.skip("teste de limite NVDEC nesta máquina Windows"); return; }
  const dir = await mkdtemp(join(tmpdir(), "proxy nvdec "));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const source = join(dir, "small.mp4");
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10:duration=1", "-c:v", await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4", source]);
    try {
      const result = await generateProxy({ source, cacheDir: join(dir, "cache"), ffmpeg, ffprobe });
      if (result.route === "cpu") { t.skip("sem GPU NVIDIA"); return; }
      assert.fail("NVDEC deveria recusar este tamanho");
    } catch (error) {
      if (error instanceof ProxyError && (error.code === "E_PROXY_GPU_PROBE" || (error.code === "E_PROXY_GPU_UNSUPPORTED" && error.message.includes("GPU física sem rota suportada")))) { t.skip("GPU NVIDIA indisponível"); return; }
      assert.ok(error instanceof ProxyError && error.code === "E_PROXY_VALIDATE" && error.message.includes("nvidia"));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("proxy preserva diagnóstico da política de licença", () => {
  const script = `import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const policy = await import('@frankframes/encode');
mock.module('@frankframes/encode', { namedExports: { ...policy, detectFfmpeg: async () => ({ binary: 'ffmpeg', version: 'test', configuration: ['--enable-gpl'], encoders: [] }) } });
const { generateProxy } = await import(${JSON.stringify(new URL('../src/proxy.ts', import.meta.url).href)});
const dir = await mkdtemp(join(tmpdir(), 'proxy-license-'));
try {
  const source = join(dir, 'source'); await writeFile(source, 'video');
  await assert.rejects(generateProxy({ source, cacheDir: join(dir, 'cache'), ffmpeg: 'fake', ffprobe: 'fake' }), e => e instanceof policy.EncodePolicyError && e.code === 'E_FFMPEG_GPL');
} finally { await rm(dir, { recursive: true, force: true }); }`;
  execFileSync(process.execPath, ["--experimental-test-module-mocks", "--input-type=module", "-e", script], { stdio: "pipe" });
});

test("EDT-127: proxy dentro da vaga já adquirida não lê a fonte duas vezes antes do probe", () => {
  const script = `import {mock} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,relative,isAbsolute,sep} from 'node:path';
const dir=await mkdtemp(join(tmpdir(),'ff-proxy-slot-hash-'));const source=join(dir,'source.mp4');await writeFile(source,'amostra');
process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=dir;
const fs=await import('node:fs');let reads=0;
mock.module('node:fs',{namedExports:{...fs,createReadStream:(file,...args)=>{if(file===source)reads++;return fs.createReadStream(file,...args)}}});
const policy=await import('@frankframes/encode');
mock.module('@frankframes/encode',{namedExports:{...policy,detectFfmpeg:async()=>{throw new Error('probe interrompido')}}});
const {generateProxy}=await import(${JSON.stringify(new URL('../src/proxy.ts', import.meta.url).href)});
const {withVideoGpuSlot}=await import(${JSON.stringify(new URL('../src/gpu-slot.ts', import.meta.url).href)});
try {await assert.rejects(withVideoGpuSlot(()=>generateProxy({source,cacheDir:join(dir,'cache'),ffmpeg:'fake',ffprobe:'fake'})),{code:'E_PROXY_IO'});assert.equal(reads,1);}
finally {const p=relative(await realpath(tmpdir()),await realpath(dir));assert.ok(p && !isAbsolute(p) && p!=='..' && !p.startsWith('..'+sep));await rm(dir,{recursive:true,force:true});}`;
  execFileSync(process.execPath,["--experimental-test-module-mocks","--input-type=module","-e",script],{stdio:"pipe"});
});

test("EDT-127: proxy revalida fonte se a reserva inicial expirar durante a leitura", () => {
  const script=`import {mock} from 'node:test';import assert from 'node:assert/strict';import {Readable} from 'node:stream';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,relative,isAbsolute,sep} from 'node:path';
const dir=await mkdtemp(join(tmpdir(),'ff-proxy-expired-slot-'));const source=join(dir,'source.mp4');await writeFile(source,'original');process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=dir;
const fs=await import('node:fs');let reads=0;const readDone=Promise.withResolvers(),resume=Promise.withResolvers(),waiting=Promise.withResolvers();
mock.module('node:fs',{namedExports:{...fs,createReadStream:(file,...args)=>{const inner=fs.createReadStream(file,...args);if(file!==source)return inner;const count=++reads;
  return Readable.from((async function*(){for await(const chunk of inner)yield chunk;if(count===1){readDone.resolve();await resume.promise;}})());}}});
const sqlite=await import('node:sqlite');const exec=sqlite.DatabaseSync.prototype.exec;
sqlite.DatabaseSync.prototype.exec=function(sql){try{return exec.call(this,sql)}catch(e){if(sql==='BEGIN IMMEDIATE' && ((e.errcode&255)===5 || (e.errcode&255)===6))waiting.resolve();throw e;}};
const {generateProxy}=await import(${JSON.stringify(new URL('../src/proxy.ts', import.meta.url).href)});
const {withVideoGpuSlot}=await import(${JSON.stringify(new URL('../src/gpu-slot.ts', import.meta.url).href)});
const held=Promise.withResolvers(),release=Promise.withResolvers();let job;
try {
  await withVideoGpuSlot(async()=>{job=generateProxy({source,cacheDir:join(dir,'cache'),ffmpeg:'fake',ffprobe:'fake'}).then(()=>null,e=>e);await readDone.promise;});
  const holder=withVideoGpuSlot(async()=>{held.resolve();await release.promise;});await held.promise;resume.resolve();
  await Promise.race([waiting.promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error('não aguardou nova vaga')),5000))]);
  await writeFile(source,'alterado');release.resolve();await holder;
  const error=await job;assert.equal(error?.code,'E_PROXY_CHANGED');assert.equal(reads,2);
} finally {resume.resolve();release.resolve();const p=relative(await realpath(tmpdir()),await realpath(dir));assert.ok(p && !isAbsolute(p) && p!=='..' && !p.startsWith('..'+sep));await rm(dir,{recursive:true,force:true});}`;
  execFileSync(process.execPath,["--experimental-test-module-mocks","--input-type=module","-e",script],{stdio:"pipe",timeout:15000});
});

test("publicadores de fontes distintas disputam uma vaga no cache", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy-vaga-"));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const sources = [join(dir, "a.mp4"), join(dir, "b.mp4")];
    for (const [i, source] of sources.entries())
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=${i ? "blue" : "red"}:size=320x180:rate=10:duration=1`, "-c:v", await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4", source]);
    const cacheDir = join(dir, "cache");
    const results = await Promise.allSettled(sources.map((source) => generateProxy({ source, cacheDir, ffmpeg, ffprobe, maxCacheEntries: 1 })));
    const success = results.filter((result) => result.status === "fulfilled");
    const failure = results.filter((result) => result.status === "rejected");
    assert.equal(success.length, 1);
    assert.equal(failure.length, 1);
    assert.ok(failure[0]?.status === "rejected" && failure[0].reason instanceof ProxyError && failure[0].reason.code === "E_PROXY_LIMIT");
    const entries = await readdir(cacheDir);
    assert.equal(entries.filter((name) => /^[a-f0-9]{64}$/.test(name)).length, 1);
    assert.equal(entries.some((name) => name.endsWith(".partial")), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("fonte alterada durante espera do lock não publica nem reutiliza concorrente", { timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy-lock-change-"));
  try {
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    for (const winner of [false, true]) {
      const source = join(dir, `source-${winner}.mp4`);
      const cacheDir = join(dir, `cache-${winner}`);
      await mkdir(cacheDir);
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10:duration=1", "-c:v", await physicalVideoGpuPolicy("PROXY") === "nvidia" ? "h264_nvenc" : "mpeg4", source]);
      const release = await acquireProxyPublicationLock(cacheDir);
      const script = `import { DatabaseSync } from 'node:sqlite';
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function(sql) { try { return exec.call(this, sql); } catch (e) { if (sql === 'BEGIN IMMEDIATE' && e.errcode === 5) console.log('WAITING'); throw e; } };
const { generateProxy } = await import(${JSON.stringify(new URL('../src/proxy.ts', import.meta.url).href)});
try { await generateProxy(JSON.parse(process.argv[1])); console.log('SUCCESS'); } catch (e) { console.log('ERROR:' + e.code); }`;
      const child = spawn(process.execPath, ["--experimental-test-module-mocks", "--input-type=module", "-e", script, JSON.stringify({ source, cacheDir, ffmpeg, ffprobe })], { stdio: ["ignore", "pipe", "pipe"] });
      let output = ""; let errors = "";
      child.stderr.setEncoding("utf8"); child.stderr.on("data", (chunk: string) => { errors += chunk; });
      const waiting = new Promise<void>((resolve, reject) => {
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => { output += chunk; if (output.includes("WAITING")) resolve(); });
        child.once("exit", () => reject(new Error(`processo encerrou antes do lock: ${output} ${errors}`)));
      });
      try {
        await waiting;
        if (winner) {
          let partial: string | undefined;
          for (let attempt = 0; attempt < 100 && partial === undefined; attempt++) {
            partial = (await readdir(cacheDir)).find((name) => name.endsWith(".partial"));
            if (partial === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
          }
          assert.ok(partial);
          // Simula outro publicador que venceu enquanto este processo aguardava.
          const { createHash } = await import("node:crypto");
          const { realpath, stat } = await import("node:fs/promises");
          const real = await realpath(source); const st = await stat(real, { bigint: true });
          const initial = JSON.stringify({ real, metadata: [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].map(String), hash: createHash("sha256").update(await readFile(real)).digest("hex") });
          // A rota é conhecida pelo resultado do inventário físico nesta execução.
          const route = process.platform === "win32" && execFileSync("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).PNPDeviceID"], { encoding: "utf8" }).includes("VEN_10DE") ? "nvidia" : "cpu";
          const key = createHash("sha256").update(JSON.stringify({ version: 5, initial, selected: route })).digest("hex");
          await mkdir(join(cacheDir, key));
          await copyFile(join(cacheDir, partial, "proxy.mp4"), join(cacheDir, key, "proxy.mp4"));
          await copyFile(join(cacheDir, partial, "sha256"), join(cacheDir, key, "sha256"));
        }
        await appendFile(source, "changed while waiting");
      } finally { release(); }
      const exit = await new Promise<number | null>((resolve) => child.once("close", resolve));
      assert.equal(exit, 0, errors);
      assert.match(output, /ERROR:E_PROXY_CHANGED/);
      const entries = (await readdir(cacheDir)).filter((name) => /^[a-f0-9]{64}$/.test(name));
      assert.equal(entries.length, winner ? 1 : 0);
      assert.equal((await readdir(cacheDir)).some((name) => name.endsWith(".partial")), false);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
