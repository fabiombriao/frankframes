// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveChrome } from "@frankframes/engine";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { cropForVideo, sameStabilizationWindow, writeCefRenderPlan } from "../src/layered-encode.ts";
import { cefStatistics, requireCefStartFrame } from "../src/cef-render.ts";
import { prepare, renderComposition } from "../src/render.ts";

test("margem de congelamento só é aplicada dentro da duração sondada", async t => {
  const directory=await tempDir(t,"ff-cef-freeze-boundary-");
  const video={clipId:"v",fit:"cover" as const,position:[.5,.5] as [number,number],zoom:1,fx:.5,fy:.5,filter:"none"};
  for(const item of [{offset:2.475,duration:2.5,expected:true},{offset:2.5,duration:2.5,expected:false},{offset:2.6,duration:2.5,expected:false},{offset:2.475,duration:undefined,expected:false}]){
    await writeCefRenderPlan({capture:{frames:[{video,glass:[]}],hashes:new Map(),rgbFrames:new Set(),background:false},
      sources:[{input:'source.mp4',...(item.duration===undefined?{}:{sourceDuration:item.duration}),timing:{clipId:'v',start:0,offset:item.offset,duration:1,playbackRate:1,freezeFrame:true,orientation:{rotation:0,mirrored:false,displayWidth:256,displayHeight:256}}}],
      viewport:{width:256,height:256},fps:{num:30000,den:1001},directory,outPath:join(directory,'out.mp4'),codec:'av1',preset:'draft',warnings:[]});
    const graph=await readFile(join(directory,'cef.plan'),'utf8');
    assert.equal(graph.includes('tpad=stop_mode=clone:stop_duration=0.066733333,fps=30000/1001'),item.expected,JSON.stringify(item));
    assert.doesNotMatch(graph,/hwdownload|hwupload/);
  }
});

test("plano CEF aplica espelhamento Vulkan depois da rotação", async t => {
  const directory = await tempDir(t, "ff-cef-mirror-guard-");
  const video = { clipId: "v", fit: "cover" as const, position: [.5, .5] as [number, number], zoom: 1, fx: .5, fy: .5, filter: "none" };
  await writeCefRenderPlan({
    capture: { frames: [{ video, glass: [] }], hashes: new Map(), rgbFrames: new Set(), background: false },
    sources: [{ input: "mirror.mp4", timing: { clipId: "v", start: 0, offset: 0, duration: 1, playbackRate: 1, orientation: { rotation: -180, mirrored: true, displayWidth: 256, displayHeight: 256 } } }],
    viewport: { width: 256, height: 256 }, fps: { num: 4, den: 1 }, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "high", warnings: [],
  });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.match(plan, /rotate=180[^\n]*vflip_vulkan/);
  assert.doesNotMatch(plan, /hwdownload|hwupload/);
});

test("CEF antigo com offset falha com orientação acionável", () => {
  assert.throws(() => requireCefStartFrame("meta 0 {}\n", 7), /atualize.*helper CEF/i);
  assert.doesNotThrow(() => requireCefStartFrame("frame-inicial=7\n", 7));
  assert.throws(() => requireCefStartFrame("frame-inicial=0\n", 7), /atualize.*helper CEF/i);
  assert.doesNotThrow(() => requireCefStartFrame("", 0));
});
const run = promisify(execFile);

test("junção preserva a origem da janela de estabilização", () => {
  const orientation={rotation:0 as const,mirrored:false,displayWidth:256,displayHeight:256};
  const a={input:"a.mp4",videoStabilize:50,timing:{clipId:"a",start:0,offset:.2,duration:1,playbackRate:1,orientation},stabilizationWindow:{elapsed:0,duration:2}};
  const b={...a,timing:{...a.timing,clipId:"b",start:1,offset:1.2},stabilizationWindow:{elapsed:1,duration:2}};
  assert.equal(sameStabilizationWindow(a,b),true);
  assert.equal(sameStabilizationWindow(a,{...b,stabilizationWindow:{elapsed:1,duration:3}}),false);
  assert.equal(sameStabilizationWindow(a,{...b,stabilizationWindow:undefined}),false);
  assert.equal(sameStabilizationWindow({...a,stabilizationWindow:undefined},{...b,stabilizationWindow:undefined}),false);
  assert.equal(sameStabilizationWindow({...a,videoStabilize:undefined,stabilizationWindow:undefined},{...b,videoStabilize:undefined,stabilizationWindow:undefined}),true);
});

