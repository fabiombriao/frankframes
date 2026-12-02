// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { FRAMES_ERROR_CODES, FramesError, inspectFrames, lumaStats, parseFrameTimes } from "../src/frames.ts";
import type { FramesReport } from "../src/frames.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { makeFrameFixture } from "../../../scripts/test-support/frame-fixture.ts";
import { inspectVulkanLuma, inspectVulkanLumaGroup, writeFrameLumaShader } from "../src/frame-luma-vulkan.ts";
import { probeVideoDuration } from "@frankframes/engine";

const run = promisify(execFile);

test("inspeção Vulkan recusa erro de shader mesmo sem pacote de métricas", async t => {
  const dir = await tempDir(t, "ff-frames-shader-");
  const options = { ffmpeg: "fake", input: "video.mp4", directory: dir };
  const gpuLog = "Device 0 selected: NVIDIA\nVulkan decoder initialization successful\npixfmt:vulkan\n";
  const simulate = (message: string, bytes = Buffer.alloc(0)) => async () => ({ stdout: bytes, stderr: Buffer.from(gpuLog + message) });
  const packet = Buffer.from([0, 0, 73, 255, 0, 0, 179, 255, 0, 0, 73, 255, 0, 0, 179, 255]);
  for (const message of ["shaderc status error: invalid shader", "Failed executing hook"]) {
    await assert.rejects(inspectVulkanLuma({ ...options, time: 0 }, simulate(message)), /shader/i);
    await assert.rejects(inspectVulkanLumaGroup(options, [0, 0.2], simulate(message)), /shader/i);
    await assert.rejects(inspectVulkanLuma({ ...options, time: 0 }, simulate(message, packet)), /shader/i);
    await assert.rejects(inspectVulkanLumaGroup(options, [0, 0.2], simulate(message, packet)), /shader/i);
  }
  assert.equal(await inspectVulkanLuma({ ...options, time: 0 }, simulate("shaderc: 0 errors")), null);
  assert.deepEqual(await inspectVulkanLumaGroup(options, [0, 0.2], simulate("shaderc: 0 errors")), { frames: [null, null], bytes: 0 });
});

test("inspeção cancelada antes da sondagem não cria arquivos nem mascara o cancelamento", async t => {
  const dir = await tempDir(t, "ff-frames-canceled-");
  const source = join(dir, "input.mp4");
  await writeFile(source, "fonte preservada");
  const controller = new AbortController();
  const reason = new Error("cancelamento solicitado");
  controller.abort(reason);
  const outDir = join(dir, "frames");
  await assert.rejects(inspectFrames({ ffmpeg: "não executado", ffprobe: "não executado", input: source, at: "50%", outDir, signal: controller.signal }), error => error === reason);
  assert.equal(existsSync(outDir), false);
  assert.equal(await readFile(source, "utf8"), "fonte preservada");
});

function timeError(spec: string, duration: number): FramesError {
  try {
    parseFrameTimes(spec, duration);
  } catch (error) {
    assert.ok(error instanceof FramesError, `esperava FramesError para "${spec}"`);
    return error;
  }
  assert.fail(`"${spec}" devia falhar`);
}

test("parseFrameTimes: porcentagem é relativa à duração e segundos valem como estão", () => {
  assert.deepEqual(parseFrameTimes("10%,50%", 4), [0.4, 2]);
  assert.deepEqual(parseFrameTimes("1.5, 3", 4), [1.5, 3]);
  assert.deepEqual(parseFrameTimes("0", 4), [0]);
});

test("parseFrameTimes: ordena e remove repetidos (a 1 ms)", () => {
  assert.deepEqual(parseFrameTimes("50%,2,10%,2.0004", 4), [0.4, 2]);
});

test("parseFrameTimes: instante fora de [0, duração) e forma inválida dão E_FRAMES_TIME com dica", () => {
  for (const spec of ["5", "4", "100%", "150%", "abc", "-1", "", "1,,2", "1..5", "10 %"]) {
    const error = timeError(spec, 4);
    assert.equal(error.code, "E_FRAMES_TIME", spec);
    assert.match(error.hint, /--at 10%,2\.5/);
  }
});

test("FRAMES_ERROR_CODES lista exatamente os códigos que o comando emite", () => {
  assert.deepEqual([...FRAMES_ERROR_CODES], ["E_FRAMES_INPUT", "E_FRAMES_TIME", "E_FRAMES_GPU"]);
});

test("lumaStats: frame chapado tem desvio 0 e o gradiente não", () => {
  const flat = lumaStats(new Uint8Array(2304).fill(40));
  assert.equal(flat.meanLuma, 40);
  assert.equal(flat.stdLuma, 0);
  const ramp = lumaStats(Uint8Array.from({ length: 2304 }, (_, i) => i % 256));
  assert.ok(ramp.stdLuma > 50);
});

