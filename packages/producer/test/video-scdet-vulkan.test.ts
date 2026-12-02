import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractFrames } from "@frankframes/engine";
import { fileDigest } from "@frankframes/engine";
import { detectVulkanScenes, parseVulkanSceneMetadata, vulkanSceneArgs } from "../src/video-scdet-vulkan.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { renderComposition } from "../src/render-policy.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("rejeita falhas e metadados truncados", async () => {
  assert.throws(() => parseVulkanSceneMetadata("frame:0 pts:0 pts_time:0\nlavfi.scd.score=NaN"), /E_SCDET_VULKAN/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => { throw new Error("sem GPU"); }), /E_SCDET_VULKAN.*sem GPU/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => { throw new Error("codec incompatível"); }), /E_SCDET_VULKAN.*codec incompatível/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, async () => ({ stdout: "", stderr: "software" })), /não comprovada/);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x", duration: 0 }), /opções inválidas/);
});

test("detecção rejeita erro de shader mesmo quando o processo retorna sucesso", async () => {
  const gpu = "Device 0 selected: NVIDIA\nVulkan decoder initialization successful\npixfmt:vulkan\n";
  const success = (stderr: string) => async () => ({ stdout: "", stderr: gpu + stderr });
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, success("shaderc status error: invalid shader")), /E_SCDET_VULKAN.*shader/i);
  await assert.rejects(detectVulkanScenes("ffmpeg", { path: "x" }, success("Failed executing hook")), /E_SCDET_VULKAN.*shader/i);
  assert.deepEqual(await detectVulkanScenes("ffmpeg", { path: "x" }, success("shaderc: 0 errors")), []);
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