test("CEF compõe HTML puro com zero fontes e sem transferência dos quadros ao host", async (t) => {
  const directory = await tempDir(t, "ff-cef-html-plan-");
  await writeCefRenderPlan({
    capture: { frames: [], hashes: new Map(), rgbFrames: new Set(), background: false },
    sources: [], viewport: { width: 256, height: 256 }, fps: { num: 12, den: 1 },
    directory, outPath: join(directory, "html.mp4"), codec: "av1", preset: "draft", warnings: [],
  });
  const [version, , , background, sources, graph] = (await readFile(join(directory, "cef.plan"), "utf8")).split(/\r?\n/);
  assert.deepEqual([version, background, sources], ["frankframes-cef-v1", "0", "0"]);
  assert.match(graph!, /^\[cefhtml\].*libplacebo=.*format=vulkan\[out\]$/);
  assert.doesNotMatch(graph!, /hwupload|hwdownload|rawvideo|cefv\d/);
});

test("CEF usa texturas no grafo Vulkan e passa as dimensões da barra ao shader", async (t) => {
  const directory = await tempDir(t, "ff-cef-plan-");
  const video = { clipId: "source", fit: "cover" as const, position: [.5, .5] as [number, number],
    zoom: 1, fx: .5, fy: .5, filter: "none" };
  const progress = { x: 8, y: 8, width: 240, height: 4, radius: 2, fill: 40, rgba: [255, 106, 61, 255] as const };
  const fps = { num: 12, den: 1 };
  const viewport = { width: 256, height: 256 };
  await writeCefRenderPlan({
    capture: { frames: [{ video, glass: [], progress: { ...progress, rgba: [...progress.rgba] } }],
      hashes: new Map(), rgbFrames: new Set(), background: true },
    sources: [{ input: join(directory, "source.mp4"), timing: { clipId: "source", start: 0, offset: 0,
      playbackRate: 1, duration: 1, orientation: { rotation: 0, mirrored: false, displayWidth: 256, displayHeight: 256 } } }],
    viewport, fps, directory, startFrame: 6, outPath: join(directory, "video.mp4"), codec: "av1", preset: "high", targetVideoBitrate: 900_000, outputColorProfile: "rec709", warnings: [],
  });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.equal(plan.split(/\r?\n/)[2], "900000");
  assert.match(plan, /\[cefv0\]fps=/);
  assert.match(plan, /trim=start_frame=6:end_frame=7/);
  assert.match(plan, /\[cefbackground\]libplacebo/);
  assert.match(plan, /\[cefhtml\]libplacebo/);
  assert.match(plan, /custom_shader_path=progress\.hook/);
  assert.match(plan, /colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv[^\n]*,format=vulkan\[out\]/);
  assert.doesNotMatch(plan, /hwupload|hwdownload|ffconcat|\.png|rawvideo/);
  assert.deepEqual((await readdir(directory)).sort(), ["cef.plan", "layers.filter", "progress.hook"]);
});

test("CEF compõe gradiente atrás do vídeo e rejeita textura compartilhada", async t => {
  const directory=await tempDir(t,'ff-cef-underlay-plan-');
  const video={clipId:'v',fit:'cover' as const,position:[.5,.5] as [number,number],zoom:1,fx:.5,fy:.5,filter:'none'};
  const frame={video,glass:[],baseOpacity:.5,baseColor:[255,255,255] as [number,number,number],baseBackground:'background-image:linear-gradient(red,blue)'};
  const options={capture:{frames:[frame],hashes:new Map(),rgbFrames:new Set<number>(),background:true},sources:[{input:'source.mp4',timing:{clipId:'v',start:0,offset:0,duration:1,playbackRate:1,orientation:{rotation:0 as const,mirrored:false,displayWidth:256,displayHeight:256}}}],viewport:{width:256,height:256},fps:{num:30,den:1},directory,outPath:join(directory,'out.mp4'),codec:'av1' as const,preset:'draft' as const,warnings:[]};
  await writeCefRenderPlan(options);
  const graph=await readFile(join(directory,'layers.filter'),'utf8');
  assert.match(graph,/\[cefbackground\]\[base-alpha\]libplacebo/);
  assert.doesNotMatch(graph,/hwupload|hwdownload|rawvideo/);
  await assert.rejects(writeCefRenderPlan({...options,capture:{...options.capture,background:false}}),/textura de fundo ausente/);
  await assert.rejects(writeCefRenderPlan({...options,capture:{...options.capture,frames:[{...frame,background:'background-image:linear-gradient(black,transparent)'}]}}),/textura.*compartilhada/);
});

