// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { CEF_FRAME_LIMIT, CEF_RGB24_FRAME_LIMIT, cefFrameLimit, cefMetadataReader, CefTerminationError, cefProgressLines, requireCefTermination, renderCefLayers, runCef } from "../src/cef-render.ts";

test("espera experimental recusa helper antigo antes de iniciar captura", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-defer-compat-"));
  const previous = process.env.FRANKFRAMES_CEF_DEFER_SETTLE;
  const previousSettle = process.env.FRANKFRAMES_CEF_SETTLE_FRAMES;
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, 'console.log("FF_CEF_MARKER_RGB24_V1")');
    process.env.FRANKFRAMES_CEF_DEFER_SETTLE = "1";
    delete process.env.FRANKFRAMES_CEF_SETTLE_FRAMES;
    await assert.rejects(renderCefLayers({ executable: helper, total: 1, sparse: true,
      sources: [{}], viewport: { width: 1, height: 1 }, fps: { num: 30, den: 1 } } as Parameters<typeof renderCefLayers>[0]),
      /atualize o helper CEF para usar a espera experimental/);
  } finally {
    if (previous === undefined) delete process.env.FRANKFRAMES_CEF_DEFER_SETTLE; else process.env.FRANKFRAMES_CEF_DEFER_SETTLE = previous;
    if (previousSettle === undefined) delete process.env.FRANKFRAMES_CEF_SETTLE_FRAMES; else process.env.FRANKFRAMES_CEF_SETTLE_FRAMES = previousSettle;
    await rm(root, { recursive: true, force: true });
  }
});

test("CEF recusa shader que falhou mesmo quando o processo retorna sucesso", async () => {
  const root=await mkdtemp(join(tmpdir(),"ff-cef-shader-error-"));
  try {
    await copyFile(process.execPath,join(root,"ff-cef-supervisor.exe"));
    const helper=join(root,"helper.js");
    await writeFile(helper,"process.stderr.write(\"shaderc compile status 'error' (2 errors)\\nFailed executing hook, disabling\\n\")");
    await assert.rejects(runCef(helper,[],root,5000),/shader/i);
    await writeFile(helper,"process.stderr.write('shaderc compile status success (0 errors, 0 warnings)\\n')");
    await assert.doesNotReject(runCef(helper,[],root,5000));
  } finally {await rm(root,{recursive:true,force:true});}
});

test("trace incremental grava exatamente as linhas fragmentadas", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-trace-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js"), log = join(root, "trace.log");
    await writeFile(helper, `process.stdout.write('meta 0 '); setTimeout(() => process.stdout.write('{"video":{"clipId":"v"},"glass":[]}\\r\\nfinal\\n'), 20);`);
    const reader = cefMetadataReader(1), fd = openSync(log, "w");
    try {
      const result = await runCef(helper, [], root, 5000, undefined, reader.line, true, fd);
      assert.equal(result.stdout, "");
      assert.equal(reader.finish().length, 1);
    } finally { closeSync(fd); }
    assert.equal(await readFile(log, "utf8"), 'meta 0 {"video":{"clipId":"v"},"glass":[]}\r\nfinal\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("supervisor incremental processa mais de 64 MiB em linhas limitadas", { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-stream-large-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `const line='x'.repeat(4095)+'\\n';let n=0;function send(){while(n++<18000)if(!process.stdout.write(line))return process.stdout.once('drain',send)}send();`);
    let lines = 0;
    const result = await runCef(helper, [], root, 25000, undefined, () => { lines++; }, true);
    assert.equal(lines, 18000);
    assert.equal(result.stdout, "");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cancelar aguarda descendente que segura arquivo sem atingir processo externo", { timeout: 30000 }, async (t) => {
  if (process.platform !== "win32") return t.skip("Job Object disponível apenas no Windows");
  const supervisor = process.env.FRANKFRAMES_CEF_SUPERVISOR ?? resolve("out/cef-ebusy-build/Release/ff-cef-supervisor.exe");
  try { await readFile(supervisor); } catch { return t.skip("compile o supervisor CEF para executar este aceite"); }
  const root = await mkdtemp(join(tmpdir(), "ff-job-test-"));
  const held = join(root, "held");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(held);
  const executable = join(root, "node.exe");
  await copyFile(process.execPath, executable);
  await copyFile(supervisor, join(root, "ff-cef-supervisor.exe"));
  const outside = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  const controller = new AbortController();
  const script = `const {spawn}=require('child_process'); const fs=require('fs'); spawn(process.execPath,['-e',"const fs=require('fs');const fd=fs.openSync('video.mp4','w');fs.writeFileSync('ready','ok');setInterval(()=>fs.fstatSync(fd),1000)"],{cwd:process.argv[1],stdio:'ignore'}); setInterval(()=>{},1000)`;
  const execution = runCef(executable, ["-e", script, held], root, 20000, controller.signal);
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { await readFile(join(held, "ready")); ready = true; break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
    assert.ok(ready, "descendente iniciou e abriu video.mp4");
    controller.abort();
    await assert.rejects(execution, { name: "AbortError" });
    await rm(held, { recursive: true });
    assert.equal(outside.exitCode, null, "processo externo ao job permanece vivo");
  } finally {
    controller.abort(); await execution.catch(() => {});
    outside.kill(); await new Promise<void>((done) => outside.once("close", () => done()));
    await rm(root, { recursive: true, force: true });
  }
});

