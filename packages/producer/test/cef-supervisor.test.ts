// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { CefTerminationError, requireCefTermination, runCef } from "../src/cef-render.ts";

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
    await rm(root, { recursive: true });
  } finally {
    child.stdin.end();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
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