test("Vulkan detecta mudança na borda de vídeo vertical", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU NVIDIA");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-scdet-edge-", async dir => {
    for (const [name, box] of [["esquerda", "x=0:y=0:w=160:h=1920"], ["direita", "x=920:y=0:w=160:h=1920"], ["topo", "x=0:y=0:w=1080:h=280"], ["base", "x=0:y=1640:w=1080:h=280"]]) {
      const path = join(dir, `${name}.mp4`);
      execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=black:s=1080x1920:r=10:d=2,drawbox=${box}:color=white:t=fill:enable='gte(t,1)'`, "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", path], { stdio: "pipe" });
      const cuts = await detectVulkanScenes(ffmpeg, { path, threshold: 5 });
      assert.ok(cuts.some(cut => Math.abs(cut.time - 1) < 0.11), `${name}: ${JSON.stringify(cuts)}`);
    }
  });
});

test("redução da detecção Vulkan preserva enquadramento de vídeo real", { timeout: 120_000 }, async t => {
  const path = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !path) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-scdet-framing-", async dir => {
    const args = vulkanSceneArgs({ path });
    const scale = args[args.indexOf("-vf") + 1]!.split(",")[0]!;
    const extract = (name: string, filter: string) => extractFrames({ ffmpeg, input: path, outDir: join(dir, name), fps: { num: 1, den: 1 }, offset: 0, thumbnailMaxEdge: 320, vulkanFilters: [filter] });
    await extract("scene", scale);
    await extract("reference", "libplacebo=w=320:h=180:format=nv12");
    const decode = (name: string) => execFileSync(ffmpeg, ["-v", "error", "-i", join(dir, name, "000000.jpg"), "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { maxBuffer: 1024 * 1024, windowsHide: true });
    const actual = decode("scene"), reference = decode("reference");
    assert.equal(actual.length, 320 * 180 * 3); assert.equal(actual.length, reference.length);
    const mean = actual.reduce((sum, value, i) => sum + Math.abs(value - reference[i]!), 0) / actual.length;
    t.diagnostic(`diferença média RGB ${mean.toFixed(2)}; ${actual.length + reference.length} bytes lidos para comparação`);
    assert.ok(mean < 5, `enquadramento divergiu: média ${mean}`);
  });
});

test("detecção Vulkan aceita matrizes de rotação e espelhamento", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU NVIDIA");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-scenes-orientation-", async dir => {
    const base = join(dir, "base.mp4");
    execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=10:d=2,drawbox=x=0:y=0:w=160:h=180:color=white:t=fill:enable='gte(t,1)'", "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", base], { stdio: "pipe" });
    for (const angle of [0, 90, 180, 270]) for (const mirrored of [false, true]) {
      const path = join(dir, `${angle}-${mirrored}.mp4`);
      execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-display_rotation", String(angle), ...(mirrored ? ["-display_vflip"] : []), "-i", base, "-c", "copy", "-y", path], { stdio: "pipe" });
      const cuts = await detectVulkanScenes(ffmpeg, { path }, async (binary, args) => {
        const result = spawnSync(binary, args, { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        assert.equal(result.status, 0, result.stderr);
        assert.doesNotMatch(result.stderr, /hwdownload|auto_scale/i);
        return { stdout: result.stdout, stderr: result.stderr };
      });
      assert.ok(cuts.some(cut => Math.abs(cut.time - 1) < 0.11), `${angle}° espelho=${mirrored}: ${JSON.stringify(cuts)}`);
    }
  });
});

test("Vulkan distingue flash de mudança permanente na borda vertical", { timeout: 120_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em GPU NVIDIA");
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir("ff-scene-flash-edge-", async dir => {
    const path = join(dir, "source.mp4");
    const pattern = "color=black:s=540x960:r=24:d=4,drawbox=x=0:y=0:w=90:h=960:color=white:t=fill:enable='gte(n,73)',drawbox=x=0:y=0:w=540:h=960:color=white:t=fill:enable='eq(n,24)+eq(n,72)'";
    execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", pattern, "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", path], { stdio: "pipe" });
    const cuts = await detectVulkanScenes(ffmpeg, { path, threshold: 4 });
    const flash = cuts.find(cut => Math.abs(cut.time - 1) < 0.02);
    const edge = cuts.find(cut => Math.abs(cut.time - 3) < 0.02);
    assert.ok(flash?.likelyFlash, JSON.stringify(cuts));
    assert.ok(edge && !edge.likelyFlash, JSON.stringify(cuts));
  });
});

test("Vulkan diferencia flash e corte permanente em vídeo real com retorno alterado e estático", { timeout: 180_000 }, async t => {
  const fixture = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !fixture) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-scene-real-flash-", async dir => {
    const before = await fileDigest(fixture), source = join(dir, "source.mp4"), entry = join(dir, "index.html"), output = join(dir, "out.mp4");
    execFileSync(pair.ffmpeg, ["-v", "error", "-i", fixture, "-map", "0:v:0", "-t", "4", "-c", "copy", "-y", source], { stdio: "pipe" });
    for (const freeze of [false, true]) {
      // O movimento real varia com a fonte e pode ficar abaixo do limiar de 8/255.
      // No caso não congelado, uma mudança controlada após o flash deve impedir sua classificação como flash isolado.
      const changedReturn = freeze ? "" : '<div data-clip-id="change" data-start="1.041666667" data-duration="2.958333333" style="position:absolute;left:0;top:0;width:40%;height:100%;background:#0044dd"></div>';
      await writeFile(entry, `<!doctype html><body style="margin:0"><main data-composition-id="real" data-width="320" data-height="180" data-fps="24" data-duration="4"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="4" data-has-audio="false" ${freeze ? 'data-freeze-frame="true"' : ''} style="position:absolute;inset:0;width:100%;height:100%;object-fit:fill"></video>${changedReturn}<div data-clip-id="flash1" data-start="1" data-duration="0.041666667" style="position:absolute;inset:0;background:white"></div><div data-clip-id="flash2" data-start="3" data-duration="0.041666667" style="position:absolute;inset:0;background:white"></div><div data-clip-id="edge" data-start="3.041666667" data-duration="0.958333333" style="position:absolute;left:0;top:0;width:25%;height:100%;background:white"></div></main></body>`);
      const out = freeze ? join(dir, "frozen.mp4") : output, messages: string[] = [];
      const rendered = await renderComposition({ entry, outPath: out, ...pair, gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "draft", loudness: false, onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
      assert.equal(rendered.videoRoute, "cef-vulkan"); assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)));
      const cuts = await detectVulkanScenes(pair.ffmpeg, { path: out, threshold: 8 });
      const flash = cuts.find(cut => Math.abs(cut.time - 1) < 0.03), edge = cuts.find(cut => Math.abs(cut.time - 3) < 0.03);
      t.diagnostic(`congelado=${freeze}, candidatos ${JSON.stringify(cuts)}; análise transfere 16 bytes por par de flash`);
      assert.ok(flash && !!flash.likelyFlash === freeze, JSON.stringify(cuts)); assert.ok(edge && !edge.likelyFlash, JSON.stringify(cuts));
    }
    assert.equal(await fileDigest(fixture), before);
  });
});
