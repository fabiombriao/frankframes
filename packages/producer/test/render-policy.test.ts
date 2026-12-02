import { test } from "node:test";
import assert from "node:assert/strict";
import { enforceRenderPolicy } from "../src/render-policy.ts";
import { renderComposition, toErrorPayload, withVideoGpuSlot } from "../src/index.ts";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { withExclusiveVideoWork } from "../src/gpu-slot.ts";
import { setTimeout as delay } from "node:timers/promises";

const base = {entry:"index.html",outPath:"out.mp4"};
test("fila de renders não libera o próximo ao cancelar um item intermediário", async () => {
  const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  const first=withExclusiveVideoWork(async()=>{entered.resolve();await release.promise;throw new Error("falha controlada");});
  await entered.promise;
  const controller=new AbortController(); let secondStarted=false,thirdStarted=false;
  const second=withExclusiveVideoWork(async()=>{secondStarted=true;},controller.signal);
  const third=withExclusiveVideoWork(async()=>{thirdStarted=true;});
  controller.abort(); await assert.rejects(second,{name:"AbortError"});
  await delay(25); assert.equal(secondStarted,false); assert.equal(thirdStarted,false);
  release.resolve(); await assert.rejects(first,/falha controlada/); await third;
  assert.equal(thirdStarted,true);
});
test("API pública impõe GPU estrita ou CPU apenas sem GPU física", async () => {
  const nvidia=async()=>"nvidia" as const,cpu=async()=>"cpu" as const;
  assert.deepEqual(await enforceRenderPolicy(base,nvidia), {...base,gpu:"hardware",vram:true,strictVram:true});
  assert.deepEqual(await enforceRenderPolicy({...base,vram:false},nvidia), {...base,gpu:"hardware",vram:true,strictVram:true});
  assert.deepEqual(await enforceRenderPolicy(base,cpu), {...base,gpu:"software",vram:false,strictVram:false});
  await assert.rejects(enforceRenderPolicy({...base,gpu:"software"},nvidia),{code:"E_GPU_POLICY"});
  await assert.rejects(enforceRenderPolicy({...base,codec:"vp9"},nvidia),{code:"E_GPU_POLICY"});
  await assert.rejects(enforceRenderPolicy({...base,vram:true},cpu),{code:"E_GPU_POLICY"});
  await assert.rejects(enforceRenderPolicy(base,async()=>{throw new Error("sonda inconclusiva")}),/sonda inconclusiva/);
  assert.equal(toErrorPayload(Object.assign(new Error("incompatível"),{code:"E_GPU_POLICY"})).code,"E_GPU_POLICY");
});

test("API pública encerra render cancelado antes de sondar", async () => {
  const controller=new AbortController();controller.abort();
  await assert.rejects(renderComposition({...base,signal:controller.signal}),{code:"E_CANCELED"});
});

test("API pública ignora VRAM desativada quando há NVIDIA", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1")return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-public-gpu-policy-");await copyFile(video,join(dir,"source.mp4"));
  const entry=join(dir,"index.html");
  await writeFile(entry,'<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-duration="0.2" data-has-audio="false"></video></main>');
  const messages:string[]=[];
  const result=await renderComposition({entry,outPath:join(dir,"out.mp4"),vram:false,workers:1,preset:"draft",loudness:false,onProgress:(_stage,_percent,message)=>{if(message)messages.push(message)}});
  assert.equal(result.videoRoute,"cef-vulkan");assert.equal(result.frames,6);
  assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)),messages.join("\n"));
});

test("EDT-103: renders públicos paralelos na mesma reserva não disputam CEF", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1")return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-public-gpu-nested-"); await copyFile(video,join(dir,"source.mp4"));
  const entry=join(dir,"index.html");
  await writeFile(entry,'<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-duration="0.2" data-has-audio="false"></video></main>');
  const events:string[]=[];
  const results=await withVideoGpuSlot(() => Promise.all(["a","b"].map(async name=>{
    const result=await renderComposition({entry,outPath:join(dir,`${name}.mp4`),workers:1,preset:"draft",loudness:false,onProgress:stage=>{if(stage==="compile")events.push(`${name}:start`)}});
    events.push(`${name}:end`); return result;
  })));
  assert.deepEqual(results.map(result=>result.videoRoute),["cef-vulkan","cef-vulkan"]);
  assert.ok(events.indexOf("a:end") < events.indexOf("b:start") || events.indexOf("b:end") < events.indexOf("a:start"),events.join(", "));
});
