import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectVulkanScenes, parseVulkanSceneMetadata } from "../src/video-scdet-vulkan.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("rejeita falhas e metadados truncados", async () => {
  assert.throws(() => parseVulkanSceneMetadata("frame:0 pts:0 pts_time:0\nlavfi.scd.score=NaN"), /E_SCDET_VULKAN/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => { throw new Error("sem GPU"); }), /E_SCDET_VULKAN.*sem GPU/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => { throw new Error("codec incompatível"); }), /E_SCDET_VULKAN.*codec incompatível/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => ({ stdout: "", stderr: "software" })), /não comprovada/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x", duration: 0 }), /opções inválidas/);
});

test("FFV1 real: corte e intervalo relativos em taxas distintas", async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  try { execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=s=64x64", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" }); } catch { t.skip("GPU NVIDIA Vulkan indisponível"); return; }
  const dir = mkdtempSync(join(tmpdir(), "ff-scdet-"));
  try {
    for (const fps of [10, 25]) {
      const path = join(dir, `${fps}.mkv`);
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=black:s=128x96:r=${fps}:d=1`, "-f", "lavfi", "-i", `color=white:s=128x96:r=${fps}:d=1`, "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "ffv1", "-y", path]);
      const cuts = await detectVulkanScenes(ffmpeg, { path, offset: 0.4, duration: 1.2 });
      assert.equal(cuts.length, 1);
      assert.ok(Math.abs(cuts[0]!.time - 0.6) < 0.03, JSON.stringify(cuts));
      assert.deepEqual(await detectVulkanScenes(ffmpeg, { path, offset: 0, duration: 0.5 }), []);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("encaminha cancelamento ao processo Vulkan", async () => {
  const controller = new AbortController();
  let received: AbortSignal | undefined;
  await detectVulkanScenes("ffmpeg", { path: "x", signal: controller.signal }, async (_file, _args, signal) => {
    received = signal;
    return { stdout: "", stderr: "Device 0 selected: NVIDIA\nVulkan decoder initialization successful\npixfmt:vulkan" };
  });
  assert.equal(received, controller.signal);
});

test("Vulkan distingue flash isolado, dissolução gradual e cortes rápidos inclusive com offset longo", async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const device = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
  try { execFileSync(ffmpeg, ["-v", "error", ...device, "-f", "lavfi", "-i", "color=s=64x64", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" }); }
  catch { return t.skip("GPU NVIDIA Vulkan indisponível"); }
  await withTempDir("ff-scdet-flash-", async (dir) => {
    const path = join(dir, "annotated.mp4");
    const longPath = join(dir, "long.mp4");
    // 1s: flash de 1 quadro. 2–3s: dissolução. 4s, 116/24 e 117/24: cortes.
    const luma = "if(eq(N,24),225,if(lt(N,48),32,if(lt(N,72),32+(N-48)*64/24,if(lt(N,96),96,if(lt(N,116),210,if(eq(N,116),40,150))))))";
    execFileSync(ffmpeg, ["-v", "error", ...device, "-f", "lavfi", "-i", `color=s=256x256:r=24:d=6,geq=lum='${luma}':cb=128:cr=128`,
      "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-y", path], { stdio: "pipe" });
    execFileSync(ffmpeg, ["-v", "error", "-stream_loop", "9", "-i", path, "-map", "0:v:0", "-c", "copy", "-y", longPath], { stdio: "pipe" });
    const expected = [1, 4, 116 / 24, 117 / 24];
    for (const [file, offset] of [[path, 0], [longPath, 48]] as const) {
      const cuts = await detectVulkanScenes(ffmpeg, { path: file, offset, duration: 5.5 });
      assert.deepEqual(cuts.map(cut => Math.round(cut.time * 24)), expected.map(time => Math.round(time * 24)), JSON.stringify(cuts));
      assert.deepEqual(cuts.map(cut => !!cut.likelyFlash), [true, false, false, false], JSON.stringify(cuts));
    }
    const full = await detectVulkanScenes(ffmpeg, { path: longPath });
    assert.deepEqual(full.filter(cut => cut.likelyFlash).map(cut => cut.time), Array.from({ length: 10 }, (_, i) => i * 6 + 1));
    assert.deepEqual(full.filter(cut => !cut.likelyFlash).map(cut => Math.round(cut.time * 24)),
      Array.from({ length: 10 }, (_, i) => [...(i ? [0] : []), 96, 116, 117].map(frame => i * 144 + frame)).flat());
  });
});

test("Vulkan identifica flash no início da janela sem confundir corte real", async t => {
  const {ffmpeg}=await resolveFfmpeg();
  const device=["-init_hw_device","vulkan=vk:NVIDIA","-filter_hw_device","vk"];
  try {execFileSync(ffmpeg,["-v","error",...device,"-f","lavfi","-i","color=s=64x64","-frames:v","1","-f","null","-"],{stdio:"pipe"});}
  catch{return t.skip("GPU NVIDIA Vulkan indisponível");}
  await withTempDir("ff-scdet-early-flash-",async dir=>{
    const path=join(dir,"flash.mp4");
    const luma="if(eq(N,1)+eq(N,25),225,if(lt(N,48),32,210))";
    execFileSync(ffmpeg,["-v","error",...device,"-f","lavfi","-i",`color=s=256x256:r=24:d=3,geq=lum='${luma}':cb=128:cr=128`,"-vf","format=nv12,hwupload","-c:v","av1_vulkan","-y",path],{stdio:"pipe"});
    for(const [offset,expected,flags] of [[0,[1,25,48],[true,true,false]],[1,[1,24],[true,false]]] as const){
      const cuts=await detectVulkanScenes(ffmpeg,{path,offset,duration:1.9+Number(offset===0)});
      assert.deepEqual(cuts.map(cut=>Math.round(cut.time*24)),expected,JSON.stringify(cuts));
      assert.deepEqual(cuts.map(cut=>!!cut.likelyFlash),flags,JSON.stringify(cuts));
    }
  });
});