test("CEF comparte a fonte e aplica os recortes em duas metades do retrato", async (t) => {
  const directory = await tempDir(t, "ff-cef-stack-");
  const video = { clipId: "top", fit: "cover" as const, position: [0, .5] as [number, number],
    zoom: 1.5, fx: .3, fy: .5, filter: "none" };
  const bottomVideo = { ...video, clipId: "bottom", position: [1, .5] as [number, number], fx: .7 };
  const timing = { start: 0, offset: 1, duration: 1, playbackRate: 1,
    orientation: { rotation: 0 as const, mirrored: false, displayWidth: 1920, displayHeight: 1080 } };
  const input = join(directory, "source.mp4");
  await writeCefRenderPlan({
    capture: { frames: [{ video, bottomVideo, glass: [] }], hashes: new Map(), rgbFrames: new Set(), background: false },
    sources: [{ input, timing: { ...timing, clipId: "top" } }, { input, timing: { ...timing, clipId: "bottom" } }],
    viewport: { width: 1080, height: 1920 }, fps: { num: 30, den: 1 }, directory,
    outPath: join(directory, "video.mp4"), codec: "av1", preset: "high", warnings: [],
  });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.match(plan, /\[cefv0\]split=2\[camera0\]\[camera1\]/);
  assert.equal(plan.split("source.mp4").length, 2);
  assert.match(plan, /pos_y='idx\*960':pos_w=1080:pos_h=960/);
  assert.doesNotMatch(plan, /hwdownload|hwupload/);

});

test("CEF exige a contagem integral e nenhum callback em software", () => {
  const output = "MP4 Vulkan frames=12\nframes=12 texturas=3 software=0 segundos=1.250\n";
  assert.deepEqual(cefStatistics(output, 12), { frames: 12, textures: 3, software: 0, seconds: 1.25 });
  assert.throws(() => cefStatistics(output, 13), /MP4 integral/);
  assert.throws(() => cefStatistics(output.replace("software=0", "software=1"), 12), /MP4 integral/);
  assert.throws(() => cefStatistics(output.split("\n")[1]!, 12), /MP4 integral/);
});

test("câmera por camadas reproduz o recorte fracionário medido no pintor do Chrome", () => {
  const [width, height, x, y] = cropForVideo({
    clipId: "cut", fit: "cover", position: [0.5, 0.5], zoom: 1.04535,
    fx: 0.5, fy: 0.34, filter: "none",
  }, { width: 1080, height: 1920 }, { width: 1080, height: 1920 });
  assert.ok(Math.abs(width - 1034.04260) < 1e-4);
  assert.ok(Math.abs(height - 1836.77136) < 1e-4);
  assert.ok(Math.abs(x - 24 * 1080 / 1128) < 1e-8);
  assert.ok(Math.abs(y - 30 * 1920 / 2007) < 1e-8);
  assert.deepEqual(cropForVideo({
    clipId: "cover", fit: "cover", position: [.75, .5], zoom: 1.25, fx: .25, fy: .75, filter: "none",
  }, { width: 200, height: 100 }, { width: 100, height: 100 }), [80, 80, 69.6, 15.2]);
});

test("render por camadas une os cortes, o vidro e a barra animada sem recapturar o HTML estático", { timeout: 120_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    t.skip("Chrome pinado indisponível");
    return;
  }
  const pair = await resolveFfmpeg();
  try {
    await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=s=64x64:d=0.1", "-vf", "libplacebo", "-frames:v", "1", "-f", "null", "-"]);
  } catch {
    t.skip("FFmpeg com libplacebo e dispositivo Vulkan indisponível");
    return;
  }
  const dir = await tempDir(t, "ff-layered-");
  const source = join(dir, "source.mp4");
  const entry = join(dir, "index.html");
  const outPath = join(dir, "video.mp4");
  const checker = "mod(floor(X/4)+floor(Y/4),2)";
  await run(pair.ffmpeg, [
    "-v", "error", "-f", "lavfi", "-i",
    `color=s=96x96:r=12:d=2,geq=lum='47+128*(${checker})+40*gte(T,1)':cb=128:cr=128`,
    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=2",
    "-c:v", "mpeg4", "-c:a", "aac", "-y", source,
  ]);
  await writeFile(entry, `<!doctype html><style>
html,body {margin:0}
video {position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:brightness(.9)}
.glass {position:absolute;left:24px;top:24px;width:48px;height:48px;border-radius:6px;backdrop-filter:blur(5px)}
.bar {position:absolute;left:4px;top:4px;width:88px;height:6px;overflow:hidden;border-radius:3px}
.bar i {display:block;height:100%;width:0;background:rgb(17,247,111);animation:fill 1.5s linear forwards}
.container {position:absolute;inset:0;z-index:5;outline:3px none}
.container span {position:absolute;top:84px;left:8px}
@keyframes fill {to {width:100%}}
</style><main data-composition-id="demo" data-width="96" data-height="96" data-fps="12" data-duration="1.5">
<video src="source.mp4" data-clip-id="a" data-start="0" data-duration="0.75" data-camera="aproximar amount=1.08"></video>
<video src="source.mp4" data-clip-id="b" data-start="0.75" data-duration="0.75" data-offset="1"></video>
<div class="glass"></div><div class="bar"><i></i></div><div class="container"><span>Texto</span></div></main>`);
  const prepared = await prepare({ entry, layered: true, ...pair });
  assert.equal(prepared.manifest, undefined);
  assert.deepEqual(prepared.layeredSources?.map(({ timing }) => [timing.clipId, timing.start, timing.offset]), [
    ["a", 0, 0], ["b", 0.75, 1],
  ]);
  const result = await renderComposition({ entry, outPath, ...pair, vram: true, gpu: "software", workers: 1, preset: "draft" });
  assert.equal(result.frames, 18);
  assert.equal(result.videoRoute, "camadas");
  assert.ok(result.warnings.some((warning) => warning.includes("VRAM indisponível")));
  assert.ok(result.warnings.some((warning) => warning.includes("Captura CEF indisponível")));
  assert.equal(result.hashes.size, 1, "a barra varia sem exigir novos PNGs do restante do HTML");
  const { stdout } = await run(pair.ffmpeg, [
    "-v", "error", "-i", outPath, "-an", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ], { encoding: "buffer", maxBuffer: 1 << 20 });
  assert.equal(stdout.length, 18 * 96 * 96 * 3);
  const pixel = (frame: number, x: number, y: number): number[] => {
    const index = 3 * (frame * 96 * 96 + y * 96 + x);
    return [...stdout.subarray(index, index + 3)];
  };
  const samples = (frame: number, left: number, top: number): number[] =>
    Array.from({ length: 64 }, (_, i) => pixel(frame, left + i % 8, top + Math.floor(i / 8))[0]!);
  const span = (values: number[]): number => Math.max(...values) - Math.min(...values);
  const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
  assert.ok(span(samples(0, 6, 30)) > 65, "o padrão fora do vidro mantém o contraste");
  assert.ok(span(samples(0, 38, 38)) < 35, "o vidro reduz o contraste no interior da máscara");
  assert.ok(mean(samples(12, 6, 30)) > mean(samples(0, 6, 30)) + 25, "o segundo corte usa o offset da fonte");
  const [r, g, b] = pixel(17, 60, 7);
  assert.ok(g! > 180 && r! < 75 && b! > 60, "o compositor preenche a barra com a cor da página");
});

