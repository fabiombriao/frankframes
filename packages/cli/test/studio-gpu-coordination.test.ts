// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { runStudioPrimary, runStudioProxy } from "../src/studio-proxy.ts";
import { withStudioGpuSlot } from "../src/studio-gpu-slot.ts";

const moduleUrl = new URL("../src/studio-proxy.ts", import.meta.url).href;

test("EDT-103: vaga aninhada não trava e contexto encerrado não libera acesso indevido", { timeout: 10000 }, async () => {
  await withTempDir("ff-gpu-nested-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const trigger = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let late!: Promise<void>;
    try {
      await withStudioGpuSlot(async () => {
        assert.equal(await withStudioGpuSlot(async () => 42), 42);
        late = trigger.promise.then(() => withStudioGpuSlot(async () => { entered.resolve(); }));
      });
      const holder = withStudioGpuSlot(async () => { held.resolve(); await release.promise; });
      await held.promise;
      trigger.resolve();
      const early = await Promise.race([entered.promise.then(() => true), delay(350).then(() => false)]);
      assert.equal(early, false);
      release.resolve(); await holder; await late;
    } finally {
      release.resolve(); trigger.resolve();
      if (late) await Promise.allSettled([late]);
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-103: API pública de render aguarda a vaga ocupada pelo Studio", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-producer-wait-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const code = `import { renderComposition } from '@frankframes/producer';
      process.stdout.write('started');
      try { await renderComposition({entry: process.argv[1], outPath: process.argv[2]}); process.exit(7); }
      catch (error) { process.stderr.write(String(error.code || error)); process.exit(0); }`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, join(directory, "missing.html"), join(directory, "output.mp4")], {
      env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let stderr = ""; child.stderr!.on("data", data => { stderr += String(data); });
    const ended = once(child, "exit");
    try {
      await Promise.race([once(child.stdout!, "data"), ended.then(() => { throw new Error(`API encerrou antes de iniciar: ${stderr}`); })]);
      await delay(2000);
      assert.equal(child.exitCode, null, `API não aguardou a vaga: ${stderr}`);
      release.resolve(); await holder;
      assert.equal((await ended)[0], 0);
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (child.exitCode === null && child.signalCode === null) { child.kill(); await ended; }
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-133: API pública de rastreio aguarda GPU ocupada pelo Studio", { timeout: 15000 }, async () => {
  await withTempDir("ff-gpu-face-api-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; }); await entered.promise;
    const code = `import { analyzeFaces } from '@frankframes/producer'; process.stdout.write('started');
      try { await analyzeFaces(process.argv[1],0,1); process.exit(7); } catch { process.exit(0); }`;
    const child = spawn(process.execPath,["--input-type=module","-e",code,join(directory,"ausente.mp4")],{
      env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},stdio:["ignore","pipe","pipe"],windowsHide:true,
    });
    let stderr=""; child.stderr!.on("data",data=>{stderr+=String(data)}); const ended=once(child,"exit");
    try {
      await Promise.race([once(child.stdout!,"data"),ended.then(()=>{throw new Error(`rastreio encerrou antes de iniciar: ${stderr}`)})]);
      await delay(1500); assert.equal(child.exitCode,null,`rastreio não aguardou GPU: ${stderr}`);
      release.resolve(); await holder; assert.equal((await ended)[0],0);
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if(child.exitCode===null && child.signalCode===null){child.kill();await ended;}
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-133: rastreio público cancelado na fila não libera a GPU ocupada", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-face-api-cancel-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;}); await entered.promise;
    const code=`import {analyzeFaces} from '@frankframes/producer';
      try {await analyzeFaces(process.argv[1],0,1,AbortSignal.timeout(400));process.exit(7);}
      catch(error){process.exit(error.name==='TimeoutError'?0:8);}`;
    try {
      const result=spawnSync(process.execPath,["--input-type=module","-e",code,join(directory,"ausente.mp4")],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},timeout:5000,windowsHide:true});
      assert.equal(result.status,0,result.stderr.toString());
      const probe=`import {withVideoGpuSlot} from '@frankframes/producer';
        try {await withVideoGpuSlot(async()=>{},AbortSignal.timeout(400));process.exit(7);} catch(error){process.exit(error.name==='TimeoutError'?0:8);}`;
      const stillHeld=spawnSync(process.execPath,["--input-type=module","-e",probe],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},timeout:5000,windowsHide:true});
      assert.equal(stillHeld.status,0,stillHeld.stderr.toString());
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-112: API pública de inspeção aguarda GPU ocupada pelo Studio", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-frames-api-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;}); await entered.promise;
    const code=`import {inspectFrames} from '@frankframes/producer';process.stdout.write('started');
      try {await inspectFrames({ffmpeg:'nao-usado',ffprobe:'nao-usado',input:process.argv[1],at:'0',outDir:process.argv[2],statsOnly:true});process.exit(7);} catch {process.exit(0);}`;
    const child=spawn(process.execPath,["--input-type=module","-e",code,join(directory,"ausente.mp4"),join(directory,"frames")],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},stdio:["ignore","pipe","pipe"],windowsHide:true});
    let stderr="";child.stderr!.on("data",data=>{stderr+=String(data)});const ended=once(child,"exit");
    try {
      await Promise.race([once(child.stdout!,"data"),ended.then(()=>{throw new Error(`inspeção encerrou antes de iniciar: ${stderr}`)})]);
      await delay(1500);assert.equal(child.exitCode,null,`inspeção não aguardou GPU: ${stderr}`);
      release.resolve();await holder;assert.equal((await ended)[0],0);
    } finally {
      release.resolve();await Promise.allSettled([holder]);
      if(child.exitCode===null && child.signalCode===null){child.kill();await ended;}
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-112: inspeção pública cancelada na fila preserva a reserva ativa", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-frames-api-cancel-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;});await entered.promise;
    const code=`import {inspectFrames,withVideoGpuSlot} from '@frankframes/producer';
      try {await inspectFrames({ffmpeg:'x',ffprobe:'x',input:process.argv[1],at:'0',outDir:process.argv[2],signal:AbortSignal.timeout(400)});process.exit(7);}
      catch(error){if(error.name!=='TimeoutError')process.exit(8);}
      try {await withVideoGpuSlot(async()=>{},AbortSignal.timeout(400));process.exit(9);}
      catch(error){process.exit(error.name==='TimeoutError'?0:10);}`;
    try {
      const result=spawnSync(process.execPath,["--input-type=module","-e",code,join(directory,"ausente.mp4"),join(directory,"frames")],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},timeout:5000,windowsHide:true});
      assert.equal(result.status,0,result.stderr.toString());assert.equal(existsSync(join(directory,"frames")),false);
    } finally {
      release.resolve();await Promise.allSettled([holder]);
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-147: revisão iPhone pela API pública aguarda GPU ocupada", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-review-api-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;});await entered.promise;
    const code=`import {createIphoneReview} from '@frankframes/producer';process.stdout.write('started');
      try {await createIphoneReview({input:process.argv[1],output:process.argv[2],ffmpeg:'nao-usado',ffprobe:'nao-usado',allowH264:true});process.exit(7);} catch {process.exit(0);}`;
    const child=spawn(process.execPath,["--input-type=module","-e",code,join(directory,"ausente.mp4"),join(directory,"review.mp4")],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},stdio:["ignore","pipe","pipe"],windowsHide:true});
    let stderr="";child.stderr!.on("data",data=>{stderr+=String(data)});const ended=once(child,"exit");
    try {
      await Promise.race([once(child.stdout!,"data"),ended.then(()=>{throw new Error(`revisão encerrou antes de iniciar: ${stderr}`)})]);
      await delay(1500);assert.equal(child.exitCode,null,`revisão não aguardou GPU: ${stderr}`);
      release.resolve();await holder;assert.equal((await ended)[0],0);assert.equal(existsSync(join(directory,"review.mp4")),false);
    } finally {
      release.resolve();await Promise.allSettled([holder]);
      if(child.exitCode===null && child.signalCode===null){child.kill();await ended;}
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-147: revisão pública valida opt-in e cancela na fila sem liberar GPU", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-review-api-cancel-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;});await entered.promise;
    const code=`import {createIphoneReview,withVideoGpuSlot} from '@frankframes/producer';
      const base={input:process.argv[1],output:process.argv[2],ffmpeg:'x',ffprobe:'x'};
      try {await createIphoneReview({...base,allowH264:false});process.exit(7);} catch(error){if(error.code!=='E_H264_NOT_OPTED_IN')process.exit(8);}
      try {await createIphoneReview({...base,allowH264:true,signal:AbortSignal.timeout(400)});process.exit(9);} catch(error){if(error.name!=='TimeoutError')process.exit(10);}
      try {await withVideoGpuSlot(async()=>{},AbortSignal.timeout(400));process.exit(11);} catch(error){process.exit(error.name==='TimeoutError'?0:12);}`;
    try {
      const result=spawnSync(process.execPath,["--input-type=module","-e",code,join(directory,"source.mp4"),join(directory,"review.mp4")],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},timeout:5000,windowsHide:true});
      assert.equal(result.status,0,result.stderr.toString());assert.equal(existsSync(join(directory,"review.mp4")),false);
    } finally {
      release.resolve();await Promise.allSettled([holder]);
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

for (const action of ["alterada", "removida"] as const) test(`EDT-127: proxy público rejeita fonte ${action} enquanto aguarda GPU`, {timeout:15000}, async () => {
  await withTempDir("ff-gpu-proxy-api-change-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const source=join(directory,"source.mp4"),cache=join(directory,"cache");await writeFile(source,"fonte original");
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;});await entered.promise;
    const code=`import {DatabaseSync} from 'node:sqlite';const exec=DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec=function(sql){try{return exec.call(this,sql)}catch(e){if(sql==='BEGIN IMMEDIATE' && (e.errcode&255)===5)process.stdout.write('WAITING\\n');throw e;}};
      const {generateProxy}=await import('@frankframes/producer');
      try {await generateProxy({source:process.argv[1],cacheDir:process.argv[2],ffmpeg:'nao-usado',ffprobe:'nao-usado'});process.exit(7);}
      catch(error){process.stderr.write(String(error.code));process.exit(error.code==='E_PROXY_CHANGED'?0:8);}`;
    const child=spawn(process.execPath,["--input-type=module","-e",code,source,cache],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},stdio:["ignore","pipe","pipe"],windowsHide:true});
    let output="",stderr="";const waiting=Promise.withResolvers<void>();child.stdout!.on("data",data=>{output+=String(data);if(output.includes("WAITING"))waiting.resolve()});child.stderr!.on("data",data=>{stderr+=String(data)});const ended=once(child,"exit");
    try {
      await Promise.race([waiting.promise,ended.then(()=>{throw new Error(`proxy encerrou antes da espera: ${stderr}`)}),delay(8000,undefined,{ref:false}).then(()=>{throw new Error("proxy não aguardou GPU")})]);
      if(action==="alterada") await writeFile(source,"fonte alterada"); else await unlink(source);
      release.resolve();await holder;
      assert.equal((await ended)[0],0,stderr);assert.equal(existsSync(cache),false);
    } finally {
      release.resolve();await Promise.allSettled([holder]);if(child.exitCode===null && child.signalCode===null){child.kill();await ended;}
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-127: proxy público cancelado na fila mantém reserva e não cria cache", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-proxy-api-cancel-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const source=join(directory,"source.mp4"),cache=join(directory,"cache");await writeFile(source,"fonte");
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;});await entered.promise;
    const code=`import {generateProxy,withVideoGpuSlot} from '@frankframes/producer';
      try {await generateProxy({source:process.argv[1],cacheDir:process.argv[2],ffmpeg:'x',ffprobe:'x',signal:AbortSignal.timeout(400)});process.exit(7);}
      catch(error){if(error.code!=='E_PROXY_CANCELED')process.exit(8);}
      try {await withVideoGpuSlot(async()=>{},AbortSignal.timeout(400));process.exit(9);} catch(error){process.exit(error.name==='TimeoutError'?0:10);}`;
    try {
      const result=spawnSync(process.execPath,["--input-type=module","-e",code,source,cache],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},timeout:5000,windowsHide:true});
      assert.equal(result.status,0,result.stderr.toString());assert.equal(existsSync(cache),false);
    } finally {
      release.resolve();await Promise.allSettled([holder]);
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-151: detecção pública de cenas aguarda a GPU do Studio", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-scenes-api-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;});await entered.promise;
    const code=`import {detectVulkanScenes} from '@frankframes/producer';process.stdout.write('started');
      await detectVulkanScenes('fake',{path:'source.mp4'},async()=>{process.stdout.write('ran');return {stdout:'',stderr:'Device 0 selected: NVIDIA\\nVulkan decoder initialization successful\\npixfmt:vulkan'}});`;
    const child=spawn(process.execPath,["--input-type=module","-e",code],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},stdio:["ignore","pipe","pipe"],windowsHide:true});
    let output="",stderr="";child.stdout!.on("data",data=>{output+=String(data)});child.stderr!.on("data",data=>{stderr+=String(data)});const ended=once(child,"exit");
    try {
      await Promise.race([once(child.stdout!,"data"),ended.then(()=>{throw new Error(`detecção encerrou antes da espera: ${stderr}`)})]);
      await delay(1500);assert.equal(child.exitCode,null,`detecção não aguardou GPU: ${output} ${stderr}`);assert.doesNotMatch(output,/ran/);
      release.resolve();await holder;assert.equal((await ended)[0],0,stderr);assert.match(output,/ran/);
    } finally {
      release.resolve();await Promise.allSettled([holder]);if(child.exitCode===null && child.signalCode===null){child.kill();await ended;}
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-151: cancelar detecção pública na fila não executa nem libera GPU", {timeout:15000}, async () => {
  await withTempDir("ff-gpu-scenes-api-cancel-",async directory=>{
    const previous=process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=directory;
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const holder=runStudioPrimary(async()=>{entered.resolve();await release.promise;});await entered.promise;
    const code=`import {detectVulkanScenes,withVideoGpuSlot} from '@frankframes/producer';let called=false;
      try {await detectVulkanScenes('fake',{path:'source.mp4',signal:AbortSignal.timeout(400)},async()=>{called=true;return {stdout:'',stderr:''}});process.exit(7);}
      catch(error){if(error.name!=='TimeoutError'||called)process.exit(8);}
      try {await withVideoGpuSlot(async()=>{},AbortSignal.timeout(400));process.exit(9);}catch(error){process.exit(error.name==='TimeoutError'?0:10);}`;
    try {
      const result=spawnSync(process.execPath,["--input-type=module","-e",code],{env:{...process.env,FRANKFRAMES_STUDIO_COORDINATION_DIR:directory},timeout:5000,windowsHide:true});
      assert.equal(result.status,0,result.stderr.toString());
    } finally {
      release.resolve();await Promise.allSettled([holder]);
      if(previous===undefined)delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR=previous;
    }
  });
});

test("EDT-130: transcrição e legendas locais do CLI aguardam GPU e aceitam cancelamento", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-cli-transcribe-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const input = join(directory, "input.wav"), model = join(directory, "model.bin"), output = join(directory, "captions.html");
    await writeFile(input, "áudio de teste"); await writeFile(model, "modelo de teste");
    const cliUrl = new URL("../src/cli.ts", import.meta.url).href;
    const code = `const args = JSON.parse(process.argv[1]); process.argv = [process.execPath, 'cli', ...args];
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = function(chunk, ...rest) { if (String(chunk).includes('Aguardando recursos de vídeo')) setImmediate(() => process.emit('SIGINT', 'SIGINT')); return write(chunk, ...rest); };
      await import(${JSON.stringify(cliUrl)});`;
    try {
      for (const args of [["transcribe", input, "--provider", "local"], ["captions", input, "-o", output]]) {
        const env: NodeJS.ProcessEnv = { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory, FRANKFRAMES_WHISPER_BIN: process.execPath, FRANKFRAMES_WHISPER_MODEL: model };
        delete env.GROQ_API_KEY; delete env.OPENAI_API_KEY;
        const result = spawnSync(process.execPath, ["--input-type=module", "-e", code, JSON.stringify(args)], { env, timeout: 15000, windowsHide: true });
        assert.equal(result.status, 130, result.stderr.toString());
        assert.equal(existsSync(output), false);
      }
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-130: provedor remoto do CLI não aguarda GPU ocupada", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-cli-remote-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    const server = createServer((req, res) => { req.resume(); req.on("end", () => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ text: "teste", segments: [{ start: 0, end: 1, text: "teste" }] })); }); });
    await entered.promise; await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const input = join(directory, "input.wav"), output = join(directory, "captions.html"); await writeFile(input, "teste");
    try {
      for (const args of [["transcribe", input, "--json"], ["captions", input, "-o", output],
        ["transcribe", input, "--provider", "openai-compatible", "--json"], ["captions", input, "--provider", "openai-compatible", "-o", output]]) {
        const env: NodeJS.ProcessEnv = { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory, OPENAI_API_KEY: "teste-local", OPENAI_BASE_URL: `http://127.0.0.1:${address.port}` };
        if (args.includes("openai-compatible")) env.GROQ_API_KEY = "chave-de-teste"; else delete env.GROQ_API_KEY;
        const cli = spawn(process.execPath, ["packages/cli/src/cli.ts", ...args], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        let stderr = ""; cli.stderr!.on("data", data => { stderr += String(data); }); cli.stdout!.resume();
        const [status] = await Promise.race([once(cli, "exit"), delay(10000, undefined, { ref: false }).then(() => { cli.kill(); throw new Error("provedor remoto ficou aguardando GPU"); })]);
        assert.equal(status, 0, stderr); assert.doesNotMatch(stderr, /Aguardando recursos de vídeo/);
      }
      assert.equal(existsSync(output), true);
    } finally {
      release.resolve(); await Promise.allSettled([holder]); await new Promise<void>(resolve => server.close(() => resolve()));
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-130: transcrição local do CLI retoma ao liberar GPU", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-cli-transcribe-resume-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const input = join(directory, "input.wav"); await writeFile(input, "teste");
    const cli = spawn(process.execPath, ["packages/cli/src/cli.ts", "transcribe", input, "--provider", "local"], {
      env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory, FRANKFRAMES_WHISPER_BIN: join(directory, "missing-whisper.exe") },
      windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = ""; const waiting = Promise.withResolvers<void>();
    cli.stdout!.resume(); cli.stderr!.on("data", data => { stderr += String(data); if (stderr.includes("Aguardando recursos de vídeo")) waiting.resolve(); });
    const ended = once(cli, "exit");
    try {
      await Promise.race([waiting.promise, ended.then(() => { throw new Error(`transcrição encerrou antes de aguardar: ${stderr}`); }), delay(10000, undefined, {ref:false}).then(() => { throw new Error("transcrição não aguardou a vaga"); })]);
      assert.equal(cli.exitCode, null);
      release.resolve(); await holder;
      assert.equal((await ended)[0], 1); assert.match(stderr, /E_WHISPER_MISSING/);
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (cli.exitCode === null && cli.signalCode === null) { cli.kill(); await ended; }
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

for (const holder of ["primary", "proxy"] as const) test(`EDT-127: processo Studio aguarda GPU ocupada por ${holder}`, { timeout: 15000 }, async () => {
  await withTempDir("ff-gpu-coordination-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const task = async () => { started.resolve(); await finish.promise; };
    const first = holder === "primary" ? runStudioPrimary(task) : runStudioProxy(new AbortController().signal, task);
    const childCode = `import { runStudioPrimary } from ${JSON.stringify(moduleUrl)};
      try { await runStudioPrimary(async () => {}, AbortSignal.timeout(1000)); process.exit(7); }
      catch (error) { if (error.name !== 'TimeoutError') throw error; process.exit(0); }`;
    const runChild = () => spawnSync(process.execPath, ["--input-type=module", "-e", childCode], {
      env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, timeout: 5000, windowsHide: true,
    });
    try {
      await started.promise;
      const blocked = runChild();
      assert.equal(blocked.status, 0, `segunda operação não aguardou: ${blocked.stderr.toString()}`);
      finish.resolve();
      await first;
      const free = runChild();
      assert.equal(free.status, 7, `segunda operação não retomou: ${free.stderr.toString()}`);
    } finally {
      finish.resolve();
      await Promise.allSettled([first]);
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
      else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-127: render individual do CLI aguarda a vaga do Studio", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-cli-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const source = join(directory, "invalid.html");
    await writeFile(source, "<!doctype html><html><body>sem composição</body></html>");
    const cli = spawn(process.execPath, ["packages/cli/src/cli.ts", "render", source, "--json", "-o", join(directory, "out.mp4")], {
      env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let stderr = "";
    const waiting = Promise.withResolvers<void>();
    cli.stderr!.on("data", data => { stderr += String(data); if (stderr.includes("Aguardando recursos de vídeo")) waiting.resolve(); });
    const ended = once(cli, "exit");
    try {
      await Promise.race([waiting.promise, ended.then(([status]) => { throw new Error(`CLI encerrou antes da espera (${status}): ${stderr}`); }),
        delay(15000, undefined, { ref: false }).then(() => { throw new Error(`CLI não sinalizou espera: ${stderr}`); })]);
      assert.equal(cli.exitCode, null);
      release.resolve(); await holder;
      const [status] = await ended;
      assert.notEqual(status, 0, "composição inválida não pode renderizar");
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (cli.exitCode === null && cli.signalCode === null) { cli.kill(); await ended; }
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
      else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-127: render em lote do CLI aguarda a vaga do Studio", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-cli-batch-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    await writeFile(join(directory, "invalid.html"), "<!doctype html><html><body>sem composição</body></html>");
    const batch = join(directory, "batch.json");
    await writeFile(batch, JSON.stringify({ version: 1, concurrency: 2, jobs: [
      { id: "a", entry: "invalid.html", out: "a.mp4" }, { id: "b", entry: "invalid.html", out: "b.mp4" },
    ] }));
    const cli = spawn(process.execPath, ["packages/cli/src/cli.ts", "render", "--batch", batch, "--json"], {
      env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let stderr = ""; const waiting = Promise.withResolvers<void>();
    cli.stderr!.on("data", data => { stderr += String(data); if (stderr.includes("Aguardando recursos de vídeo")) waiting.resolve(); });
    const ended = once(cli, "exit");
    try {
      await Promise.race([waiting.promise, ended.then(([status]) => { throw new Error(`lote encerrou antes da espera (${status}): ${stderr}`); }),
        delay(15000, undefined, { ref: false }).then(() => { throw new Error(`lote não sinalizou espera: ${stderr}`); })]);
      assert.equal(cli.exitCode, null);
      release.resolve(); await holder;
      assert.notEqual((await ended)[0], 0, "composições inválidas não podem renderizar");
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (cli.exitCode === null && cli.signalCode === null) { cli.kill(); await ended; }
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
      else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-127: lote cancelado enquanto aguarda GPU gera relatório sem iniciar jobs", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-batch-cancel-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    await writeFile(join(directory, "invalid.html"), "<!doctype html><html><body>sem composição</body></html>");
    const batch = join(directory, "batch.json");
    await writeFile(batch, JSON.stringify({ version: 1, jobs: [
      { id: "a", entry: "invalid.html", out: "a.mp4" }, { id: "b", entry: "invalid.html", out: "b.mp4" },
    ] }));
    const batchUrl = new URL("../src/batch-command.ts", import.meta.url).href;
    const code = `import { runBatchCommand } from ${JSON.stringify(batchUrl)};
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = function(chunk, ...rest) { if (String(chunk).includes('Aguardando recursos de vídeo')) setImmediate(() => process.emit('SIGINT', 'SIGINT')); return write(chunk, ...rest); };
      const result = await runBatchCommand({ files: [], batchFile: process.argv[1], codec: 'av1', preset: 'draft', noLoudness: false, json: true }); process.exitCode = result;`;
    try {
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code, batch], {
        env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, timeout: 15000, windowsHide: true,
      });
      assert.equal(result.status, 1, result.stderr.toString());
      const report = JSON.parse(await readFile(join(directory, "batch-report.json"), "utf8")) as { jobs: Array<{ error?: { code: string } }> };
      assert.deepEqual(report.jobs.map(job => job.error?.code), ["E_CANCELED", "E_CANCELED"]);
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
      else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-127: inspeção e rastreio do CLI aguardam a vaga do Studio", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-cli-analysis-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const input = join(directory, "invalid.mp4"); await writeFile(input, "arquivo inválido");
    try {
      for (const args of [["frames", input, "--stats-only", "--json"], ["reframe", input, "-o", join(directory, "output")]]) {
        const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
        const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
        await entered.promise;
        const cli = spawn(process.execPath, ["packages/cli/src/cli.ts", ...args], {
          env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
        });
        let stderr = ""; const waiting = Promise.withResolvers<void>();
        cli.stderr!.on("data", data => { stderr += String(data); if (stderr.includes("Aguardando recursos de vídeo")) waiting.resolve(); });
        const ended = once(cli, "exit");
        try {
          await Promise.race([waiting.promise, ended.then(([status]) => { throw new Error(`${args[0]} encerrou antes da espera (${status}): ${stderr}`); }),
            delay(15000, undefined, { ref: false }).then(() => { throw new Error(`${args[0]} não sinalizou espera: ${stderr}`); })]);
          assert.equal(cli.exitCode, null);
          release.resolve(); await holder;
          assert.notEqual((await ended)[0], 0, "vídeo inválido deve falhar");
        } finally {
          release.resolve(); await Promise.allSettled([holder]);
          if (cli.exitCode === null && cli.signalCode === null) { cli.kill(); await ended; }
        }
      }
    } finally {
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
      else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-147: revisão iPhone do CLI aguarda a vaga do Studio", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-cli-review-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const input = join(directory, "invalid.mp4"); await writeFile(input, "arquivo inválido");
    const cli = spawn(process.execPath, ["packages/cli/src/cli.ts", "iphone-review", input, "-o", join(directory, "review.mp4"), "--allow-h264"], {
      env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let stderr = ""; const waiting = Promise.withResolvers<void>();
    cli.stderr!.on("data", data => { stderr += String(data); if (stderr.includes("Aguardando recursos de vídeo")) waiting.resolve(); });
    const ended = once(cli, "exit");
    try {
      await Promise.race([waiting.promise, ended.then(([status]) => { throw new Error(`revisão encerrou antes da espera (${status}): ${stderr}`); }),
        delay(15000, undefined, { ref: false }).then(() => { throw new Error(`revisão não sinalizou espera: ${stderr}`); })]);
      assert.equal(cli.exitCode, null);
      release.resolve(); await holder;
      assert.notEqual((await ended)[0], 0, "fonte inválida deve falhar");
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (cli.exitCode === null && cli.signalCode === null) { cli.kill(); await ended; }
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
      else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-147: cancelar revisão iPhone aguardando GPU não cria saída", { timeout: 30000 }, async () => {
  await withTempDir("ff-gpu-review-cancel-", async directory => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = directory;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const input = join(directory, "invalid.mp4"), output = join(directory, "review.mp4");
    await writeFile(input, "arquivo inválido");
    const cliUrl = new URL("../src/cli.ts", import.meta.url).href;
    const code = `process.argv = [process.execPath, 'cli', 'iphone-review', process.argv[1], '-o', process.argv[2], '--allow-h264'];
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = function(chunk, ...rest) { if (String(chunk).includes('Aguardando recursos de vídeo')) setImmediate(() => process.emit('SIGINT', 'SIGINT')); return write(chunk, ...rest); };
      await import(${JSON.stringify(cliUrl)});`;
    try {
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code, input, output], {
        env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, timeout: 15000, windowsHide: true,
      });
      assert.equal(result.status, 130, result.stderr.toString());
      assert.equal(existsSync(output), false);
    } finally {
      release.resolve(); await Promise.allSettled([holder]);
      if (previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
      else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  });
});

test("EDT-127: queda de um Studio libera a vaga compartilhada", { timeout: 15000 }, async () => {
  await withTempDir("ff-gpu-crash-", async directory => {
    const code = `import { runStudioPrimary } from ${JSON.stringify(moduleUrl)};
      await runStudioPrimary(async () => { process.stdout.write('ready'); await new Promise(() => setInterval(() => {}, 1000)); });`;
    const holder = spawn(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let errors = ""; holder.stderr.on("data", data => { errors += String(data); });
    try {
      await Promise.race([
        once(holder.stdout!, "data"),
        once(holder, "exit").then(([status]) => { throw new Error(`detentor encerrou ${status}: ${errors}`); }),
        delay(4000, undefined, { ref: false }).then(() => { throw new Error(`detentor não iniciou: ${errors}`); }),
      ]);
      const exited = once(holder, "exit");
      assert.equal(holder.kill(), true);
      await exited;
      const codeAfter = `import { runStudioPrimary } from ${JSON.stringify(moduleUrl)}; await runStudioPrimary(async () => {});`;
      const next = spawnSync(process.execPath, ["--input-type=module", "-e", codeAfter], {
        env: { ...process.env, FRANKFRAMES_STUDIO_COORDINATION_DIR: directory }, timeout: 4000, windowsHide: true,
      });
      assert.equal(next.status, 0, next.stderr.toString());
    } finally {
      if (holder.exitCode === null && holder.signalCode === null) {
        const exited = once(holder, "exit"); holder.kill(); await exited;
      }
    }
  });
});