async function ffmpegPair(): Promise<{ ffmpeg: string; ffprobe: string } | undefined> {
  try {
    const pair = await resolveFfmpeg();
    await run(pair.ffmpeg, ["-hide_banner", "-version"], { timeout: 15_000 });
    await run(pair.ffprobe, ["-hide_banner", "-version"], { timeout: 15_000 });
    return { ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe };
  } catch {
    return undefined;
  }
}

test("inspectFrames: preto em 0,5 s é chapado, o padrão de teste em 1,5 s não; PNG existe", async (t) => {
  const pair = await ffmpegPair();
  if (pair === undefined) {
    t.skip("FFmpeg/FFprobe indisponível");
    return;
  }
  const dir = await tempDir(t, "ff-frames-");
  const { video, route } = await makeFrameFixture(pair.ffmpeg, dir);

  if (route === "nvidia") {
    await writeFrameLumaShader(dir);
    const controller = new AbortController();
    const pending = inspectVulkanLuma({ ffmpeg: pair.ffmpeg, input: video, directory: dir, time: 0.5, signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (error: Error) => error.name === "AbortError");
  }

  const report = await inspectFrames({ ...pair, input: video, at: "0.5,1.5", outDir: join(dir, "frames") });
  assert.equal(report.frames.length, 2);
  assert.ok(Math.abs(report.durationSeconds - 2) < 0.1, `duração ${report.durationSeconds}`);
  const [black, pattern] = report.frames;
  assert.equal(black!.t, 0.5);
  assert.equal(black!.uniform, true, `preto: std ${black!.stdLuma}`);
  assert.ok(black!.meanLuma < 20);
  assert.equal(pattern!.t, 1.5);
  assert.equal(pattern!.uniform, false, `padrão: std ${pattern!.stdLuma}`);
  assert.ok(pattern!.stdLuma > 2);
  for (const frame of report.frames) assert.ok(existsSync(frame.png), `PNG ausente: ${frame.png}`);
  assert.match(black!.png, /t-500\.png$/);
  const statsDir = join(dir, "sem-png");
  const stats = await inspectFrames({ ...pair, input: video, at: "0.5,1.5", outDir: statsDir, statsOnly: true });
  assert.equal(existsSync(statsDir), false);
  assert.deepEqual(stats.frames, report.frames.map(({ png, ...frame }) => frame));
  if (route === "nvidia") {
    assert.deepEqual(report.processing, { route: "vulkan", analysisReadbackBytes: 32 });
    assert.deepEqual(stats.processing, report.processing);
    assert.ok(Math.abs(pattern!.meanLuma - 127.5) < 1.5);
    assert.ok(Math.abs(pattern!.stdLuma - 127.5) < 1.5);
    const still = await readFile(pattern!.png);
    assert.deepEqual([still.readUInt32BE(16), still.readUInt32BE(20)], [256, 256]);
    const nearest = await inspectFrames({ ...pair, input: video, at: "0.966,0.967,1", outDir: statsDir, statsOnly: true });
    assert.deepEqual(nearest.frames.map(frame => frame.uniform), [true, false, false]);
    assert.equal(nearest.processing?.analysisReadbackBytes, 32);
    const groupedPng = await inspectFrames({ ...pair, input: video, at: "0.966,0.967,1", outDir: join(dir, "png-group") });
    assert.equal(groupedPng.processing?.analysisReadbackBytes, 32, "instantes no mesmo quadro devem compartilhar a redução");
    assert.deepEqual(groupedPng.frames.map(({ png, ...frame }) => frame), nearest.frames);
    assert.deepEqual(await readFile(groupedPng.frames[1]!.png), await readFile(groupedPng.frames[2]!.png));
    for (const frame of groupedPng.frames) {
      const single: FramesReport = await inspectFrames({ ...pair, input: video, at: String(frame.t), outDir: join(dir, `single-${frame.t}`) });
      assert.deepEqual(await readFile(frame.png), await readFile(single.frames[0]!.png));
    }
    return;
  }
  for (const frame of report.frames) {
    const reference = join(dir, `reference-${frame.t}.png`);
    await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", String(frame.t), "-i", video, "-an", "-frames:v", "1", "-y", reference]);
    const { stdout: gray } = await run(pair.ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", String(frame.t), "-i", video, "-an", "-frames:v", "1", "-vf", "scale=64:36,format=gray", "-f", "rawvideo", "pipe:1"], { encoding: "buffer" });
    assert.deepEqual(await readFile(frame.png), await readFile(reference));
    const stats = lumaStats(gray);
    assert.equal(frame.meanLuma, Math.round(stats.meanLuma * 10) / 10);
    assert.equal(frame.stdLuma, Math.round(stats.stdLuma * 10) / 10);
    assert.equal(frame.uniform, stats.stdLuma < 2);
  }

});

test("inspectFrames: arquivo inexistente ou que não é vídeo dá E_FRAMES_INPUT com dica de renderizar", async (t) => {
  const pair = await ffmpegPair();
  if (pair === undefined) {
    t.skip("FFmpeg/FFprobe indisponível");
    return;
  }
  const dir = await tempDir(t, "ff-frames-");
  await assert.rejects(
    inspectFrames({ ...pair, input: join(dir, "nao-existe.mp4"), at: "50%", outDir: join(dir, "f") }),
    (error: FramesError) => error.code === "E_FRAMES_INPUT" && /render/.test(error.hint),
  );
  const lixo = join(dir, "lixo.mp4");
  await writeFile(lixo, "isto não é um vídeo");
  await assert.rejects(
    inspectFrames({ ...pair, input: lixo, at: "50%", outDir: join(dir, "f") }),
    (error: FramesError) => error.code === "E_FRAMES_INPUT",
  );
});

test("EDT-112: percentuais usam duração do vídeo, mesmo com áudio mais longo", {timeout:60000}, async t => {
  const pair=await ffmpegPair(); if(!pair) return t.skip("FFmpeg/FFprobe indisponível");
  const dir=await tempDir(t,"ff-frames-audio-long-");
  const {video,route}=await makeFrameFixture(pair.ffmpeg,dir), mixed=join(dir,"audio-longo.mp4");
  await run(pair.ffmpeg,["-nostdin","-v","error","-i",video,"-f","lavfi","-i","sine=frequency=440:duration=4","-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-y",mixed],{windowsHide:true});
  const report=await inspectFrames({...pair,input:mixed,at:"50%,90%",outDir:join(dir,"stats"),statsOnly:true});
  assert.ok(Math.abs(report.durationSeconds-2)<0.05,`duração ${report.durationSeconds}`);
  assert.deepEqual(report.frames.map(frame=>frame.t),[1,1.8]);
  assert.equal(report.processing?.route,route === "nvidia" ? "vulkan" : "cpu");
  assert.deepEqual(report.frames.map(frame=>frame.uniform),[false,false]);
  if(route === "nvidia") assert.equal(report.processing?.analysisReadbackBytes,32);
  await assert.rejects(inspectFrames({...pair,input:mixed,at:"2",outDir:join(dir,"bad"),statsOnly:true}),{code:"E_FRAMES_TIME"});
});

test("EDT-112: matriz não suportada mantém diagnóstico da rota Vulkan", {timeout:60000}, async t => {
  const pair=await ffmpegPair(); if(!pair) return t.skip("FFmpeg/FFprobe indisponível");
  const dir=await tempDir(t,"ff-frames-angle-"), fixture=await makeFrameFixture(pair.ffmpeg,dir);
  if(fixture.route!=="nvidia") return t.skip("exige GPU NVIDIA para validar diagnóstico Vulkan");
  const rotated=join(dir,"rotated.mp4");
  await run(pair.ffmpeg,["-nostdin","-v","error","-display_rotation","45","-i",fixture.video,"-map","0:v:0","-c","copy","-y",rotated],{windowsHide:true});
  await assert.rejects(inspectFrames({...pair,input:rotated,at:"0.5",outDir:join(dir,"frames"),statsOnly:true}),{code:"E_FRAMES_GPU"});
});

test("EDT-112: sonda usa contêiner quando a faixa não informa duração", {timeout:60000}, async t => {
  const pair=await ffmpegPair(); if(!pair) return t.skip("FFmpeg/FFprobe indisponível");
  const dir=await tempDir(t,"ff-frames-no-duration-"), fixture=await makeFrameFixture(pair.ffmpeg,dir), source=join(dir,"source.mkv");
  await run(pair.ffmpeg,["-nostdin","-v","error","-i",fixture.video,"-map","0:v:0","-c","copy","-y",source],{windowsHide:true});
  const {stdout}=await run(pair.ffprobe,["-v","error","-select_streams","v:0","-show_entries","stream=duration:format=duration","-of","json",source],{windowsHide:true});
  const probe=JSON.parse(stdout) as {streams:Array<{duration?:string}>;format:{duration:string}};
  assert.equal(probe.streams[0]?.duration,undefined);
  assert.ok(Number(probe.format.duration)>0);
  assert.equal(await probeVideoDuration(pair.ffprobe,source),Number(probe.format.duration));
});