test("a opção por camadas sem vídeo mantém os frames integrais do produtor", { timeout: 120_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    t.skip("Chrome pinado indisponível");
    return;
  }
  const pair = await resolveFfmpeg();
  try {
    await run(pair.ffmpeg, ["-version"]);
  } catch {
    t.skip("FFmpeg indisponível");
    return;
  }
  const dir = await tempDir(t, "ff-layered-no-video-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<!doctype html><main data-composition-id="html" data-width="96" data-height="96" data-fps="12" data-duration="0.25">HTML</main>');
  const options = { entry, ...pair, gpu: "software", workers: 1, preset: "draft" } as const;
  const standard = await renderComposition({ ...options, outPath: join(dir, "standard.mp4") });
  const layered = await renderComposition({ ...options, outPath: join(dir, "layered.mp4"), layered: true });
  assert.deepEqual(layered.hashes, standard.hashes);
});

test("camadas alternam entre PNG transparente e opaco sem reiniciar a linha do tempo", { timeout: 120_000 }, async (t) => {
  const pair = await resolveFfmpeg();
  try {
    await resolveChrome();
    await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=s=96x96", "-vf", "libplacebo",
      "-frames:v", "1", "-f", "null", "-"]);
  } catch {
    t.skip("Chrome ou libplacebo indisponível");
    return;
  }
  const dir = await tempDir(t, "ff-layered-alpha-");
  const source = join(dir, "source.mp4");
  const entry = join(dir, "index.html");
  const outPath = join(dir, "output.mp4");
  await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=96x96:r=12:d=1",
    "-c:v", "mpeg4", "-y", source]);
  await writeFile(entry, `<!doctype html><style>
html,body{margin:0}
video,.flash{position:absolute;inset:0;width:100%;height:100%}
video{object-fit:cover}
.flash{background:red}
.corner{position:absolute;top:0;left:0;width:32px;height:32px;background:lime}
</style><main data-composition-id="flash" data-width="96" data-height="96" data-fps="12" data-duration="1">
<video src="source.mp4" data-duration="1" data-has-audio="false"></video>
<div class="flash" data-start="0.25" data-duration="0.25" data-track="1"></div>
<div class="corner" data-start="0.5" data-duration="0.5" data-track="1"></div>
</main>`);
  await renderComposition({ entry, outPath, ...pair, layered: true, gpu: "software", workers: 1, preset: "high" });
  const { stdout } = await run(pair.ffmpeg, ["-v", "error", "-xerror", "-i", outPath,
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer", maxBuffer: 1 << 20 });
  assert.equal(stdout.length, 12 * 96 * 96 * 3);
  const pixel = (frame: number, x: number, y: number): number[] => {
    const at = 3 * (frame * 96 * 96 + y * 96 + x);
    return [...stdout.subarray(at, at + 3)];
  };
  for (let frame = 0; frame < 12; frame += 1) {
    const [red, , blue] = pixel(frame, 60, 60);
    if (frame >= 3 && frame < 6) assert.ok(red! > blue! + 100, `flash opaco no frame ${frame}`);
    else assert.ok(blue! > red! + 100, `vídeo visível no frame ${frame}`);
    if (frame >= 6) {
      const [r, g, b] = pixel(frame, 16, 16);
      assert.ok(g! > Math.max(r!, b!) + 100, `camada seguinte no frame ${frame}`);
    }
  }
});