test("cancelamento real após textura CEF Vulkan libera o diretório", { timeout: 45000 }, async (t) => {
  if (process.platform !== "win32") return t.skip("CEF Vulkan disponível neste aceite apenas no Windows");
  const executable = process.env.FRANKFRAMES_CEF_TEST_EXE;
  if (!executable) return t.skip("informe FRANKFRAMES_CEF_TEST_EXE para executar o aceite GPU");
  const root = await mkdtemp(join(tmpdir(), "ff-cef-gpu-"));
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/page" ? `<body style="background:#39c"><script>window.__ff={ready:Promise.resolve(),seek:async()=>{},settle:async()=>{}};window.__ffCefProbeInspect=()=>({});</script>` : `<style>body{margin:0}iframe{border:0}</style><iframe id="composition" src="/page" width="64" height="64"></iframe>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  const child = spawn(resolve(executable, "..", "ff-cef-supervisor.exe"), [executable, `http://127.0.0.1:${port}/`, "64", "64", "1000", "30", "1"], { cwd: root, windowsHide: true, stdio: "pipe", env: { ...process.env, FRANKFRAMES_CEF_TRACE: "1" } });
  let output = "", error = "";
  try {
    await new Promise<void>((done, reject) => {
      const timer = setTimeout(() => reject(new Error(`GPU não iniciou: ${output} ${error}`)), 30000);
      child.stdout.on("data", (data: Buffer) => { output += data.toString(); if (/frame 0 Vulkan/.test(output)) { clearTimeout(timer); done(); } });
      child.stderr.on("data", (data: Buffer) => { error += data.toString(); });
      child.once("error", reject);
      child.once("close", (code) => { clearTimeout(timer); reject(new Error(`CEF encerrou com ${code} antes da textura: ${output} ${error}`)); });
    });
    const closed = new Promise<void>((done) => child.once("close", () => done()));
    child.stdin.end();
    await closed;
    assert.match(error, /(?:^|\r?\n)FF_CEF_JOB_TERMINATED_V1(?:\r?\n|$)/);
    assert.doesNotMatch(output + error, /OnPaint|software callbacks=[1-9]/i);
    assert.equal((await readdir(root)).filter(name => /^cef-root-\d+-\d+$/.test(name)).length, 1, "CEF deve usar raiz de cache exclusiva dentro da pasta de trabalho");
    await rm(root, { recursive: true });
  } finally {
    child.stdin.end();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

test("CEF cria raízes distintas para execuções sucessivas no mesmo diretório", { timeout: 45000 }, async t => {
  if (process.platform !== "win32") return t.skip("CEF Vulkan disponível neste aceite apenas no Windows");
  const executable = process.env.FRANKFRAMES_CEF_TEST_EXE;
  if (!executable) return t.skip("informe FRANKFRAMES_CEF_TEST_EXE para executar o aceite GPU");
  const root = await mkdtemp(join(tmpdir(), "ff-cef-raízes-"));
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/page" ? `<body style="background:#39c"><script>window.__ff={ready:Promise.resolve(),seek:async()=>{},settle:async()=>{}};window.__ffCefProbeInspect=()=>({});</script>` : `<style>body{margin:0}iframe{border:0}</style><iframe id="composition" src="/page" width="64" height="64"></iframe>`);
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as {port:number}).port;
  try {
    for (let i = 0; i < 2; i++) {
      const result = await runCef(executable, [`http://127.0.0.1:${port}/`, "64", "64", "1", "30", "1"], root, 15000);
      assert.match(result.stdout, /frames=1 .*software=0/);
      const roots = (await readdir(root)).filter(name => /^cef-root-\d+-\d+$/.test(name));
      assert.equal(roots.length, i + 1);
      for (const name of roots) assert.ok((await readdir(join(root, name))).length > 0, `raiz CEF vazia: ${name}`);
    }
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, {recursive:true, force:true});
  }
});

test("protocolo CEF recusa falha, prazo esgotado e supervisor antigo", () => {
  const marker = "FF_CEF_JOB_TERMINATED_V1\n";
  assert.throws(() => requireCefTermination(125, "falha ao encerrar job", false, "TEMP"), CefTerminationError);
  assert.throws(() => requireCefTermination(124, marker, true, "TEMP"), CefTerminationError);
  assert.doesNotThrow(() => requireCefTermination(0, "", false, "TEMP"));
  assert.throws(() => requireCefTermination(0, "", false, "TEMP", true), /temporários preservados em TEMP/);
  assert.throws(() => requireCefTermination(1, "", false, "TEMP"), CefTerminationError);
  assert.doesNotThrow(() => requireCefTermination(0, marker, false, "TEMP"));
  assert.doesNotThrow(() => requireCefTermination(124, marker, false, "TEMP"));
});

test("runCef aceita sucesso antigo e novo, mas exige marcador ao cancelar", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-protocol-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `if (process.argv[2] === "new") console.error("FF_CEF_JOB_TERMINATED_V1"); if (process.argv[2] === "wait") { console.log("ready"); process.stdin.resume(); process.stdin.on("end", () => process.exit(0)); }`);
    await runCef(helper, ["old"], root, 5000);
    await runCef(helper, ["new"], root, 5000);
    const controller = new AbortController();
    const execution = runCef(helper, ["wait"], root, 5000, controller.signal);
    setTimeout(() => controller.abort(), 500);
    await assert.rejects(execution, { code: "E_CEF_TERMINATION" });
    assert.ok(await readFile(helper), "temporários ainda existem");
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("progresso incremental preserva linhas fragmentadas, ordem e stdout", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-lines-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `process.stdout.write("meta 0 {}\\r\\nmeta "); setTimeout(() => { process.stdout.write("1 {}\\nmeta 1 {}\\nmeta 9 {}\\nmeta 2 {}\\n"); }, 30);`);
    const counts: number[] = [];
    const result = await runCef(helper, [], root, 5000, undefined, cefProgressLines("scan", 3, (_, count) => counts.push(count)));
    assert.deepEqual(counts, [1, 2, 3]);
    assert.match(result.stdout, /meta 9/);
    const encoded: number[] = [];
    const line = cefProgressLines("encode", 3, (_, count) => encoded.push(count));
    for (const value of ["encode-frame=1", "encode-frame=1", "encode-frame=3", "encode-frame=2", "encode-frame=3", "encode-frame=4"]) line(value);
    assert.deepEqual(encoded, [1, 3]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("prazo e cancelamento interrompem leitura sem publicar linhas posteriores", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-timeout-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `console.log("ready"); process.stdin.resume(); process.stdin.on("end", () => { console.log("late"); console.error("FF_CEF_JOB_TERMINATED_V1"); });`);
    for (const abort of [false, true]) {
      const controller = new AbortController();
      const lines: string[] = [];
      const execution = runCef(helper, [], root, abort ? 5000 : 300, controller.signal, (line) => { lines.push(line); if (abort && line === "ready") controller.abort(); });
      await assert.rejects(execution, abort ? { name: "AbortError" } : /prazo/);
      assert.deepEqual(lines, ["ready"]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("falha no callback encerra supervisor e preserva o erro", { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-callback-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `process.stdout.write("meta 0 {}\\nmeta 1 {}\\n"); process.stdin.resume(); process.stdin.on("end", () => { console.error("diagnostico\\nFF_CEF_JOB_TERMINATED_V1"); });`);
    const failure = new Error("callback falhou");
    let calls = 0;
    await assert.rejects(runCef(helper, [], root, 5000, undefined, () => { calls++; throw failure; }), (error: any) => error.cause === failure && /diagnostico/.test(error.stderr));
    assert.equal(calls, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("limite de stdout interrompe supervisor e conserva diagnóstico", { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-limit-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `const chunk = 'x'.repeat(1024*1024); let n=0; function send() { while(n++ < 70) if (!process.stdout.write(chunk)) return process.stdout.once('drain', send); } process.stdin.resume(); process.stdin.on('end', () => { console.error('diagnostico\\nFF_CEF_JOB_TERMINATED_V1'); process.exit(0); }); send();`);
    // A cópia do binário e o fluxo de 70 MiB levam ~14 s isolados; com a máquina carregada, 15 s apertava
    // antes do limite de stdout ser atingido. O prazo maior mantém o cenário do limite, não o de timeout.
    await assert.rejects(runCef(helper, [], root, 60000), (error: any) => /limite|código/.test(error.message) && /diagnostico/.test(error.stderr));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("falha no callback não esconde encerramento CEF não confirmado", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-unconfirmed-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `console.log('ready'); process.stdin.resume(); process.stdin.on('end', () => { console.error('sem marcador'); process.exit(0); });`);
    await assert.rejects(runCef(helper, [], root, 5000, undefined, () => { throw new Error('falha'); }), (error: any) => error instanceof CefTerminationError && /sem marcador/.test(error.message));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("negociação de capacidade preserva limite antigo e propaga erro e cancelamento", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-capability-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    const set = (body: string) => writeFile(helper, `console.error("FF_CEF_JOB_TERMINATED_V1"); ${body}`);
    await set('process.exit(2)');
    assert.equal(await cefFrameLimit(helper), CEF_FRAME_LIMIT);
    await set('console.log("FF_CEF_MARKER_RGB24_V1")');
    assert.equal(await cefFrameLimit(helper), CEF_RGB24_FRAME_LIMIT);
    await set('process.exit(7)');
    await assert.rejects(cefFrameLimit(helper), { code: 7 });
    await set('process.stdin.resume()');
    const controller = new AbortController();
    const execution = cefFrameLimit(helper, controller.signal);
    setTimeout(() => controller.abort(), 300);
    await assert.rejects(execution, { name: "AbortError" });
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("inspeção incremental valida ordem, duplicados e ausência", () => {
  const valid = (i: number) => `meta ${i} {"video":{"clipId":"v"},"glass":[]}`;
  const reader = cefMetadataReader(2);
  reader.line(valid(0));
  assert.throws(() => reader.line(valid(0)), /fora de ordem/);
  assert.throws(() => reader.finish(), /1 de 2/);
  reader.line(valid(1));
  assert.equal(reader.finish().length, 2);
  assert.throws(() => reader.line(valid(2)), /fora de ordem/);
});

test("supervisor reconstitui linhas fragmentadas sem acumular saída", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-cef-stream-"));
  try {
    await copyFile(process.execPath, join(root, "ff-cef-supervisor.exe"));
    const helper = join(root, "helper.js");
    await writeFile(helper, `process.stdout.write('meta 0 {"video":'); setTimeout(() => { process.stdout.write('{"clipId":"v"},"glass":[]}\\n'); for(let i=0;i<100000;i++) process.stdout.write('log '.repeat(20)+'\\n'); console.error('FF_CEF_JOB_TERMINATED_V1'); }, 20);`);
    const reader = cefMetadataReader(1);
    const result = await runCef(helper, [], root, 15000, undefined, reader.line, true);
    assert.equal(result.stdout, "");
    assert.equal(reader.finish().length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("inspeção incremental com CEF Vulkan real", { timeout: 45000 }, async (t) => {
  const executable = process.env.FRANKFRAMES_CEF_TEST_EXE;
  if (process.platform !== "win32" || !executable) return t.skip("informe FRANKFRAMES_CEF_TEST_EXE no Windows");
  const root = await mkdtemp(join(tmpdir(), "ff-cef-scan-"));
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/page" ? `<body style="background:#39c"><script>window.__ff={ready:Promise.resolve(),seek:async()=>{},settle:async()=>{}};window.__ffCefProbeInspect=()=>({video:{clipId:"v"},glass:[]});</script>` : `<style>body{margin:0}iframe{border:0}</style><iframe id="composition" src="/page" width="64" height="64"></iframe>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const port = (server.address() as { port: number }).port;
    const reader = cefMetadataReader(10);
    const result = await runCef(executable, [`http://127.0.0.1:${port}/`, "64", "64", "10", "30", "1", "--scan"], root, 30000, undefined, reader.line, true);
    assert.equal(reader.finish().length, 10);
    assert.equal(result.stdout, "");
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
