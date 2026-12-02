import { test } from "node:test";
import assert from "node:assert/strict";
import { cliRenderPolicy } from "../src/render-policy.ts";
import { execFileSync } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("CLI usa CEF/Vulkan estrito na NVIDIA e não aceita rota em software", async () => {
  const gpu = async () => "nvidia" as const;
  for (const options of [{codec:"av1" as const}, {codec:"av1" as const, gpu:"auto" as const}, {codec:"av1" as const, vram:true}])
    assert.deepEqual(await cliRenderPolicy(options, gpu), {gpu:"hardware", vram:true, strictVram:true});
  await assert.rejects(cliRenderPolicy({codec:"av1",gpu:"software"},gpu), /software não permitido/);
  await assert.rejects(cliRenderPolicy({codec:"vp9"},gpu), /exige AV1/);
});

test("CLI padrão e --layered usam CEF/Vulkan com vídeo real sem exigir --vram", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const dir=await tempDir(t,"ff-cli-gpu-policy-");
  await copyFile(video,join(dir,"source.mp4"));
  const entry=join(dir,"index.html");
  await writeFile(entry,'<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" src="source.mp4" data-duration="0.2" data-has-audio="false"></video></main>');
  for (const mode of ["default", "layered"] as const) {
    const output=join(dir,`${mode}.mp4`);
    const raw=execFileSync(process.execPath,["packages/cli/src/cli.ts","render",entry,"-o",output,...(mode === "layered" ? ["--layered"] : []),"--preset","draft","--no-loudness","--json"],{encoding:"utf8",timeout:55_000,windowsHide:true});
    const result=JSON.parse(raw) as {videoRoute?:string;frames?:number};
    assert.equal(result.videoRoute,"cef-vulkan",mode);assert.equal(result.frames,6,mode);
  }
});

test("CLI só usa software quando a ausência de GPU é confirmada", async () => {
  const cpu = async () => "cpu" as const;
  assert.deepEqual(await cliRenderPolicy({codec:"av1"},cpu), {gpu:"software"});
  await assert.rejects(cliRenderPolicy({codec:"av1",vram:true},cpu), /Nenhuma GPU/);
  await assert.rejects(cliRenderPolicy({codec:"av1"},async()=>{throw new Error("sondagem inconclusiva")}), /sondagem inconclusiva/);
});