test("o render por camadas usa NVDEC na fonte aprovada quando NVENC está ativo", { timeout: 120_000 }, async (t) => {
  const pair = await resolveFfmpeg();
  try {
    await resolveChrome();
    await run(pair.ffmpeg, [
      "-v", "error", "-f", "lavfi", "-i", "color=s=256x256:d=0.25",
      "-vf", "libplacebo", "-frames:v", "1", "-c:v", "av1_nvenc", "-f", "null", "-",
    ]);
  } catch {
    t.skip("Chrome, Vulkan ou AV1 NVENC indisponível");
    return;
  }
  const dir = await tempDir(t, "ff-layered-nvdec-");
  const input = join(dir, "input.mp4");
  try {
    await run(pair.ffmpeg, [
      "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=256x256:r=12:d=0.25",
      "-c:v", "libopenh264", "-y", input,
    ]);
  } catch {
    t.skip("fixture H.264 indisponível no FFmpeg local");
    return;
  }
  try {
    const { stderr } = await run(pair.ffmpeg, [
      "-v", "debug", "-hwaccel", "cuda", "-hwaccel_output_format", "nv12",
      "-i", input, "-frames:v", "1", "-f", "null", "-",
    ]);
    if (!stderr.includes("Format cuda chosen by get_format()")) {
      t.skip("NVDEC H.264 indisponível");
      return;
    }
  } catch {
    t.skip("NVDEC H.264 indisponível");
    return;
  }
  const entry = join(dir, "index.html");
  await writeFile(entry, `<!doctype html><style>html,body{margin:0}
    video{position:absolute;inset:0;width:100vw;height:100vh;object-fit:fill;object-position:50% 50%}</style>
    <main data-composition-id="nvdec" data-width="256" data-height="256" data-fps="12" data-duration="0.25">
    <video src="input.mp4" data-duration="0.25" data-has-audio="false"></video></main>`);
  const progress: string[] = [];
  const result = await renderComposition({
    entry, outPath: join(dir, "output.mp4"), ...pair, layered: true, gpu: "hardware", workers: 1, preset: "draft",
    onProgress: (stage, _percent, message) => { if (stage === "encode" && message !== undefined) progress.push(message); },
  });
  assert.equal(result.frames, 3);
  assert.ok(progress.includes("NVDEC em 1 fonte(s)"));
  assert.equal(result.warnings.some((warning) => warning.includes("NVDEC")), false);
});

test("VRAM aplica a máscara de vidro no frame certo e compõe a barra em AV1 Vulkan", { timeout: 120_000 }, async (t) => {
  const pair = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-layered-vram-");
  const input = join(dir, "source.mp4");
  try {
    await resolveChrome();
    await run(pair.ffmpeg, [
      "-v", "error", "-f", "lavfi", "-i", "color=s=256x256:r=12:d=1.2,geq=lum='36+176*mod(floor(X/4)+floor(Y/4),2)':cb=128:cr=128",
      "-c:v", "libopenh264", "-y", input,
    ]);
    await run(pair.ffmpeg, [
      "-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk",
      "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-i", input,
      "-vf", "scale_vulkan=format=nv12", "-frames:v", "1", "-c:v", "av1_vulkan", "-f", "null", "-",
    ]);
  } catch {
    t.skip("Chrome ou Vulkan Video NVIDIA indisponível");
    return;
  }
  const entry = join(dir, "index.html");
  const outPath = join(dir, "output.mp4");
  await writeFile(entry, `<!doctype html><style>
html,body{margin:0}
video{position:absolute;inset:0;width:100vw;height:100vh;object-fit:cover;filter:contrast(1.1)}
.bg{position:absolute;inset:0;background:linear-gradient(transparent,#00204050)}
.glass{position:absolute;left:48px;top:80px;width:160px;height:104px;border-radius:16px;backdrop-filter:blur(10px)}
.flash{position:absolute;inset:0;background:red}
.bar{position:absolute;left:8px;top:8px;width:240px;height:4px;overflow:hidden;border-radius:2px}
.bar i{display:block;height:100%;width:0;background:#ff6a3d;animation:fill 1s linear forwards}
@keyframes fill{to{width:100%}}
</style><main data-composition-id="vram" data-width="256" data-height="256" data-fps="12" data-duration="1">
<video src="source.mp4" data-duration="1" data-has-audio="false"></video>
<div class="bg"></div><div class="glass" data-start="0.5" data-duration="0.5"></div>
<div class="flash" data-start="0.25" data-duration="0.25"></div><div class="bar"><i></i></div>
</main>`);
  const progress: string[] = [];
  const result = await renderComposition({
    entry, outPath, ...pair, vram: true, gpu: "hardware", workers: 1, preset: "high",
    onProgress: (_stage, _percent, message) => { if (message !== undefined) progress.push(message); },
  });
  t.diagnostic(`rota de vídeo: ${result.videoRoute}; ${progress.filter(message => /VRAM|NVDEC|Vulkan/.test(message)).join("; ")}`);
  assert.equal(result.frames, 12);
  assert.ok(progress.includes("Vulkan em VRAM da decodificação ao encode"));
  const { stdout } = await run(pair.ffmpeg, [
    "-v", "error", "-i", outPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ], { encoding: "buffer", maxBuffer: 3 << 20 });
  const at = (f: number, x: number, y: number): number => 3 * (f * 256 * 256 + y * 256 + x);
  const range = (frame: number): number => {
    const values = Array.from({ length: 12 }, (_, i) => stdout[at(frame, 113 + i, 125)]!);
    return Math.max(...values) - Math.min(...values);
  };
  assert.ok(range(2) > 80, "o vidro ainda está invisível no frame 2");
  const flash = at(4, 130, 125);
  assert.ok(stdout[flash]! > stdout[flash + 2]! + 100, "o quadro opaco aparece em VRAM");
  assert.ok(range(7) < 30, "o vidro borra o fundo depois de entrar");
  const fill = at(10, 130, 9);
  assert.ok(stdout[fill]! > stdout[fill + 1]! + 65, "a barra laranja chegou ao meio");
  const redAverage = (y: number): number => {
    const values = Array.from({ length: 16 }, (_, x) => stdout[at(11, 96 + x, y)]!);
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  };
  assert.ok(redAverage(40) - redAverage(240) > 15, "o gradiente escurece a base até o último frame");
  if (result.videoRoute === "cef-vulkan") {
    const cutPath = join(dir, "range.mp4");
    const cut = await renderComposition({ entry, outPath: cutPath, ...pair, vram: true, strictVram: true, gpu: "hardware", workers: 1, preset: "high", frameRange: { startFrame: 3, endFrame: 9 } });
    assert.equal(cut.videoRoute, "cef-vulkan");
    assert.equal(cut.frames, 6);
    const pixels = (await run(pair.ffmpeg, ["-v", "error", "-i", cutPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer", maxBuffer: 3 << 20 })).stdout;
    for (const [frame, x, y] of [[4, 130, 125], [7, 125, 125], [8, 130, 9]]) {
      const reference = at(frame!, x!, y!);
      const actual = at(frame! - 3, x!, y!);
      for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(stdout[reference + channel]! - pixels[actual + channel]!) < 35, `frame ${frame}, canal ${channel}`);
    }
  }
});

test("CEF compõe duas fontes com opacidade variável e tempos independentes", async (t) => {
  const directory = await tempDir(t, "ff-cef-blend-");
  const video = { clipId: "a", fit: "cover" as const, position: [.5, .5] as [number, number], zoom: 1, fx: .5, fy: .5, filter: "none" };
  const top = { ...video, clipId: "b" };
  const timing = { start: 0, offset: 0, duration: 2, playbackRate: 1, orientation: { rotation: 0 as const, mirrored: false, displayWidth: 256, displayHeight: 256 } };
  await writeCefRenderPlan({ capture: { frames: [0, .5, 1].map(opacity => ({ video, videoLayers: [{ video, opacity: 1 }, { video: top, opacity }], glass: [] })), hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [{ input: "a.mp4", timing: { ...timing, clipId: "a" } }, { input: "b.mp4", timing: { ...timing, clipId: "b", offset: .5 } }], viewport: { width: 256, height: 256 }, fps: { num: 4, den: 1 }, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "high", warnings: [] });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.match(plan, /trim=start_frame=2:end_frame=5/);
  assert.match(plan, /custom_shader_path=video-opacity\.hook/);
  assert.match(plan, /inputs=2/);
  assert.doesNotMatch(plan, /hwdownload|hwupload/);
  const translated = { ...top, translation: [12, 0] as [number, number] };
  const lower = { ...video, translation: [-4, 2] as [number, number] };
  await writeCefRenderPlan({ capture: { frames: [{ video: lower, baseColor: [20, 30, 40], videoLayers: [{ video: lower, opacity: 1 }, { video: translated, opacity: .5 }], glass: [] }], hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [{ input: "a.mp4", timing: { ...timing, clipId: "a" } }, { input: "b.mp4", timing: { ...timing, clipId: "b" } }], viewport: { width: 256, height: 256 }, fps: { num: 4, den: 1 }, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "high", warnings: [] });
  const translatedPlan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.match(translatedPlan, /custom_shader_path=base-opacity\.hook/);
  assert.match(translatedPlan, /custom_shader_path=video-upper-translation\.hook/);
  assert.doesNotMatch(translatedPlan, /custom_shader_path=video-black\.hook/);
  assert.doesNotMatch(translatedPlan, /hwdownload|hwupload/);
  await assert.rejects(writeCefRenderPlan({ capture: { frames: [{ video: lower, glass: [] }], hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [{ input: "a.mp4", timing: { ...timing, clipId: "a" } }], viewport: { width: 256, height: 256 }, fps: { num: 4, den: 1 }, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "high", warnings: [] }), /fundo sólido compatível/);

});

test("CEF recompõe PTS e remove auxiliares em cortes sem blend", async (t) => {
  const directory = await tempDir(t, "ff-cef-single-pts-");
  const video = { clipId: "a", fit: "cover" as const, position: [.5, .5] as [number, number], zoom: 1, fx: .5, fy: .5, filter: "none" };
  const timing = { start: 0, offset: 0, duration: 2, playbackRate: 1, orientation: { rotation: 0 as const, mirrored: false, displayWidth: 256, displayHeight: 256 } };
  await writeCefRenderPlan({ capture: { frames: [video, video, {...video, clipId: "b"}, {...video, clipId: "b"}].map(video => ({video, glass: []})), hashes: new Map(), rgbFrames: new Set(), background: false }, sources: ["a", "b"].map(clipId => ({input: `${clipId}.mp4`, timing: {...timing, clipId}})), viewport: {width: 256, height: 256}, fps: {num: 4, den: 1}, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "high", warnings: [] });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.match(plan, /concat=n=2:v=1:a=0,select='not\(eq\(n,2\)\)\*not\(eq\(n,5\)\)',settb=1\/4,setpts=N\[video0\]/);
  assert.doesNotMatch(plan, /hwdownload|hwupload/);
});

test("CEF reúne somente metades contínuas com os mesmos quadros da fonte", async t => {
  const directory = await tempDir(t, "ff-cef-continuous-");
  const video = { clipId: "a", fit: "cover" as const, position: [.5, .5] as [number, number], zoom: 1, fx: .5, fy: .5, filter: "none" };
  const orientation = { rotation: 0 as const, mirrored: false, displayWidth: 256, displayHeight: 256 };
  const first = { clipId: "a", start: 0, offset: 0, duration: 1, playbackRate: 1.5, orientation };
  const second = { clipId: "b", start: 1, offset: 1.5, duration: 1, playbackRate: 1.5, orientation };
  const build = async (input: string, offset: number) => {
    await writeCefRenderPlan({ capture: { frames: [video, { ...video, clipId: "b" }, { ...video, clipId: "b" }].map(item => ({ video: item, glass: [] })), hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [{ input: "same.mp4", timing: first }, { input, timing: { ...second, offset } }], viewport: { width: 256, height: 256 }, fps: { num: 30, den: 1 }, startFrame: 29, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "draft", warnings: [] });
    return (await readFile(join(directory, "cef.plan"), "utf8")).replaceAll("\r\n", "\n");
  };
  const merged = await build("same.mp4", 1.5);
  assert.equal(merged.split("\n")[4], "1"); assert.doesNotMatch(merged, /concat=n=2/);
  const discontinuous = await build("same.mp4", 1.6);
  assert.equal(discontinuous.split("\n")[4], "2"); assert.match(discontinuous, /concat=n=2/);
  const other = await build("other.mp4", 1.5);
  assert.equal(other.split("\n")[4], "2"); assert.match(other, /concat=n=2/);
  await writeCefRenderPlan({ capture: { frames: [video, { ...video, clipId: "b" }, { ...video, clipId: "b" }, { ...video, clipId: "b" }].map(item => ({ video: item, glass: [] })), hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [{ input: "same.mp4", timing: { ...first, duration: 0.333333, playbackRate: 1.25 } }, { input: "same.mp4", timing: { ...second, start: 0.333333, offset: 0.416666, duration: 1, playbackRate: 1.25 } }], viewport: { width: 256, height: 256 }, fps: { num: 30, den: 1 }, startFrame: 9, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "draft", warnings: [] });
  const phaseMismatch = (await readFile(join(directory, "cef.plan"), "utf8")).replaceAll("\r\n", "\n");
  assert.equal(phaseMismatch.split("\n")[4], "2"); assert.match(phaseMismatch, /concat=n=2/);
  const cut = Number((31 * 1001 / 30000).toFixed(12));
  await writeCefRenderPlan({ capture: { frames: Array.from({length:12},(_,i)=>({ video:i<5 ? video : {...video,clipId:"b"}, glass: [] })), hashes:new Map(), rgbFrames:new Set(), background:false }, sources:[
    { input:"same.mp4", timing:{...first,start:0,offset:0.4,duration:cut,playbackRate:1} },
    { input:"same.mp4", timing:{...second,start:cut,offset:Number((0.4+cut).toFixed(12)),duration:Number((2-cut).toFixed(12)),playbackRate:1} },
  ], viewport:{width:256,height:256}, fps:{num:30000,den:1001}, startFrame:26, directory, outPath:join(directory,"out.mp4"),codec:"av1",preset:"draft",warnings:[] });
  const fractional = (await readFile(join(directory,"cef.plan"),"utf8")).replaceAll("\r\n","\n");
  assert.equal(fractional.split("\n")[4],"1", "um vídeo contínuo deve usar uma só entrada quando os quadros coincidem");
});

test("CEF reúne interpolação somente em trechos contínuos com a mesma qualidade", async t => {
  const directory=await tempDir(t,"ff-cef-interpolation-continuous-");
  const video={clipId:"a",fit:"cover" as const,position:[.5,.5] as [number,number],zoom:1,fx:.5,fy:.5,filter:"none"};
  const orientation={rotation:0 as const,mirrored:false,displayWidth:256,displayHeight:256};
  const build=async (quality:"fast"|"medium",offset:number,window?:{first:{elapsed:number;duration:number};second:{elapsed:number;duration:number}})=>{
    await writeCefRenderPlan({capture:{frames:[video,{...video,clipId:"b"},{...video,clipId:"b"}].map(item=>({video:item,glass:[]})),hashes:new Map(),rgbFrames:new Set(),background:false},sources:[
      {input:"same.mp4",timing:{clipId:"a",start:0,offset:0,duration:1,playbackRate:.5,orientation},frameInterpolation:"fast",...(window?{interpolationWindow:window.first}:{})},
      {input:"same.mp4",timing:{clipId:"b",start:1,offset,duration:1,playbackRate:.5,orientation},frameInterpolation:quality,...(window?{interpolationWindow:window.second}:{})}],
      viewport:{width:256,height:256},fps:{num:24,den:1},startFrame:23,directory,outPath:join(directory,"out.mp4"),codec:"av1",preset:"draft",warnings:[]});
    return (await readFile(join(directory,"cef.plan"),"utf8")).replaceAll("\r\n","\n");
  };
  const same=await build("fast",.5); assert.equal(same.split("\n")[4],"1"); assert.doesNotMatch(same,/concat=n=2/);
  for(const plan of [await build("medium",.5),await build("fast",.6)]){
    assert.equal(plan.split("\n")[4],"2"); assert.match(plan,/concat=n=2/);
  }
  const shared=await build("fast",.5,{first:{elapsed:0,duration:2},second:{elapsed:1,duration:2}});
  assert.equal(shared.split("\n")[4],"1");
  const different=await build("fast",.5,{first:{elapsed:0,duration:2},second:{elapsed:1,duration:3}});
  assert.equal(different.split("\n")[4],"2");
});

test("CEF prolonga o último PTS selecionado antes de reamostrar", async t => {
  const directory = await tempDir(t, "ff-cef-last-pts-");
  const video = { clipId: "a", fit: "cover" as const, position: [.5, .5] as [number, number], zoom: 1, fx: .5, fy: .5, filter: "none" };
  await writeCefRenderPlan({ capture: { frames: Array.from({ length: 8 }, () => ({ video, glass: [] })), hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [{ input: "a.mp4", timing: { clipId: "a", start: 0, offset: 0, duration: 3, playbackRate: .75, orientation: { rotation: 0, mirrored: false, displayWidth: 256, displayHeight: 256 } } }], viewport: { width: 256, height: 256 }, fps: { num: 30000, den: 1001 }, startFrame: 22, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "high", warnings: [] });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.match(plan, /setpts='[^']+',tpad=stop=8:stop_mode=clone,fps=fps=30000\/1001:start_time=0/);
});

test("CEF aceita translação com sobreposição parcial", async t => {
  const directory = await tempDir(t, "ff-cef-push-");
  const a = { clipId: "a", fit: "cover" as const, position: [.5, .5] as [number, number], zoom: 1, fx: .5, fy: .5, filter: "none" };
  const b = { ...a, clipId: "b" };
  const timing = { start: 0, offset: 0, duration: 3, playbackRate: 1, orientation: { rotation: 0 as const, mirrored: false, displayWidth: 256, displayHeight: 256 } };
  const frames = [{ video: a, glass: [] }, { video: a, videoLayers: [{ video: { ...a, translation: [-64, 0] as [number, number] }, opacity: 1 }, { video: { ...b, translation: [192, 0] as [number, number] }, opacity: 1 }], glass: [] }, { video: b, glass: [] }];
  await writeCefRenderPlan({ capture: { frames, hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [a,b].map(v => ({ input: `${v.clipId}.mp4`, timing: { ...timing, clipId: v.clipId } })), viewport: { width: 256, height: 256 }, fps: { num: 4, den: 1 }, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "high", warnings: [] });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.match(plan, /video-translation-0\.hook/);
  assert.match(plan, /video-translation-1\.hook/);
  assert.doesNotMatch(plan, /hwdownload|hwupload/);
});
