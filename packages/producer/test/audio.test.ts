import { editKeyframes } from "../src/keyframes-edit.ts";
import { audioClipsFor } from "../src/preview-audio.ts";
// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { trimClipStart, splitClip, applyStudioClipPatch, extractClipAudio } from "../src/edit.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  AUDIO_ERROR_CODES,
  AudioTruePeakError,
  DELIVERY_LOUDNESS,
  TRUE_PEAK_MARGIN_DB,
  buildAudioGraph,
  keyframeExpression,
  enforceTruePeak,
  isSilentMeasurement,
  measureLoudness,
  mixAudio,
  truePeakCorrectionDb,
} from "../src/audio.ts";
import type { AudioClip, MeasuredLoudness } from "../src/audio.ts";
import { RENDER_ERROR_CODES } from "../src/errors.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { physicalVideoGpuPolicy } from "../src/video-gpu-policy.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

test("ducking mantém música atenuada durante vozes sobrepostas no AAC", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-duck-overlap-");
  const music = join(dir, "music.wav"), voice = join(dir, "voice.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=5", "-y", music]);
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "5", "-y", voice]);
  const base = clip({ clipId: "music", file: music, duration: 5, role: "music" });
  const v = (id: string, start: number, duration: number) => clip({ clipId: id, file: voice, start, duration, role: "voice" });
  const overlap = join(dir, "overlap.m4a"), continuous = join(dir, "continuous.m4a");
  for (const [outPath, clips] of [[overlap, [base, v("a", 1, 2), v("b", 2, 2)]], [continuous, [base, v("c", 1, 3)]]] as const) {
    await mixAudio({ ffmpeg, clips: [...clips], totalSeconds: 5, outPath, format: "aac", loudness: false });
  }
  const decode = async (file: string, raw: string) => { await run(ffmpeg, ["-v", "error", "-i", file, "-f", "s16le", "-y", raw]); return readFile(raw); };
  const a = await decode(overlap, join(dir, "a.pcm")), b = await decode(continuous, join(dir, "b.pcm"));
  assert.ok(a.equals(b), "vozes sobrepostas devem ter o mesmo envelope de uma janela contínua");
});

async function binaryAvailable(binary: string): Promise<boolean> {
  try {
    await run(binary, ["-hide_banner", "-version"], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

function clip(overrides: Partial<AudioClip> & Pick<AudioClip, "clipId" | "file">): AudioClip {
  return {
    start: 0,
    duration: 1,
    offset: 0,
    playbackRate: 1,
    volume: 1,
    ...overrides,
  };
}

test("mix preserva lacunas nos timestamps de áudio da fonte", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-audio-timestamps-");
  const source = join(dir, "source.mka"), output = join(dir, "mix.wav"), raw = join(dir, "mix.pcm");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-af", "asetpts=PTS+if(gte(T\\,1)\\,0.2/TB\\,0)", "-c:a", "pcm_s16le", "-y", source]);
  await mixAudio({ ffmpeg, clips: [clip({ clipId: "a", file: source, duration: 2.2 })], totalSeconds: 2.2, outPath: output, format: "wav", loudness: false });
  await run(ffmpeg, ["-v", "error", "-i", output, "-ac", "1", "-f", "s16le", "-y", raw]);
  const pcm = await readFile(raw);
  const energy = (start: number) => { let sum = 0; for (let i = start * 48000; i < (start + 0.05) * 48000; i++) sum += Math.abs(pcm.readInt16LE(Math.round(i) * 2)); return sum; };
  assert.ok(energy(1.1) < 1000, "lacuna deve produzir silêncio na posição original");
  assert.ok(energy(1.3) > 100_000, "áudio deve continuar após a lacuna");
});

test("trecho normalizado preserva as amostras do master com níveis distintos", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-master-range-");
  const source = join(dir, "source.wav");
  const master = join(dir, "master.wav");
  const range = join(dir, "range.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=8", "-af", "volume='if(lt(t,4),0.03,1)':eval=frame", "-y", source]);
  const clips = [clip({ clipId: "a", file: source, duration: 8 })];
  await mixAudio({ ffmpeg, clips, totalSeconds: 8, outPath: master, format: "wav" });
  await mixAudio({ ffmpeg, clips, totalSeconds: 2, startSeconds: 1, outPath: range, format: "wav" });
  const pcm = async (input: string, output: string) => {
    await run(ffmpeg, ["-v", "error", "-i", input, "-f", "s16le", "-acodec", "pcm_s16le", "-y", output]);
    return readFile(output);
  };
  const full = await pcm(master, join(dir, "master.pcm"));
  const part = await pcm(range, join(dir, "range.pcm"));
  const offset = 48000 * 2 * 2;
  assert.equal(part.equals(full.subarray(offset, offset + part.length)), true, "o PCM do trecho diverge do PCM do master");
});

test("trechos preservam contexto de fades e ducking em FPS fracionário e silêncio", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-range-context-");
  const tone = join(dir, "tone.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=5", "-y", tone]);
  const start = 37 * 1001 / 30000, end = 91 * 1001 / 30000;
  for (const silent of [false, true]) {
    const clips = [clip({ clipId: "music", file: tone, duration: 5, role: "music", volume: silent ? 0 : 0.4, fadeIn: 2, fadeOut: 1 }), clip({ clipId: "voice", file: tone, start: 1, duration: 3, role: "voice", volume: silent ? 0 : 0.7, fadeIn: 0.3 })];
    const master = join(dir, `master-${silent}.wav`), part = join(dir, `part-${silent}.wav`);
    await mixAudio({ ffmpeg, clips, totalSeconds: 5, outPath: master, format: "wav" });
    await mixAudio({ ffmpeg, clips, totalSeconds: end - start, startSeconds: start, fullSeconds: 5, outPath: part, format: "wav" });
    const decode = async (file: string, out: string) => { await run(ffmpeg, ["-v", "error", "-i", file, "-f", "s16le", "-y", out]); return readFile(out); };
    const full = await decode(master, join(dir, `full-${silent}.pcm`)), sliced = await decode(part, join(dir, `slice-${silent}.pcm`));
    const first = Math.round(start * 48000), last = Math.round(end * 48000);
    assert.equal(sliced.length, (last - first) * 4);
    assert.ok(sliced.equals(full.subarray(first * 4, last * 4)));
  }
});

test("trecho AAC mantém nível próximo ao master codificado", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-range-aac-");
  const tone = join(dir, "tone.wav"), master = join(dir, "master.m4a"), part = join(dir, "part.m4a");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=5", "-y", tone]);
  const clips = [clip({ clipId: "tone", file: tone, duration: 5, fadeIn: 2 })];
  await mixAudio({ ffmpeg, clips, totalSeconds: 5, outPath: master, format: "aac" });
  await mixAudio({ ffmpeg, clips, totalSeconds: 2, startSeconds: 1, fullSeconds: 5, outPath: part, format: "aac" });
  const decode = async (file: string, out: string) => { await run(ffmpeg, ["-v", "error", "-i", file, "-f", "s16le", "-y", out]); return readFile(out); };
  const full = await decode(master, join(dir, "full.pcm")), sliced = await decode(part, join(dir, "part.pcm"));
  let error = 0, signal = 0;
  for (let i = 4096; i < Math.min(sliced.length, 2 * 48000 * 4) - 4096; i += 2) { const a = full.readInt16LE(48000 * 4 + i), b = sliced.readInt16LE(i); error += (a - b) ** 2; signal += a ** 2; }
  assert.ok(error / signal < 0.02, `erro relativo AAC: ${error / signal}`);
  const peak = await measureLoudness(ffmpeg, part);
  assert.ok(peak && Number(peak.tp) <= -1);
});

test("trecho AAC preserva o início audível e a duração em FPS fracionário", {timeout:120_000}, async t => {
  const {ffmpeg,ffprobe}=await resolveFfmpeg();const dir=await tempDir(t,"ff-range-aac-onset-");
  const tone=join(dir,"tone.wav"),master=join(dir,"master.m4a"),part=join(dir,"part.m4a");
  await run(ffmpeg,["-v","error","-f","lavfi","-i","anoisesrc=color=pink:seed=42:amplitude=0.8:sample_rate=48000:duration=3","-y",tone]);
  const clips=[clip({clipId:"tone",file:tone,duration:3})];const duration=8*1001/30000;
  for(const rate of [44100,48000]) {
    await mixAudio({ffmpeg,clips,totalSeconds:3,outPath:master,format:"aac",loudness:false,sampleRate:rate});
    const decode=async(file:string)=>Buffer.from((await run(ffmpeg,["-v","error","-i",file,"-ac","1","-ar",String(rate),"-f","s16le","pipe:1"],{encoding:"buffer",maxBuffer:2_000_000})).stdout);
    const full=await decode(master);
    for(const start of [0,1001/30000,3*1001/30000,18*1001/30000,2.7]) {
    await mixAudio({ffmpeg,clips,totalSeconds:duration,startSeconds:start,fullSeconds:3,outPath:part,format:"aac",loudness:false,sampleRate:rate});
    const slice=await decode(part),offset=Math.round(start*rate)*2;let diff=0,signal=0;
    for(let i=0;i<512;i++){const a=full.readInt16LE(offset+i*2),b=slice.readInt16LE(i*2);diff+=Math.abs(a-b);signal+=Math.abs(a);}
    assert.ok(signal>0 && diff/signal<.1,`início AAC em ${start}s, ${rate}Hz divergiu: ${diff/signal}`);
    const info=JSON.parse((await run(ffprobe,["-v","error","-select_streams","a:0","-show_entries","stream=duration","-of","json",part])).stdout);
    const expected=(Math.round((start+duration)*rate)-Math.round(start*rate))/rate;
    assert.ok(Math.abs(Number(info.streams[0].duration)-expected)<1/rate,JSON.stringify({start,rate,info,expected}));
    }
  }
});

test("correção de true peak em trecho AAC conserva contexto inicial", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg();const dir=await tempDir(t,"ff-range-aac-peak-");
  const tone=join(dir,"tone.wav"),master=join(dir,"master.m4a"),part=join(dir,"part.m4a");
  await run(ffmpeg,["-v","error","-f","lavfi","-i","anoisesrc=color=pink:seed=42:amplitude=0.8:sample_rate=48000:duration=3","-y",tone]);
  const clips=[clip({clipId:"tone",file:tone,duration:3})],start=18*1001/30000,duration=8*1001/30000;
  await mixAudio({ffmpeg,clips,totalSeconds:3,outPath:master,format:"aac",measureEncoded:async()=>measurement("-2")});
  let calls=0;const result=await mixAudio({ffmpeg,clips,totalSeconds:duration,startSeconds:start,fullSeconds:3,outPath:part,format:"aac",measureEncoded:async()=>measurement(++calls===2?"-0.4":"-2")});
  assert.equal(calls,3);assert.ok(result.warnings.some(w=>w.includes("true peak")));
  const decode=async(file:string)=>Buffer.from((await run(ffmpeg,["-v","error","-i",file,"-ac","1","-ar","48000","-f","s16le","pipe:1"],{encoding:"buffer",maxBuffer:2_000_000})).stdout);
  const full=await decode(master),slice=await decode(part),offset=Math.round(start*48000)*2,gain=10**(-.8/20);let diff=0,signal=0;
  for(let i=0;i<512;i++){const a=full.readInt16LE(offset+i*2)*gain,b=slice.readInt16LE(i*2);diff+=Math.abs(a-b);signal+=Math.abs(a);}
  assert.ok(signal>0 && diff/signal<.15,`início AAC após correção de pico divergiu: ${diff/signal}`);
});

test("duas faixas: uma cadeia por clip e amix sem normalização", () => {
  const clips = [
    clip({
      clipId: "a",
      file: "/media/a.mp3",
      start: 1,
      duration: 2,
      offset: 1.5,
      volume: 0.8,
      fadeIn: 0.5,
      fadeOut: 0.25,
    }),
    clip({ clipId: "b", file: "/media/b.wav", start: 2.5, duration: 3, playbackRate: 1.5 }),
  ];

  const graph = buildAudioGraph(clips, 5);
  const lines = graph.filter.split(";");

  assert.equal(lines.length, 3);
  assert.equal(
    lines[0],
    "[0:a]atrim=start=1.5:duration=2,asetpts=PTS-STARTPTS,aresample=48000:async=1:min_hard_comp=0.001,volume=0.8,afade=t=in:st=0:d=0.5,afade=t=out:st=1.75:d=0.25,aresample=48000,atrim=start=0:duration=2,asetpts=PTS-STARTPTS,adelay=48000S:all=1,asetpts=N/SR/TB,apad[a0]",
  );
  assert.equal(
    lines[1],
    "[1:a]atrim=start=0:duration=4.5,asetpts=PTS-STARTPTS,aresample=48000:async=1:min_hard_comp=0.001,atempo=1.5,volume=1,aresample=48000,atrim=start=0:duration=3,asetpts=PTS-STARTPTS,adelay=120000S:all=1,asetpts=N/SR/TB,apad[a1]",
  );
  assert.equal(
    lines[2],
    "[a0][a1]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,volume=1,atrim=start=0:duration=5,asetpts=PTS-STARTPTS[out]",
  );
  assert.deepEqual(graph.inputs, ["/media/a.mp3", "/media/b.wav"]);
  assert.deepEqual(graph.warnings, []);
});

test("fadeOut maior que a duração clampa st em 0 e avisa", () => {
  const graph = buildAudioGraph(
    [clip({ clipId: "curto", file: "/media/curto.wav", duration: 1, fadeOut: 5 })],
    1,
  );

  assert.match(graph.filter, /afade=t=out:st=0:d=5/);
  assert.doesNotMatch(graph.filter, /st=-/);
  assert.equal(graph.warnings.length, 1);
  assert.match(graph.warnings[0] ?? "", /fadeOut.*maior que a duração.*st ajustado para 0/);
});

test("janelas consecutivas e contínuas da mesma fonte compartilham o reamostrador", () => {
  const first = clip({ clipId: "a", file: "/media/voz.m4a", start: 0.15, offset: 5, duration: 0.5 });
  const second = clip({ clipId: "b", file: first.file, start: 0.65, offset: 5.5, duration: 0.5 });
  const whole = buildAudioGraph([{ ...first, duration: 1 }], 2);
  assert.deepEqual(buildAudioGraph([first, second], 2), whole);
  for (const modified of [
    { ...second, offset: 5.50001 },
    { ...second, start: 0.66 },
    { ...second, volume: 0.9 },
    { ...second, role: "voice" as const },
    { ...second, fadeIn: 0.1 },
  ]) assert.equal(buildAudioGraph([first, modified], 2).inputs.length, 2);
  assert.equal(first.duration, 0.5);
});

test("metades com automação contínua mantêm uma única janela de áudio", () => {
  const cut=1.034366666667, points=[{time:0,volume:0.5},{time:2,volume:0.9}];
  const first=clip({clipId:"a",file:"/media/voz.m4a",offset:0.4,duration:cut,keyframes:points,volumeWindowStart:0,volumeWindowDuration:2});
  const second=clip({...first,clipId:"b",start:cut,offset:0.4+cut,duration:2-cut,volumeElapsed:cut});
  const whole=buildAudioGraph([{...first,duration:2}],3);
  assert.deepEqual(buildAudioGraph([first,second],3),whole);
  for(const changed of [
    {...second,keyframes:[{time:0,volume:0.4},{time:2,volume:0.9}]},
    {...second,volumeElapsed:cut+0.01}, {...second,volumeWindowDuration:3},
    {...second,volumeWindowStart:0.1}, {...second,volumeExtensionKeyframes:[{time:2.5,volume:1}]},
    {...second,offset:second.offset+0.01}, {...second,role:"voice" as const},
  ]) assert.equal(buildAudioGraph([first,changed],3).inputs.length,2);
});

test("playbackRate fora da faixa do contrato é clampado e avisa", () => {
  const graph = buildAudioGraph([clip({ clipId: "rapido", file: "/media/r.wav", playbackRate: 20 })], 1);

  assert.match(graph.filter, /atempo=2,atempo=2,atempo=2,atempo=1\.25/);
  assert.equal(graph.warnings.length, 1);
  assert.match(graph.warnings[0] ?? "", /playbackRate 20 fora de 0\.1–10/);
});

test("integração: duas senoides mixadas geram AAC estéreo de 2s", { timeout: 120_000 }, async (t) => {
  if (!(await binaryAvailable(FFMPEG))) return t.skip("ffmpeg não encontrado");
  if (!(await binaryAvailable(FFPROBE))) return t.skip("ffprobe não encontrado");

  const workspace = await tempDir(t, "ff-audio-test-");
  const first = join(workspace, "440.wav");
  const second = join(workspace, "880.wav");
  const outPath = join(workspace, "mix.m4a");

  for (const [file, frequency] of [
    [first, 440],
    [second, 880],
  ] as const) {
    await run(FFMPEG, [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=1`,
      "-ac", "2", "-ar", "48000", "-y", file,
    ]);
  }

  const result = await mixAudio({
    ffmpeg: FFMPEG,
    clips: [
      clip({ clipId: "grave", file: first, start: 0, duration: 1, volume: 0.6 }),
      clip({ clipId: "agudo", file: second, start: 0.5, duration: 1, volume: 0.6 }),
    ],
    totalSeconds: 2,
    outPath,
  });

  assert.equal(result.outPath, outPath);
  assert.deepEqual(result.warnings, []);

  const { stdout } = await run(FFPROBE, [
    "-v", "error",
    "-select_streams", "a:0",
    "-show_entries", "stream=channels,sample_rate:format=duration",
    "-of", "json", outPath,
  ]);
  const probe = JSON.parse(stdout) as {
    streams: Array<{ channels: number; sample_rate: string }>;
    format: { duration: string };
  };
  const stream = probe.streams[0];
  assert.ok(stream);
  assert.equal(stream.channels, 2);
  assert.equal(Number(stream.sample_rate), 48_000);

  const duration = Number(probe.format.duration);
  assert.ok(duration >= 1.95 && duration <= 2.05, `duração fora da faixa: ${duration}`);
});

test("atrim escala a taxa e atempo cobre 3x", async () => {
  const { buildAudioGraph } = await import("../src/audio.ts");
  const graph = buildAudioGraph(
    [{ clipId: "v", file: "v.mp4", start: 0, duration: 2, offset: 1, playbackRate: 3, volume: 1 }],
    5,
  );
  const chain = graph.filter;
  assert.match(chain, /atrim=start=1:duration=6/, "consumir 6s da fonte para entregar 2s a 3x");
  assert.match(chain, /atempo=2/);
  assert.match(chain, /atempo=1\.5/);
});

test("ducking: expressão abaixa a música na janela de voz", async () => {
  const { duckExpression, DEFAULT_DUCK } = await import("../src/audio.ts");
  const applied = duckExpression([[1, 2]], 0.5, 3, DEFAULT_DUCK);
  assert.ok(applied.expression, "deveria gerar expressão");
  assert.equal(applied.windows, 1);
  assert.match(applied.expression!, /volume='/);
  assert.match(applied.expression!, /0\.354813/, "-9 dB = ganho linear 0,3548");

  const none = duckExpression([[10, 11]], 0, 2, DEFAULT_DUCK);
  assert.equal(none.expression, null, "sem sobreposição não há ducking");
});

async function meanVolume(file: string, start: number, duration: number): Promise<number> {
  const result = await run(FFMPEG, [
    "-hide_banner", "-ss", String(start), "-t", String(duration), "-i", file,
    "-af", "volumedetect", "-f", "null", "-",
  ], { encoding: "utf8" }).catch((error: { stderr?: string }) => ({ stderr: error.stderr ?? "" }));
  const match = /mean_volume: (-?[\d.]+) dB/.exec((result as { stderr: string }).stderr);
  if (!match) throw new Error("volumedetect não devolveu mean_volume");
  return Number(match[1]);
}

test("integração: música abaixa ~9 dB sob a voz, medido no arquivo", { timeout: 300_000 }, async (t) => {
  if (!(await binaryAvailable(FFMPEG))) return t.skip("ffmpeg não encontrado");
  const { mixAudio } = await import("../src/audio.ts");

  const workspace = await tempDir(t, "ff-duck-");
  const music = join(workspace, "music.wav");
  const voice = join(workspace, "voice.wav");
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-ac", "2", "-y", music]);
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "1", "-y", voice]);

  const out = join(workspace, "mix.m4a");
  await mixAudio({
    ffmpeg: FFMPEG,
    totalSeconds: 2,
    outPath: out,
    loudness: false,
    clips: [
      { clipId: "music", file: music, start: 0, duration: 2, offset: 0, playbackRate: 1, volume: 1, role: "music" },
      { clipId: "voice", file: voice, start: 0.5, duration: 1, offset: 0, playbackRate: 1, volume: 1, role: "voice" },
    ],
  });

  const before = await meanVolume(out, 0.05, 0.3);
  const during = await meanVolume(out, 0.8, 0.3);
  assert.ok(before - during > 6, `esperado ao menos 6 dB de queda, obtido ${(before - during).toFixed(1)} dB`);
  const muted = join(workspace, "muted.wav");
  await mixAudio({ ffmpeg: FFMPEG, totalSeconds: 2, outPath: muted, format: "wav", loudness: false, clips: [
    { clipId: "music", file: music, start: 0, duration: 2, offset: 0, playbackRate: 1, volume: 1, role: "music" },
    { clipId: "voice", file: voice, start: 0.5, duration: 1, offset: 0, playbackRate: 1, volume: 0, role: "voice" },
  ] });
  const mutedBefore = await meanVolume(muted, 0.05, 0.3);
  const mutedDuring = await meanVolume(muted, 0.8, 0.3);
  assert.ok(Math.abs(mutedBefore - mutedDuring) < 1, `voz silenciada não deve abaixar música: ${mutedBefore}, ${mutedDuring}`);

});

test("integração: entrega normalizada em -14 LUFS", { timeout: 300_000 }, async (t) => {
  if (!(await binaryAvailable(FFMPEG))) return t.skip("ffmpeg não encontrado");
  const { mixAudio } = await import("../src/audio.ts");

  const workspace = await tempDir(t, "ff-lufs-");
  const voice = join(workspace, "voice.wav");
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=2", "-ac", "2", "-y", voice]);

  const out = join(workspace, "mix.m4a");
  await mixAudio({
    ffmpeg: FFMPEG,
    totalSeconds: 2,
    outPath: out,
    clips: [{ clipId: "v", file: voice, start: 0, duration: 2, offset: 0, playbackRate: 1, volume: 1, role: "voice" }],
  });

  const measured = await run(FFMPEG, ["-hide_banner", "-nostats", "-i", out, "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" })
    .catch((error: { stderr?: string }) => ({ stderr: error.stderr ?? "" }));
  // O integrado começa em silêncio e sobe: vale a última leitura (resumo).
  const readings = [...(measured as { stderr: string }).stderr.matchAll(/I:\s*(-?[\d.]+) LUFS/g)];
  if (readings.length === 0) throw new Error("ebur128 não devolveu integrado");
  const integrated = Number(readings.at(-1)![1]);
  assert.ok(Math.abs(integrated + 14) <= 1, `esperado -14 LUFS ±1, obtido ${integrated}`);
});

test("keyframes: interpolação e teto de 32 segmentos", async () => {
  const { keyframeExpression, MAX_VOLUME_SEGMENTS } = await import("../src/audio.ts");
  const applied = keyframeExpression([{ time: 0, volume: 1 }, { time: 1, volume: 0.2 }, { time: 2, volume: 1 }], 2);
  assert.equal(applied.segments, 2);
  assert.equal(applied.dropped, 0);
  assert.match(applied.expression!, /0\.2/);
  assert.deepEqual(keyframeExpression([], 2), { expression: null, segments: 0, dropped: 0 });

  const many = Array.from({ length: 80 }, (_, index) => ({ time: index * 0.1, volume: 0.4 + (index % 5) * 0.1 }));
  const capped = keyframeExpression(many, 7.9);
  assert.ok(capped.dropped > 0, "acima do teto precisa descartar pontos");
  assert.ok(capped.segments <= MAX_VOLUME_SEGMENTS, `segmentos: ${capped.segments}`);
});

test("PCM: automação interpola pontos externos e mantém trechos internos", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-volume-boundaries-");
  const source = join(dir, "constant.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=2", "-y", source]);
  const cases = [
    { points: [[-1, 0], [2, 0.9]], expected: [0.33, 0.45, 0.57] },
    { points: [[-1, 0], [0.5, 0.9], [2, 0]], expected: [0.66, 0.9, 0.66] },
    { points: [[-2, 0.1], [-1, 0.4]], expected: [0.4, 0.4, 0.4] },
    { points: [[2, 0.7], [3, 0.9]], expected: [0.7, 0.7, 0.7] },
    { points: [[0.2, 0.3], [0.8, 0.9]], expected: [0.3, 0.6, 0.9] },
  ];
  for (const [i, item] of cases.entries()) {
    const outPath = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    const keyframes = item.points.map(([time, volume]) => ({ time: time!, volume: volume! }));
    await mixAudio({ ffmpeg, clips: [clip({ clipId: "a", file: source, keyframes })], totalSeconds: 1, outPath, format: "wav", loudness: false });
    await run(ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-y", raw]);
    const pcm = await readFile(raw);
    for (const [j, time] of [0.1, 0.5, 0.9].entries()) {
      const gain = pcm.readInt16LE(Math.floor(time * 48000) * 2) / 16384;
      // volume eval=frame usa o instante do início do bloco (até 4096 amostras aqui).
      assert.ok(Math.abs(gain - item.expected[j]!) < 0.09, `caso ${i}, t=${time}: ${gain} != ${item.expected[j]}`);
    }
  }
});

test("PCM: relógio de volume preserva a curva após aparos sucessivos", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-volume-elapsed-");
  const source = join(dir, "constant.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=3", "-y", source]);
  const points = [{ time: 0, volume: 0 }, { time: 1, volume: 1 }, { time: 2, volume: 0 }];
  for (const [elapsed, expected] of [[0.5, [0.6, 1, 0.6]], [1, [0.9, 0.5, 0.1]], [2, [0, 0, 0]]] as const) {
    const out = join(dir, `${elapsed}.wav`), raw = join(dir, `${elapsed}.pcm`);
    await mixAudio({ ffmpeg, clips: [clip({ clipId: "a", file: source, keyframes: points, volumeElapsed: elapsed })], totalSeconds: 1, outPath: out, format: "wav", loudness: false });
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    const pcm = await readFile(raw);
    for (const [i, time] of [0.1, 0.5, 0.9].entries()) {
      const gain = pcm.readInt16LE(Math.floor(time * 48000) * 2) / 16384;
      assert.ok(Math.abs(gain - expected[i]!) < 0.09, `elapsed=${elapsed}, t=${time}: ${gain}`);
    }
  }
});

test("PCM do mesmo trecho após aparos reais e extensão", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-trim-pcm-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=4", "-y", file]);
  const original = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="4" src="a.wav" data-keyframes='[{"time":0,"volume":0},{"time":3,"volume":1}]'></audio></main>`;
  const first = trimClipStart(original, {clipId:"a", start:0.5});
  const second = trimClipStart(first, {clipId:"a", start:1});
  const extended = trimClipStart(second, {clipId:"a", start:0.25});
  const samples: number[] = [];
  for (const [i, html] of [original, first, second, extended].entries()) {
    const c = loadComposition(html).clips[0]!;
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips:[clip({clipId:"a", file, start:0, duration:c.end! - c.start!, offset:c.offset, keyframes:c.keyframes, volumeElapsed:c.volumeElapsed})], totalSeconds:c.end! - c.start!, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    const pcm = await readFile(raw);
    samples.push(pcm.readInt16LE(Math.floor((1.5 - c.start!) * 48000) * 2));
  }
  for (const sample of samples) assert.ok(Math.abs(sample - samples[0]!) < 700, `${samples}`);
});

test("PCM: divisão densa mantém o trecho reamostrado", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-dense-window-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=4", "-y", file]);
  const points = Array.from({length: 40}, (_, i) => ({time: i / 10, volume: 0.5 + 0.3 * Math.sin(i / 5)}));
  const html = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="4" src="a.wav" data-volume-keyframes='${JSON.stringify(points)}'></audio></main>`;
  const split = splitClip(html, {clipId:"a", at:2, newId:"b"});
  const buffers: Buffer[] = [];
  for (const [i, text] of [html, split].entries()) {
    const c = loadComposition(text).clips.find(c => c.id === (i ? "b" : "a"))!;
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips:[clip({clipId:c.id, file, start:0, duration:c.end! - c.start!, offset:c.offset, keyframes:c.keyframes, volumeElapsed:c.volumeElapsed, volumeWindowStart:c.volumeWindowStart, volumeWindowDuration:c.volumeWindowDuration})], totalSeconds:c.end! - c.start!, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  for (let i = 1; i < 40; i++) {
    const t = i * 0.05;
    const a = buffers[0]!.readInt16LE(Math.floor((t + 2) * 48000) * 2);
    const b = buffers[1]!.readInt16LE(Math.floor(t * 48000) * 2);
    assert.ok(Math.abs(a - b) < 500, `t=${t}: ${a} / ${b}`);
  }
});

test("integração: automação de volume aplicada, medida no arquivo", { timeout: 300_000 }, async (t) => {
  if (!(await binaryAvailable(FFMPEG))) return t.skip("ffmpeg não encontrado");
  const { mixAudio } = await import("../src/audio.ts");

  const workspace = await tempDir(t, "ff-kf-");
  const tone = join(workspace, "tone.wav");
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-ac", "2", "-y", tone]);

  const out = join(workspace, "mix.m4a");
  await mixAudio({
    ffmpeg: FFMPEG,
    totalSeconds: 2,
    outPath: out,
    loudness: false,
    clips: [{
      clipId: "voz",
      file: tone,
      start: 0,
      duration: 2,
      offset: 0,
      playbackRate: 1,
      volume: 1,
      keyframes: [{ time: 0, volume: 1 }, { time: 1, volume: 0.2 }, { time: 2, volume: 1 }],
    }],
  });

  const loud = await meanVolume(out, 0.05, 0.3);
  const quiet = await meanVolume(out, 0.9, 0.2);
  assert.ok(loud - quiet > 8, `esperado ao menos 8 dB entre topo e vale, obtido ${(loud - quiet).toFixed(1)} dB`);
});

test("silêncio digital: medida -inf não é normalizável", () => {
  const measured = { i: "-inf", tp: "-inf", lra: "0.00", thresh: "-70.00", offset: "inf" };
  assert.equal(isSilentMeasurement(measured), true);
  assert.equal(isSilentMeasurement({ ...measured, i: "-INF" }), true);
  assert.equal(isSilentMeasurement({ ...measured, i: "-14.31", tp: "-1.00", offset: "-0.05" }), false);
  // Medida ilegível não é silêncio: segue o caminho de falha de sempre.
  assert.equal(isSilentMeasurement({ ...measured, i: "" }), false);
  assert.equal(isSilentMeasurement({ ...measured, i: "lixo" }), false);
});

for (const [format, extension] of [["aac", "m4a"], ["wav", "wav"]] as const) {
  test(`integração: faixa em silêncio digital sai sem loudnorm e avisa (${format})`, { timeout: 120_000 }, async (t) => {
    if (!(await binaryAvailable(FFMPEG))) return t.skip("ffmpeg não encontrado");
    if (!(await binaryAvailable(FFPROBE))) return t.skip("ffprobe não encontrado");

    const workspace = await tempDir(t, "ff-silence-");
    const silent = join(workspace, "silencio.wav");
    const outPath = join(workspace, `mix.${extension}`);
    await run(FFMPEG, [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "2", "-y", silent,
    ]);

    const result = await mixAudio({
      ffmpeg: FFMPEG,
      clips: [clip({ clipId: "mudo", file: silent, start: 0, duration: 2 })],
      totalSeconds: 2,
      outPath,
      format,
    });

    assert.ok(result.warnings.some((warning) => /áudio silencioso: loudnorm não aplicado/.test(warning)), JSON.stringify(result.warnings));
    const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "json", outPath]);
    const duration = Number((JSON.parse(stdout) as { format: { duration: string } }).format.duration);
    assert.ok(duration >= 1.95 && duration <= 2.1, `duração fora da faixa: ${duration}`);
  });
}

test("integração: silêncio misturado a um tom continua normalizado em -14 LUFS", { timeout: 120_000 }, async (t) => {
  if (!(await binaryAvailable(FFMPEG))) return t.skip("ffmpeg não encontrado");
  const workspace = await tempDir(t, "ff-silence-mix-");
  const silent = join(workspace, "silencio.wav");
  const tone = join(workspace, "tom.wav");
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "2", "-y", silent]);
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=2", "-ac", "2", "-y", tone]);

  const result = await mixAudio({
    ffmpeg: FFMPEG,
    clips: [clip({ clipId: "mudo", file: silent, duration: 2 }), clip({ clipId: "tom", file: tone, duration: 2 })],
    totalSeconds: 2,
    outPath: join(workspace, "mix.m4a"),
  });
  assert.ok(!result.warnings.some((warning) => /silencioso/.test(warning)), "com tom no mix, a normalização segue ligada");
});

/** Roda `fn` capturando o que ela escreve no stderr (o aviso de limpeza vai para lá quando não há `warnings`). */
async function captureStderr<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: unknown; stderr: string }> {
  const original = process.stderr.write;
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { value: await fn(), stderr };
  } catch (error) {
    return { error, stderr };
  } finally {
    process.stderr.write = original;
  }
}

test("falha de remoção do workspace aparece nos warnings de mixAudio (EDT-83)", { timeout: 120_000 }, async (t) => {
  if (!(await binaryAvailable(FFMPEG))) return t.skip("ffmpeg não encontrado");

  const dir = await tempDir(t, "ff-audio-test-");
  const tone = join(dir, "tom.wav");
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ac", "2", "-ar", "48000", "-y", tone]);

  // A remoção simulada falha de propósito; o workspace real fica e o teste o apaga (sem force) ao fim.
  let workspace: string | undefined;
  t.after(async () => {
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: false });
  });

  const result = await mixAudio({
    ffmpeg: FFMPEG,
    clips: [clip({ clipId: "tom", file: tone })],
    totalSeconds: 1,
    outPath: join(dir, "mix.m4a"),
    loudness: false,
    removeWorkspace: async (path) => {
      workspace = path;
      throw new Error("EBUSY simulado");
    },
  });

  assert.ok(workspace !== undefined, "a remoção injetada foi chamada");
  const aviso = result.warnings.find((warning) => warning.startsWith("não consegui remover"));
  assert.ok(aviso !== undefined, `warnings sem o aviso de limpeza: ${JSON.stringify(result.warnings)}`);
  assert.ok(aviso.includes(workspace), "o aviso traz o caminho do workspace");
  assert.ok(aviso.includes("EBUSY simulado"), "o aviso traz o motivo");
  assert.match(workspace, /ff-audio-/);
});

test("mix que falha mantém o erro original quando a remoção do workspace também falha (EDT-83)", async (t) => {
  let workspace: string | undefined;
  t.after(async () => {
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: false });
  });

  // FFmpeg inexistente: o mix falha (ENOENT do spawn) antes de produzir qualquer saída.
  const missing = join(tmpdir(), "ff-nao-existe", "ffmpeg");
  const outcome = await captureStderr(() =>
    mixAudio({
      ffmpeg: missing,
      clips: [clip({ clipId: "x", file: join(tmpdir(), "ff-nao-existe", "x.wav") })],
      totalSeconds: 1,
      outPath: join(tmpdir(), "ff-nao-existe", "mix.m4a"),
      loudness: false,
      removeWorkspace: async (path) => {
        workspace = path;
        throw new Error("EBUSY simulado");
      },
    }),
  );

  assert.ok(outcome.error instanceof Error, "o mix tinha de falhar");
  assert.doesNotMatch(outcome.error.message, /EBUSY simulado/, "o erro da remoção não pode trocar o original");
  assert.match(outcome.error.message, /ENOENT|ff-nao-existe/, "o erro original (FFmpeg não executou) sobe intacto");
  assert.ok(workspace !== undefined, "a remoção injetada foi chamada");
  assert.ok(outcome.stderr.includes(`[frankframes] não consegui remover ${workspace}: EBUSY simulado`), `stderr sem o aviso: ${JSON.stringify(outcome.stderr)}`);
});

// ---- EDT-90: true peak do arquivo codificado ----

const measurement = (tp: string, i = "-14.00"): MeasuredLoudness => ({ i, tp, lra: "1.00", thresh: "-24.00", offset: "0.00" });

/** Medidor injetado: devolve as medidas em ordem e conta as chamadas. */
function scriptedMeter(...values: Array<MeasuredLoudness | null>): { measure: () => Promise<MeasuredLoudness | null>; calls: () => number } {
  let calls = 0;
  return {
    measure: async () => {
      const value = values[calls];
      calls += 1;
      if (value === undefined) throw new Error(`medição inesperada nº ${calls}`);
      return value;
    },
    calls: () => calls,
  };
}

test("truePeakCorrectionDb: ganho = limite − medido − margem fixa de 0,2 dB", () => {
  assert.equal(TRUE_PEAK_MARGIN_DB, 0.2);
  assert.ok(Math.abs(truePeakCorrectionDb(-0.77, -1) - -0.43) < 1e-9, "−0,77 dBTP pede −0,43 dB");
  assert.ok(Math.abs(truePeakCorrectionDb(0.6, -1) - -1.8) < 1e-9, "+0,6 dBTP pede −1,8 dB");
  assert.ok(truePeakCorrectionDb(-0.95, -1) < 0, "pico logo acima do limite sempre pede corte");
});

test("enforceTruePeak: dentro do limite não recodifica nem avisa", async () => {
  const meter = scriptedMeter(measurement("-1.00"));
  let reencoded = 0;
  const outcome = await enforceTruePeak({ limitDbtp: -1, measure: meter.measure, reencode: async () => void (reencoded += 1) });
  assert.deepEqual(outcome, { warnings: [], gainDb: null });
  assert.equal(reencoded, 0);
  assert.equal(meter.calls(), 1);
});

test("enforceTruePeak: acima do limite recodifica UMA vez com o ganho da medida e avisa os dB aplicados", async () => {
  const meter = scriptedMeter(measurement("-0.77"), measurement("-1.12", "-14.40"));
  const gains: number[] = [];
  const outcome = await enforceTruePeak({ limitDbtp: -1, measure: meter.measure, reencode: async (gain) => void gains.push(gain) });

  assert.equal(gains.length, 1, "uma única recodificação");
  assert.ok(Math.abs(gains[0]! - -0.43) < 1e-9, `ganho ${gains[0]}`);
  assert.equal(meter.calls(), 2, "mede antes e depois, nada além");
  assert.equal(outcome.gainDb, gains[0]);
  assert.equal(outcome.warnings.length, 1);
  assert.match(outcome.warnings[0]!, /-0\.77 dBTP acima do limite -1 dBTP; ganho de -0\.43 dB aplicado/);
  assert.match(outcome.warnings[0]!, /agora -1\.12 dBTP, -14\.4 LUFS/);
});

test("enforceTruePeak: ainda acima depois da correção falha alto com E_AUDIO_TRUE_PEAK, sem segunda correção", async () => {
  const meter = scriptedMeter(measurement("-0.50"), measurement("-0.90"));
  let reencoded = 0;
  await assert.rejects(
    enforceTruePeak({ limitDbtp: -1, measure: meter.measure, reencode: async () => void (reencoded += 1) }),
    (error: unknown) => {
      assert.ok(error instanceof AudioTruePeakError);
      assert.equal(error.code, "E_AUDIO_TRUE_PEAK");
      assert.equal(error.measuredDbtp, -0.9);
      assert.equal(error.limitDbtp, -1);
      assert.match(error.message, /-0\.50 dBTP.*-0\.90 dBTP/s, "a mensagem traz as duas medidas");
      assert.ok(error.hint.length > 10, "hint acionável");
      return true;
    },
  );
  assert.equal(reencoded, 1, "nunca mais de uma recodificação");
  assert.equal(meter.calls(), 2);
});

test("enforceTruePeak: medição ausente ou ilegível falha alto, antes e depois da correção", async () => {
  const unmeasured = scriptedMeter(null);
  await assert.rejects(
    enforceTruePeak({ limitDbtp: -1, measure: unmeasured.measure, reencode: async () => assert.fail("não recodifica sem medida") }),
    (error: unknown) => error instanceof AudioTruePeakError && error.measuredDbtp === null && /não consegui medir/.test(error.message),
  );
  const garbage = scriptedMeter(measurement("lixo"));
  await assert.rejects(
    enforceTruePeak({ limitDbtp: -1, measure: garbage.measure, reencode: async () => assert.fail("não recodifica sem medida") }),
    (error: unknown) => error instanceof AudioTruePeakError && /ilegível/.test(error.message),
  );
  const lostAfter = scriptedMeter(measurement("-0.50"), null);
  await assert.rejects(
    enforceTruePeak({ limitDbtp: -1, measure: lostAfter.measure, reencode: async () => undefined }),
    (error: unknown) => error instanceof AudioTruePeakError && /depois da correção/.test(error.message),
  );
});

test("enforceTruePeak: pico -inf (sem sinal) passa sem recodificar", async () => {
  const meter = scriptedMeter(measurement("-inf"));
  const outcome = await enforceTruePeak({ limitDbtp: -1, measure: meter.measure, reencode: async () => assert.fail("nada a corrigir") });
  assert.deepEqual(outcome, { warnings: [], gainDb: null });
});

test("buildAudioGraph: postGainDb entra DEPOIS do loudnorm e só com loudnorm", () => {
  const clips = [clip({ clipId: "a", file: "/media/a.wav" })];
  const withGain = buildAudioGraph(clips, 1, 1, { loudness: DELIVERY_LOUDNESS, postGainDb: -0.43 });
  assert.match(withGain.filter, /loudnorm=I=-14:TP=-1:LRA=11,volume=-0\.43dB\[out\]$/);
  assert.doesNotMatch(buildAudioGraph(clips, 1, 1, { loudness: DELIVERY_LOUDNESS }).filter, /dB\[out\]/);
  assert.doesNotMatch(buildAudioGraph(clips, 1, 1, { postGainDb: -0.43 }).filter, /dB\[out\]/, "sem loudnorm não há correção de pico");
});

test("E_AUDIO_TRUE_PEAK está na allowlist de render e no código registrado", () => {
  for (const code of AUDIO_ERROR_CODES) assert.ok(RENDER_ERROR_CODES.includes(code), `${code} fora de RENDER_ERROR_CODES`);
});

/**
 * Cliques de 1–2 amostras sobre um tom a 440 Hz: depois do loudnorm (TP=-1) o PCM respeita o teto, mas o AAC e o
 * Opus sobem o pico entre amostras (medido: AAC −0,77 dBTP, Opus −0,85 dBTP, ambos com ~−14,1 LUFS).
 */
const CLICK_SIGNAL = "aevalsrc='0.26*sin(2*PI*440*t)+0.9*lt(mod(t,0.1),0.00003)':s=48000:d=3";
/** Medidor que sempre aprova: reproduz o comportamento anterior (ninguém mede o arquivo codificado). */
const BLIND_METER = async (): Promise<MeasuredLoudness> => measurement("-99");

async function ffmpegOrSkip(t: { skip: (reason: string) => void }): Promise<{ ffmpeg: string } | null> {
  try {
    return { ffmpeg: (await resolveFfmpeg()).ffmpeg };
  } catch (error) {
    t.skip(`FFmpeg indisponível: ${(error as Error).message}`);
    return null;
  }
}

for (const [format, extension] of [["aac", "m4a"], ["opus", "opus"]] as const) {
  test(`integração: sem a correção o ${format} estoura −1 dBTP; com ela o arquivo entregue mede ≤ −1 dBTP e avisa`, { timeout: 180_000 }, async (t) => {
    const tools = await ffmpegOrSkip(t);
    if (tools === null) return;
    const { ffmpeg } = tools;
    const dir = await tempDir(t, "ff-true-peak-");
    const source = join(dir, "cliques.wav");
    await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", CLICK_SIGNAL, "-ac", "2", "-ar", "48000", "-y", source]);
    const clips = [clip({ clipId: "cliques", file: source, duration: 3 })];

    // Premissa (comportamento antigo): medidor cego = nenhuma correção. O arquivo estoura o limite de entrega.
    const blindPath = join(dir, `cego.${extension}`);
    const blind = await mixAudio({ ffmpeg, clips, totalSeconds: 3, outPath: blindPath, format, measureEncoded: BLIND_METER });
    assert.deepEqual(blind.warnings, [], "sem correção não há aviso");
    const blindMeasure = await measureLoudness(ffmpeg, blindPath);
    assert.ok(blindMeasure !== null);
    assert.ok(Number(blindMeasure.tp) > DELIVERY_LOUDNESS.truePeakDbtp, `premissa do teste: o ${format} deveria estourar, mediu ${blindMeasure.tp} dBTP`);

    // Com a garantia (medidor real): o arquivo final passa e o aviso traz os dB aplicados.
    const outPath = join(dir, `entrega.${extension}`);
    const result = await mixAudio({ ffmpeg, clips, totalSeconds: 3, outPath, format });
    const delivered = await measureLoudness(ffmpeg, outPath);
    assert.ok(delivered !== null);
    assert.ok(Number(delivered.tp) <= DELIVERY_LOUDNESS.truePeakDbtp, `arquivo entregue mede ${delivered.tp} dBTP, limite ${DELIVERY_LOUDNESS.truePeakDbtp}`);
    assert.ok(Math.abs(Number(delivered.i) - DELIVERY_LOUDNESS.targetLufs) <= 1, `loudness integrado ${delivered.i} LUFS fora de −14 ± 1`);
    const warning = result.warnings.find((text) => /true peak do arquivo codificado/.test(text));
    assert.ok(warning !== undefined, `warnings sem o aviso de correção: ${JSON.stringify(result.warnings)}`);
    assert.match(warning, new RegExp(`${Number(blindMeasure.tp).toFixed(2)} dBTP acima do limite -1 dBTP; ganho de -\\d+\\.\\d{2} dB aplicado`));
  });
}

test("integração: mixAudio falha alto com E_AUDIO_TRUE_PEAK quando a medida do arquivo corrigido ainda passa do limite", { timeout: 120_000 }, async (t) => {
  const tools = await ffmpegOrSkip(t);
  if (tools === null) return;
  const { ffmpeg } = tools;
  const dir = await tempDir(t, "ff-true-peak-");
  const tone = join(dir, "tom.wav");
  await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=2", "-ac", "2", "-y", tone]);

  let calls = 0;
  await assert.rejects(
    mixAudio({
      ffmpeg,
      clips: [clip({ clipId: "tom", file: tone, duration: 2 })],
      totalSeconds: 2,
      outPath: join(dir, "mix.m4a"),
      measureEncoded: async () => {
        calls += 1;
        return measurement("-0.40");
      },
    }),
    (error: unknown) => error instanceof AudioTruePeakError && error.code === "E_AUDIO_TRUE_PEAK" && error.measuredDbtp === -0.4,
  );
  assert.equal(calls, 2, "mede, corrige uma vez, mede de novo e para");
});

test("integração: loudness:false, mix silencioso e WAV do preview não medem nem corrigem o arquivo codificado", { timeout: 120_000 }, async (t) => {
  const tools = await ffmpegOrSkip(t);
  if (tools === null) return;
  const { ffmpeg } = tools;
  const dir = await tempDir(t, "ff-true-peak-");
  const tone = join(dir, "tom.wav");
  const silent = join(dir, "mudo.wav");
  await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=1", "-ac", "2", "-y", tone]);
  await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "1", "-y", silent]);
  const forbidden = async (): Promise<MeasuredLoudness> => assert.fail("não deve medir o arquivo codificado");

  const raw = await mixAudio({ ffmpeg, clips: [clip({ clipId: "tom", file: tone })], totalSeconds: 1, outPath: join(dir, "cru.m4a"), loudness: false, measureEncoded: forbidden });
  assert.deepEqual(raw.warnings, []);
  const mute = await mixAudio({ ffmpeg, clips: [clip({ clipId: "mudo", file: silent })], totalSeconds: 1, outPath: join(dir, "mudo.m4a"), measureEncoded: forbidden });
  assert.ok(mute.warnings.some((warning) => /áudio silencioso/.test(warning)));
  const wav = await mixAudio({ ffmpeg, clips: [clip({ clipId: "tom", file: tone })], totalSeconds: 1, outPath: join(dir, "preview.wav"), format: "wav", measureEncoded: forbidden });
  assert.ok(!wav.warnings.some((warning) => /true peak/.test(warning)));
});

test("atraso fracionário usa amostras da taxa de saída e preserva trecho", { timeout: 120_000 }, async (t) => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-delay-samples-");
  for (const rate of [44100, 48000]) {
    const source = join(dir, `source-${rate}.wav`), master = join(dir, `master-${rate}.wav`), part = join(dir, `part-${rate}.wav`);
    await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `aevalsrc=0.5:s=44100:d=1`, "-c:a", "pcm_s16le", "-y", source]);
    const start = 1234 / rate, offset = 0.1;
    const clips = [clip({ clipId: "a", file: source, start, offset, duration: 0.2 })];
    const opts = { ffmpeg, clips, sampleRate: rate, format: "wav" as const, loudness: false as const };
    await mixAudio({ ...opts, totalSeconds: 0.4, outPath: master });
    await mixAudio({ ...opts, totalSeconds: 0.1, startSeconds: 1000 / rate, fullSeconds: 0.4, outPath: part });
    const decode = async (file: string, raw: string) => { await run(ffmpeg, ["-v", "error", "-i", file, "-f", "s16le", "-y", raw]); return readFile(raw); };
    const pcm = await decode(master, join(dir, `master-${rate}.pcm`)), slice = await decode(part, join(dir, `part-${rate}.pcm`));
    let first = 0; while (first < pcm.length / 4 && Math.abs(pcm.readInt16LE(first * 4)) < 100) first++;
    assert.equal(first, 1234);
    assert.ok(slice.equals(pcm.subarray(1000 * 4, 1000 * 4 + slice.length)));
  }
});


test("PCM: borda final preserva curva densa no trecho comum", { timeout: 120_000 }, async t => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-end-pcm-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=6", "-y", file]);
  const points = Array.from({length:40}, (_, i) => ({time:i / 10, volume:0.5 + 0.3 * Math.sin(i * 2)}));
  const original = `<main data-composition-id="c" data-duration="6"><audio data-clip-id="a" data-start="0" data-duration="4" src="a.wav" data-volume-keyframes='${JSON.stringify(points)}'></audio></main>`;
  const cut = applyStudioClipPatch(original, {clipId:"a", attributes:{"data-duration":"2"}});
  const extended = applyStudioClipPatch(cut, {clipId:"a", attributes:{"data-duration":"5"}});
  const buffers: Buffer[] = [];
  for (const [i, text] of [original, cut, extended].entries()) {
    const c = loadComposition(text).clips[0]!;
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips:[clip({clipId:c.id, file, start:0, duration:c.end! - c.start!, offset:c.offset, keyframes:c.keyframes, volumeElapsed:c.volumeElapsed, volumeWindowStart:c.volumeWindowStart, volumeWindowDuration:c.volumeWindowDuration})], totalSeconds:c.end! - c.start!, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  for (let i = 1; i < 39; i++) {
    const at = Math.floor(i * 0.05 * 48000) * 2;
    for (const buffer of buffers.slice(1)) assert.ok(Math.abs(buffers[0]!.readInt16LE(at) - buffer.readInt16LE(at)) < 500, `amostra ${i}`);
  }
});


test("extensão de volume mantém a curva original e conecta as bordas", () => {
  const base = keyframeExpression([{ time: 1, volume: 0.2 }, { time: 3, volume: 0.8 }], 4, 0, { start: 1, duration: 2 });
  const extended = keyframeExpression([{ time: 1, volume: 0.2 }, { time: 3, volume: 0.8 }], 4, 0, { start: 1, duration: 2 }, [{ time: 0, volume: 0 }, { time: 4, volume: 1 }]);
  assert.match(extended.expression!, /if\(lt\(/);
  assert.equal(extended.dropped, base.dropped);
});

test("PCM: extensão interpola ambos os lados e preserva a janela", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-extension-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=5", "-y", file]);
  const points = Array.from({length: 40}, (_, i) => ({time: 1 + 2 * (i / 39) ** 1.4, volume: 0.5 + 0.3 * Math.sin(i * 1.7)}));
  const base = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="source.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='${JSON.stringify(points)}'></audio></main>`;
  const extension = Array.from({length: 32}, (_, i) => i < 16 ? {time: i / 16, volume: 0.2 * i / 16} : {time: 3 + (i - 15) / 16, volume: 0.8 + 0.2 * (i - 15) / 16});
  let extended = base;
  for (const point of extension) extended = editKeyframes(extended, {clipId: "a", op: "add", time: point.time, prop: "volume", value: point.volume});
  const buffers: Buffer[] = [];
  for (const [i, html] of [base, extended].entries()) {
    const c = loadComposition(html).clips[0]!;
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips:[clip({clipId:c.id, file, duration:4, keyframes:c.keyframes, volumeWindowStart:c.volumeWindowStart, volumeWindowDuration:c.volumeWindowDuration, volumeExtensionKeyframes:c.volumeExtensionKeyframes})], totalSeconds:4, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  const sample = (b: Buffer, time: number) => b.readInt16LE(Math.floor(time*48000)*2);
  assert.ok(sample(buffers[1]!, 0.5) < sample(buffers[0]!, 0.5) * 0.65);
  assert.ok(sample(buffers[1]!, 3.5) > sample(buffers[0]!, 3.5) * 1.1);
  for (let time = 1.05; time < 2.95; time += 0.037) assert.ok(Math.abs(sample(buffers[1]!, time) - sample(buffers[0]!, time)) < 10, `tempo ${time}`);
});


test("inclinação infinita é recusada antes de gerar PCM", () => {
  assert.throws(() => keyframeExpression([{time:0, volume:0}, {time:1e-310, volume:1}], 1), /E_AUDIO_KEYFRAME_RANGE/);
});

test("PCM: extensão preserva janela histórica menor que meio microssegundo", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-tiny-window-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=1", "-y", file]);
  const base = clip({clipId:"a", file, duration:1, keyframes:[{time:0, volume:0.2}, {time:0.0000004, volume:0.8}], volumeWindowStart:0, volumeWindowDuration:0.0000004});
  const buffers: Buffer[] = [];
  for (const [i, item] of [base, {...base, volumeExtensionKeyframes:[{time:0.5, volume:1}]}].entries()) {
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips:[item], totalSeconds:1, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  assert.equal(buffers[0]!.readInt16LE(0), buffers[1]!.readInt16LE(0));
});


test("PCM de vídeo com áudio mantém fades após split dentro das rampas", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-video-fade-");
  const file = join(dir, "source.mp4");
  const gpu = await physicalVideoGpuPolicy("FRAMES").catch(() => undefined);
  if (gpu === undefined) return t.skip("GPU de vídeo sem rota suportada para a fixture");
  const device = gpu === "nvidia" ? ["-init_hw_device", "vulkan=ffgpu:NVIDIA", "-filter_hw_device", "ffgpu"] : [];
  const video = gpu === "nvidia" ? ["-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-bf", "0"] : ["-c:v", "mpeg4"];
  await run(ffmpeg, ["-v", "error", ...device, "-f", "lavfi", "-i", "color=size=256x256:rate=10:duration=4",
    "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=4", ...video, "-c:a", "aac", "-shortest", "-y", file]);
  const original = `<main data-composition-id="c" data-duration="4"><video data-clip-id="a" data-start="0" data-duration="4" src="source.mp4" data-fade-in="2" data-fade-out="2" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":4,"volume":0.9}]'></video></main>`;
  let split = splitClip(splitClip(original, {clipId:"a", at:1, newId:"b"}), {clipId:"b", at:3, newId:"d"});
  for (const clipId of ["a", "b", "d"]) split = applyStudioClipPatch(split, {clipId, attributes:{"data-volume":"0.5"}});
  const reference = applyStudioClipPatch(original, {clipId:"a", attributes:{"data-volume":"0.5"}});
  const buffers: Buffer[] = [];
  for (const [i, html] of [reference, split].entries()) {
    const clips = audioClipsFor({composition: loadComposition(html), entryDir: dir, seconds: 4});
    assert.equal(clips.length, i ? 3 : 1);
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips, totalSeconds:4, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  assert.equal(buffers[0]!.length, buffers[1]!.length);
  for (let i = 0; i < buffers[0]!.length; i += 2) {
    const delta = Math.abs(buffers[0]!.readInt16LE(i) - buffers[1]!.readInt16LE(i));
    assert.ok(delta <= 2, `amostra ${i/2}: diferença ${delta}`);
  }
});

test("janela de fade não recusa papel sem par de ducking", () => {
  const anchored = clip({clipId:'a', file:'a.wav', duration:1, fadeDuration:2, fadeElapsed:0, fadeIn:1});
  assert.doesNotThrow(() => buildAudioGraph([anchored, clip({clipId:'v', file:'v.wav', role:'voice'})], 4));
  assert.doesNotThrow(() => buildAudioGraph([{...anchored, role:'music'}], 4));
});

test("ducking aceita música ancorada com voz audível sobreposta", () => {
  const music = clip({clipId:'m', file:'m.wav', role:'music', duration:1, fadeDuration:2, fadeElapsed:0, fadeIn:1});
  const voice = clip({clipId:'v', file:'v.wav', role:'voice', start:0.5, duration:1});
  assert.doesNotThrow(() => buildAudioGraph([music, voice], 4));
  assert.doesNotThrow(() => buildAudioGraph([music, {...voice, start:2}], 4));
  assert.doesNotThrow(() => buildAudioGraph([music, {...voice, volume:0}], 4));
  assert.doesNotThrow(() => buildAudioGraph([music, voice], 4, 1, {duck:false}));
});


test("PCM preserva ducking e fades de música dividida sob voz", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-duck-fade-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.4|0.4:s=48000:d=4", "-y", file]);
  const original = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="4" src="source.wav" data-audio-role="music" data-fade-in="2" data-fade-out="2"></audio><audio data-clip-id="v" data-start="0.5" data-duration="3" src="source.wav" data-audio-role="voice"></audio></main>`;
  const split = splitClip(splitClip(original, {clipId:"a", at:1, newId:"b"}), {clipId:"b", at:3, newId:"c"});
  const buffers: Buffer[] = [];
  for (const [i, html] of [original, split].entries()) {
    const clips = audioClipsFor({composition: loadComposition(html), entryDir: dir, seconds: 4});
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips, totalSeconds:4, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  assert.equal(buffers[0]!.length, buffers[1]!.length);
  for (let i = 0; i < buffers[0]!.length; i += 2) {
    const delta = Math.abs(buffers[0]!.readInt16LE(i) - buffers[1]!.readInt16LE(i));
    assert.ok(delta <= 2, `amostra ${i/2}: diferença ${delta}`);
  }
});

test("PCM preserva ducking com duas vozes e música iniciada em 2s", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-duck-fade-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.4|0.4:s=48000:d=8", "-y", file]);
  const original = `<main data-composition-id="c" data-duration="8"><audio data-clip-id="a" data-start="2" data-duration="4" src="source.wav" data-audio-role="music" data-fade-in="2" data-fade-out="2"></audio><audio data-clip-id="v" data-start="2.5" data-duration="1" src="source.wav" data-audio-role="voice"></audio><audio data-clip-id="v2" data-start="4.5" data-duration="1" src="source.wav" data-audio-role="voice"></audio></main>`;
  const split = splitClip(splitClip(original, {clipId:"a", at:3, newId:"b"}), {clipId:"b", at:5, newId:"c"});
  const buffers: Buffer[] = [];
  for (const [i, html] of [original, split].entries()) {
    const clips = audioClipsFor({composition: loadComposition(html), entryDir: dir, seconds: 8});
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips, totalSeconds:8, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  assert.equal(buffers[0]!.length, buffers[1]!.length);
  for (let i = 0; i < buffers[0]!.length; i += 2) {
    const delta = Math.abs(buffers[0]!.readInt16LE(i) - buffers[1]!.readInt16LE(i));
    assert.ok(delta <= 2, `amostra ${i/2}: diferença ${delta}`);
  }
});

test("PCM preserva automação, fades e ducking após múltiplos cortes em fps fracionário", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-duck-fade-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.4|0.4:s=48000:d=8", "-y", file]);
  const original = `<main data-composition-id="c" data-fps="30000/1001" data-duration="8"><audio data-clip-id="a" data-start="2" data-duration="4" src="source.wav" data-volume-window-start="1" data-volume-window-duration="2" data-volume-extension-keyframes='[ {"time":0,"volume":0.2}, {"time":4,"volume":0.7} ]' data-volume-keyframes='[ {"time":1,"volume":0.3}, {"time":2,"volume":0.9}, {"time":3,"volume":0.5} ]' data-audio-role="music" data-fade-in="2" data-fade-out="2"></audio><audio data-clip-id="v" data-start="2.5" data-duration="1" src="source.wav" data-audio-role="voice"></audio><audio data-clip-id="v2" data-start="4.5" data-duration="1" src="source.wav" data-audio-role="voice"></audio></main>`;
  const split = splitClip(splitClip(original, {clipId:"a", at:2 + 30*1001/30000, newId:"b"}), {clipId:"b", at:2 + 90*1001/30000, newId:"c"});
  const buffers: Buffer[] = [];
  for (const [i, html] of [original, split].entries()) {
    const clips = audioClipsFor({composition: loadComposition(html), entryDir: dir, seconds: 8});
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips, totalSeconds:8, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    buffers.push(await readFile(raw));
  }
  assert.equal(buffers[0]!.length, buffers[1]!.length);
  for (let i = 0; i < buffers[0]!.length; i += 2) {
    const delta = Math.abs(buffers[0]!.readInt16LE(i) - buffers[1]!.readInt16LE(i));
    assert.ok(delta <= 2, `amostra ${i/2}: diferença ${delta}`);
  }
});

test("PCM: aparos sucessivos de fade ancorado mantêm volume e ducking", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-trim-fade-");
  for (const name of ["music.wav", "voice.wav"]) await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.3|0.3:s=48000:d=5", "-y", join(dir,name)]);
  const original = `<main data-composition-id="c" data-duration="5" data-fps="30000/1001"><audio data-clip-id="a" src="music.wav" data-start="0" data-duration="4" data-offset="1" data-audio-role="music" data-fade-in="2" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":4,"volume":1}]'></audio><audio data-clip-id="v" src="voice.wav" data-start="1" data-duration="2" data-audio-role="voice"></audio></main>`;
  const split = splitClip(original, {clipId:"a", at:1, newId:"b"});
  const cut = trimClipStart(trimClipStart(split, {clipId:"b", start:2}), {clipId:"b", start:1.5});
  const buffers: Buffer[] = [];
  for (const [i, html] of [original, cut].entries()) {
    const clips = audioClipsFor({composition:loadComposition(html), entryDir:dir, seconds:5});
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips, totalSeconds:5, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v","error","-i",out,"-f","s16le","-y",raw]);
    buffers.push(await readFile(raw));
  }
  for (let i = 1.6 * 48000 * 4; i < 3.9 * 48000 * 4; i += 400) {
    const delta = Math.abs(buffers[0]!.readInt16LE(i) - buffers[1]!.readInt16LE(i));
    assert.ok(delta <= 3, `byte ${i}: diferença ${delta}`);
  }
});

test("PCM: primeiro aparo dentro de fades preserva o trecho restante", {timeout:120_000}, async t => {
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-trim-initial-fade-");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10", "-y", join(dir, "source.wav")]);
  const source = '<main data-composition-id="c" data-duration="5"><audio data-clip-id="a" src="source.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-fade-in="1" data-fade-out="1"></audio></main>';
  for (const [rate, pitch] of [[.5, true], [1, true], [1.5, true], [1.5, false], [2, true]] as const) for (const cut of [0.75, 3.75]) {
    const original = source.replace('data-start="0.5"', `data-playback-rate="${rate}" data-preserve-pitch="${pitch}" data-start="0.5"`);
    const edited = trimClipStart(original, {clipId:"a", start:cut});
    const buffers: Buffer[] = [];
    for (const [i, html] of [original, edited].entries()) {
      const clips = audioClipsFor({composition:loadComposition(html), entryDir:dir, seconds:5});
      const out = join(dir, `${cut}-${i}.wav`), raw = join(dir, `${cut}-${i}.pcm`);
      await mixAudio({ffmpeg, clips, totalSeconds:5, outPath:out, format:"wav", loudness:false});
      await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
      buffers.push(await readFile(raw));
    }
    for (let sample = Math.ceil((cut + .02) * 48000); sample < 4.48 * 48000; sample++) {
      const delta = Math.abs(buffers[0]!.readInt16LE(sample * 2) - buffers[1]!.readInt16LE(sample * 2));
      assert.ok(delta <= 2, `corte ${cut}, amostra ${sample}: diferença ${delta}`);
    }
    assert.equal(buffers[1]!.readInt16LE(Math.floor((cut - .05) * 48000) * 2), 0);
  }
});

test("PCM: primeiro aparo de música com automação e ducking preserva fades", {timeout:120_000}, async t => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-initial-trim-duck-");
  for (const [name, hz] of [["music.wav", 330], ["voice.wav", 660]] as const)
    await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000:duration=10`, "-y", join(dir,name)]);
  const source = `<main data-composition-id="c" data-duration="5"><audio data-clip-id="a" src="music.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-audio-role="music" data-fade-in="1" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":2,"volume":0.9},{"time":4,"volume":0.4}]'></audio><audio data-clip-id="v" src="voice.wav" data-start="1" data-duration="1" data-audio-role="voice"></audio><audio data-clip-id="v2" src="voice.wav" data-start="3.6" data-duration="0.8" data-audio-role="voice"></audio></main>`;
  for (const speed of ['data-playback-rate="1"','data-playback-rate="1.5"',`data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}'`]) for (const cut of [.75, 3.75]) {
    const original = source.replace('src="music.wav"', `src="music.wav" ${speed}`);
    const edited = trimClipStart(original, {clipId:"a", start:cut});
    const buffers: Buffer[] = [];
    for (const [i, html] of [original, edited].entries()) {
      const clips = audioClipsFor({composition:loadComposition(html), entryDir:dir, seconds:5});
      const out=join(dir,`${cut}-${i}.wav`), raw=join(dir,`${cut}-${i}.pcm`);
      await mixAudio({ffmpeg, clips, totalSeconds:5, outPath:out, format:"wav", loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]);
      buffers.push(await readFile(raw));
    }
    for (let sample=Math.ceil((cut+.02)*48000); sample<4.48*48000; sample++) {
      const delta=Math.abs(buffers[0]!.readInt16LE(sample*2)-buffers[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3, `corte ${cut}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("EDT-137: separar automação aparada preserva PCM com curva e ducking", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,'ff-extract-automation-pcm-');
  for(const [name,hz] of [['music.wav',330],['voice.wav',660]] as const)
    await run(ffmpeg,['-v','error','-f','lavfi','-i',`sine=frequency=${hz}:sample_rate=48000:duration=10`,'-y',join(dir,name)]);
  const base=`<main data-composition-id="c" data-duration="5"><video data-clip-id="v" src="music.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-audio-role="music" data-fade-in="1" data-fade-out="1" data-keyframes='[{"time":0,"volume":0.3,"opacity":0.2},{"time":2,"volume":0.9,"opacity":0.8},{"time":4,"volume":0.4,"opacity":1}]' data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}'></video><audio data-clip-id="voice" src="voice.wav" data-start="1" data-duration="2" data-audio-role="voice"></audio></main>`;
  for(const pitch of [true,false]) {
    const authored=base.replace('data-clip-id="v"',`data-clip-id="v" data-preserve-pitch="${pitch}"`);
    const original=trimClipStart(authored,{clipId:'v',start:1.25});
    const edited=extractClipAudio(original,{clipId:'v',newId:'separated'}),samples:Buffer[]=[];
    for(const [index,html] of [original,edited].entries()) {
      const composition=loadComposition(html);assert.equal(composition.ok,true,JSON.stringify(composition.diagnostics));
      const clips=audioClipsFor({composition,entryDir:dir,seconds:5});assert.equal(clips.length,2);
      const out=join(dir,`pitch-${pitch}-${index}.wav`);await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:'wav',loudness:false});samples.push(await readFile(out));
    }
    assert.deepEqual(samples[1],samples[0],`PCM alterado ao separar, preservar tom ${pitch}`);
    assert.deepEqual(loadComposition(edited).motion.v,loadComposition(original).motion.v);
  }
});

test("PCM: primeiro aparo em curva de velocidade preserva fases dos fades", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(); const dir=await tempDir(t,"ff-trim-speed-fade-");
  await run(ffmpeg,["-v","error","-f","lavfi","-i","aevalsrc='0.2*sin(2*PI*(220*t+60*t*t))':s=48000:d=8","-y",join(dir,"source.wav")]);
  const source=`<main data-composition-id="c" data-duration="5"><audio data-clip-id="a" src="source.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-in="1" data-fade-out="1"></audio></main>`;
  for(const pitch of [true,false]) for(const [cut,previous] of [[.75,false],[3.75,false],[3.75,true]] as const){
    const authored=source.replace('data-start="0.5"',`data-preserve-pitch="${pitch}" data-start="0.5"`);
    const original=previous ? trimClipStart(authored,{clipId:"a",start:2}) : authored;
    const edited=trimClipStart(original,{clipId:"a",start:cut}), samples:Buffer[]=[];
    for(const [i,html] of [original,edited].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5});
      const out=join(dir,`${cut}-${i}.wav`),raw=join(dir,`${cut}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil((cut+.02)*48000);sample<4.48*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`corte ${cut}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("PCM: aparo final de vídeo invertido com curva e automação mantém fades e ducking", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-reverse-curve-volume-");
  for(const [name,hz] of [["music.wav",330],["voice.wav",660]] as const)
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=${hz}:sample_rate=48000:duration=10`,"-y",join(dir,name)]);
  for(const pitch of [true,false]){
    const source=`<main data-composition-id="c" data-duration="5"><video data-clip-id="v" src="music.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-audio-role="music" data-playback-reverse="true" data-preserve-pitch="${pitch}" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-in="1" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":2,"volume":0.9},{"time":4,"volume":0.4}]'></video><audio data-clip-id="voice" src="voice.wav" data-start="1" data-duration="1" data-audio-role="voice"></audio></main>`;
    const edited=applyStudioClipPatch(source,{clipId:"v",attributes:{"data-duration":"3.25"}}),samples:Buffer[]=[];
    for(const [i,html] of [source,edited].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5}),out=join(dir,`${pitch}-${i}.wav`),raw=join(dir,`${pitch}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil(.52*48000);sample<3.73*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`preservar tom ${pitch}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("PCM: aparo final de voz invertida em curva preserva fala e atualiza ducking", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-reverse-curve-voice-");
  for(const [name,hz] of [["music.wav",330],["voice.wav",660]] as const)
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=${hz}:sample_rate=48000:duration=10`,"-y",join(dir,name)]);
  for(const pitch of [true,false]){
    const source=`<main data-composition-id="c" data-duration="5"><audio data-clip-id="music" src="music.wav" data-start="0" data-duration="5" data-audio-role="music"></audio><video data-clip-id="v" src="voice.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-audio-role="voice" data-playback-reverse="true" data-preserve-pitch="${pitch}" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-in="1" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":2,"volume":0.9},{"time":4,"volume":0.4}]'></video></main>`;
    const edited=applyStudioClipPatch(source,{clipId:"v",attributes:{"data-duration":"3.25"}}),samples:Buffer[]=[];
    for(const [i,html] of [source,edited,edited].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5}).filter(c=>i!==2 || c.clipId!=="v");
      const out=join(dir,`${pitch}-${i}.wav`),raw=join(dir,`${pitch}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil(.52*48000);sample<3.5*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`trecho preservado, tom ${pitch}, amostra ${sample}: diferença ${delta}`);
    }
    for(let sample=Math.ceil(4.05*48000);sample<4.9*48000;sample++){
      const delta=Math.abs(samples[2]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`música após liberação, tom ${pitch}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("PCM: aparo inicial de voz invertida em curva preserva fala e reposiciona ducking", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-reverse-curve-voice-start-");
  for(const [name,hz] of [["music.wav",330],["voice.wav",660]] as const)
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=${hz}:sample_rate=48000:duration=10`,"-y",join(dir,name)]);
  for(const pitch of [true,false]) for(const cut of [.75,3.75]){
    const source=`<main data-composition-id="c" data-duration="5"><audio data-clip-id="music" src="music.wav" data-start="0" data-duration="5" data-audio-role="music"></audio><video data-clip-id="v" src="voice.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-audio-role="voice" data-playback-reverse="true" data-preserve-pitch="${pitch}" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-in="1" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":2,"volume":0.9},{"time":4,"volume":0.4}]'></video></main>`;
    const edited=trimClipStart(source,{clipId:"v",start:cut}),samples:Buffer[]=[];
    for(const [i,html] of [source,edited,edited].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5}).filter(c=>i!==2 || c.clipId!=="v");
      const out=join(dir,`${pitch}-${cut}-${i}.wav`),raw=join(dir,`${pitch}-${cut}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil((cut+.2)*48000);sample<4.48*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`trecho preservado, corte ${cut}, tom ${pitch}, amostra ${sample}: diferença ${delta}`);
    }
    for(let sample=Math.ceil(.05*48000);sample<Math.max(.05,cut-.3)*48000;sample++){
      const delta=Math.abs(samples[2]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`música antes da voz, corte ${cut}, tom ${pitch}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("PCM: áudio invertido curto ou longo preserva trecho após aparo", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-reverse-length-");
  for(const length of [2.8,4]){
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`aevalsrc='0.2*sin(2*PI*(220*t+60*t*t))':s=48000:d=${length}`,"-y",join(dir,"source.wav")]);
    const source='<main data-composition-id="c" data-duration="2" data-fps="30"><audio data-clip-id="v" src="source.wav" data-duration="2" data-playback-rate="1.5" data-playback-reverse="true"></audio></main>';
    const paths:Buffer[]=[];
    for(const [i,html] of [source,trimClipStart(source,{clipId:"v",start:.4})].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:2}),out=join(dir,`${length}-${i}.wav`),raw=join(dir,`${length}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:2,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]);paths.push(await readFile(raw));
    }
    for(let i=Math.ceil(.42*48000);i<Math.floor(1.98*48000);i++)
      assert.ok(Math.abs(paths[0]!.readInt16LE(i*2)-paths[1]!.readInt16LE(i*2))<=3,`duração ${length}, amostra ${i}`);
    if(length===2.8) {
      let initial=0;for(let i=0;i<2000;i++)initial+=Math.abs(paths[0]!.readInt16LE(i*2));
      assert.equal(initial,0,"o trecho ausente fica silencioso no início da reprodução invertida");
    }
  }
});

test("PCM: aparo invertido de áudio real preserva trecho", {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if (!video) return t.skip("defina FRANKFRAMES_ACCEPTANCE_VIDEO");
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-reverse-real-audio-");
  const source='<main data-composition-id="c" data-duration="2" data-fps="30"><video data-clip-id="v" src="source.mov" data-duration="2" data-playback-rate="1.5" data-playback-reverse="true"></video></main>';
  const paths:Buffer[]=[];
  for(const [i,html] of [source,trimClipStart(source,{clipId:"v",start:.4})].entries()){
    const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:2}).map(clip=>({...clip,file:video}));
    const out=join(dir,`${i}.wav`),raw=join(dir,`${i}.pcm`);
    await mixAudio({ffmpeg,clips,totalSeconds:2,outPath:out,format:"wav",loudness:false});
    await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]);paths.push(await readFile(raw));
  }
  let difference=0,level=0;for(let i=Math.floor(.6*48000);i<48000;i++){const x=paths[0]!.readInt16LE(i*2),y=paths[1]!.readInt16LE(i*2);difference+=Math.abs(x-y);level+=Math.abs(x);}
  t.diagnostic(JSON.stringify({samples:19200,meanDifference:difference/19200,meanSignal:level/19200}));
  assert.ok(level>0&&difference/level<.1);
});

test("papel e EQ após aparo preservam a janela e as entradas do mixer", () => {
  for (const tag of ["audio","video"]) for (const role of ["voice","music"]) {
    const source=`<main data-composition-id="c" data-duration="4"><${tag} data-clip-id="target" src="target.wav" data-start="0.5" data-duration="3" data-offset="0.5" data-playback-rate="1.5" data-fade-in="1"></${tag}></main>`;
    const attributes={"data-audio-role":role,"data-volume":"0.5","data-audio-eq":"[3,-2,4]"};
    const earlier=trimClipStart(applyStudioClipPatch(source,{clipId:"target",attributes}),{clipId:"target",start:1});
    const later=applyStudioClipPatch(trimClipStart(source,{clipId:"target",start:1}),{clipId:"target",attributes});
    const clips=(html:string)=>audioClipsFor({composition:loadComposition(html),entryDir:".",seconds:4});
    assert.deepEqual(clips(later),clips(earlier),`${tag} ${role}`);
    assert.throws(()=>applyStudioClipPatch(later,{clipId:"target",attributes:{...attributes,"data-playback-rate":"2"}}),{code:"E_TRIM_UNSUPPORTED"});
  }
});

test("CUDA: papel e EQ após aparo preservam a mixagem acelerada", {timeout:120_000}, async t => {
  const helper=process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FF_TEST_CUDA_AUDIO_EQ e FRANKFRAMES_GPU_ACCEPTANCE");
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-trim-role-eq-cuda-");
  for(const [name,hz] of [["other.wav",330],["target.wav",660]] as const)
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=${hz}:sample_rate=48000:duration=8`,"-y",join(dir,name)]);
  for(const role of ["voice","music"] as const){
    const other=role==="voice"?"music":"voice";
    const source=`<main data-composition-id="c" data-duration="4"><audio data-clip-id="other" src="other.wav" data-duration="4" data-audio-role="${other}"></audio><audio data-clip-id="target" src="target.wav" data-start="0.5" data-duration="3" data-offset="0.5" data-playback-rate="1.5" data-fade-in="1"></audio></main>`;
    const attributes={"data-audio-role":role,"data-volume":"0.5","data-audio-eq":"[3,-2,4]"};
    const earlier=trimClipStart(applyStudioClipPatch(source,{clipId:"target",attributes}),{clipId:"target",start:1});
    const later=applyStudioClipPatch(trimClipStart(source,{clipId:"target",start:1}),{clipId:"target",attributes});
    const result:Buffer[]=[];
    for(const [i,html] of [earlier,later].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:4}),out=join(dir,`${role}-${i}.wav`);
      await mixAudio({ffmpeg,clips,totalSeconds:4,outPath:out,format:"wav",loudness:false,cudaEqHelper:helper});
      result.push(await readFile(out));
    }
    assert.deepEqual(result[1],result[0],`papel ${role}`);
  }
});

test("PCM: mudar papel depois do aparo produz o mesmo ducking", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-trim-role-");
  for(const [name,hz] of [["other.wav",330],["target.wav",660]] as const)
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=${hz}:sample_rate=48000:duration=8`,"-y",join(dir,name)]);
  for(const role of ["voice","music"] as const){
    const other=role==="voice"?"music":"voice";
    const source=`<main data-composition-id="c" data-duration="4"><audio data-clip-id="other" src="other.wav" data-duration="4" data-audio-role="${other}"></audio><audio data-clip-id="target" src="target.wav" data-start="0.5" data-duration="3" data-offset="0.5" data-playback-rate="1.5" data-fade-in="1"></audio></main>`;
    const attributes={"data-audio-role":role,"data-volume":"0.5"};
    const earlier=trimClipStart(applyStudioClipPatch(source,{clipId:"target",attributes}),{clipId:"target",start:1});
    const later=applyStudioClipPatch(trimClipStart(source,{clipId:"target",start:1}),{clipId:"target",attributes});
    const result:Buffer[]=[];
    for(const [i,html] of [earlier,later].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:4}),out=join(dir,`${role}-${i}.wav`);
      await mixAudio({ffmpeg,clips,totalSeconds:4,outPath:out,format:"wav",loudness:false}); result.push(await readFile(out));
    }
    assert.deepEqual(result[1],result[0],`papel ${role}`);
  }
});

test("PCM: aparo de voz acelerada preserva áudio, automação e ducking", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-retimed-voice-trim-");
  for(const [name,hz] of [["music.wav",330],["voice.wav",660]] as const)
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=${hz}:sample_rate=48000:duration=10`,"-y",join(dir,name)]);
  for(const pitch of [true,false]) for(const cut of [.75,3.75]){
    const source=`<main data-composition-id="c" data-duration="5"><audio data-clip-id="music" src="music.wav" data-duration="5" data-audio-role="music"></audio><video data-clip-id="v" src="voice.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-audio-role="voice" data-playback-rate="1.5" data-preserve-pitch="${pitch}" data-fade-in="1" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":2,"volume":0.9},{"time":4,"volume":0.4}]'></video></main>`;
    const edited=trimClipStart(source,{clipId:"v",start:cut}),samples:Buffer[]=[];
    for(const [i,html] of [source,edited].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5}),out=join(dir,`${pitch}-${cut}-${i}.wav`),raw=join(dir,`${pitch}-${cut}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil((cut+.2)*48000);sample<4.48*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`pitch=${pitch} corte=${cut} amostra=${sample} diferença=${delta}`);
    }
  }
});

test("PCM: aparo inicial de voz estabilizada preserva fala e reposiciona ducking", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-stabilized-voice-trim-");
  for(const [name,hz] of [["music.wav",330],["voice.wav",660]] as const)
    await run(ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=${hz}:sample_rate=48000:duration=10`,"-y",join(dir,name)]);
  for(const rate of [1,1.5]) for(const cut of [.75,3.75]){
    const source=`<main data-composition-id="c" data-duration="5"><audio data-clip-id="music" src="music.wav" data-start="0" data-duration="5" data-audio-role="music"></audio><video data-clip-id="v" src="voice.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-audio-role="voice" data-video-stabilize="60" data-playback-rate="${rate}" data-fade-in="1" data-fade-out="1"></video></main>`;
    const edited=trimClipStart(source,{clipId:"v",start:cut}),samples:Buffer[]=[];
    for(const [i,html] of [source,edited,edited].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5}).filter(c=>i!==2 || c.clipId!=="v");
      const out=join(dir,`${rate}-${cut}-${i}.wav`),raw=join(dir,`${rate}-${cut}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]);samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil((cut+.2)*48000);sample<4.48*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`trecho preservado, corte ${cut}, taxa ${rate}, amostra ${sample}: diferença ${delta}`);
    }
    for(let sample=Math.ceil(.05*48000);sample<Math.max(.05,cut-.3)*48000;sample++){
      const delta=Math.abs(samples[2]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`música antes da voz, corte ${cut}, taxa ${rate}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("PCM: primeiro aparo em mídia invertida preserva fades e velocidade", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(); const dir=await tempDir(t,"ff-trim-reverse-fade-");
  await run(ffmpeg,["-v","error","-f","lavfi","-i","aevalsrc='0.2*sin(2*PI*(220*t+60*t*t))':s=48000:d=8","-y",join(dir,"source.wav")]);
  for(const speed of ['data-playback-rate="1.5"',`data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}'`]) for(const cut of [.75,3.75]){
    const source=`<main data-composition-id="c" data-duration="5"><audio data-clip-id="a" src="source.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-playback-reverse="true" ${speed} data-fade-in="1" data-fade-out="1"></audio></main>`;
    const edited=trimClipStart(source,{clipId:"a",start:cut}), samples:Buffer[]=[];
    for(const [i,html] of [source,edited].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5}),out=join(dir,`${cut}-${i}.wav`),raw=join(dir,`${cut}-${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil((cut+.02)*48000);sample<4.48*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`corte ${cut}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("PCM dividido sem fade preserva velocidade constante ou curva e os modos de tom", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-split-rate-window-");
  await run(ffmpeg,["-v","error","-f","lavfi","-i","aevalsrc='0.2*sin(2*PI*(220*t+30*t*t))':s=48000:d=12","-y",join(dir,"source.wav")]);
  for(const speed of ['data-playback-rate="0.5"','data-playback-rate="1.5"','data-playback-rate="2"',`data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2}]}'`]) for(const pitch of [true,false]) for(const reverse of [false,true]){
    const source=`<main data-composition-id="c" data-duration="5"><audio data-clip-id="a" src="source.wav" data-start="0.5" data-duration="4" data-offset="0.5" ${speed} data-preserve-pitch="${pitch}" ${reverse ? 'data-playback-reverse="true"' : ''}></audio></main>`;
    const divided=splitClip(source,{clipId:"a",at:2.25,newId:"a2"}),samples:Buffer[]=[];
    for(const [i,html] of [source,divided].entries()){
      const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:5}),out=join(dir,`${i}.wav`),raw=join(dir,`${i}.pcm`);
      await mixAudio({ffmpeg,clips,totalSeconds:5,outPath:out,format:"wav",loudness:false});
      await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
    }
    for(let sample=Math.ceil(.52*48000);sample<4.48*48000;sample++){
      const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
      assert.ok(delta<=3,`${speed}, preservePitch=${pitch}, reverse=${reverse}, amostra ${sample}: diferença ${delta}`);
    }
  }
});

test("PCM de vídeo invertido aparado e dividido conserva a janela sem fade", {timeout:120_000}, async t => {
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-reverse-trim-split-");
  await run(ffmpeg,["-v","error","-f","lavfi","-i","aevalsrc='0.2*sin(2*PI*(220*t+60*t*t))':s=48000:d=8","-y",join(dir,"source.wav")]);
  const source='<main data-composition-id="c" data-fps="30" data-duration="4"><video data-clip-id="v" src="source.wav" data-duration="4" data-offset=".5" data-playback-reverse="true" data-playback-rate="1.5"></video></main>';
  for(const start of [0,.25,.4]){
  const trimmed=start===0 ? source : trimClipStart(source,{clipId:"v",start});
  const divided=splitClip(trimmed,{clipId:"v",at:start===0 ? .25 : 2,newId:"v2"}),samples:Buffer[]=[];
  for(const [i,html] of [trimmed,divided].entries()){
    const clips=audioClipsFor({composition:loadComposition(html),entryDir:dir,seconds:4}),out=join(dir,`${i}.wav`),raw=join(dir,`${i}.pcm`);
    await mixAudio({ffmpeg,clips,totalSeconds:4,outPath:out,format:"wav",loudness:false});
    await run(ffmpeg,["-v","error","-i",out,"-f","s16le","-ac","1","-y",raw]); samples.push(await readFile(raw));
  }
  assert.equal(samples[0]!.length,samples[1]!.length);
  for(let sample=Math.ceil((start+.02)*48000);sample<3.98*48000;sample++){
    const delta=Math.abs(samples[0]!.readInt16LE(sample*2)-samples[1]!.readInt16LE(sample*2));
    assert.ok(delta<=3,`amostra ${sample}: diferença ${delta}`);
  }
  }
});

test("PCM do fade ancorado conserva alinhamento após aparo preciso e extensão", { timeout: 120_000 }, async (t) => {
  const {ffmpeg} = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-fade-precision-");
  const file = join(dir, "source.wav");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.5|0.5:s=48000:d=2", "-y", file]);
  const original = `<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="1.00000001" data-offset="0.25" data-fade-in="1" data-fade-elapsed="0" data-fade-duration="1.00000001"></audio></main>`;
  const trimmed = trimClipStart(original, {clipId:"a", start:0.40000050000000004});
  const extended = trimClipStart(trimmed, {clipId:"a", start:0.20000050000000004});
  const samples: number[] = [];
  for (const [i, html] of [original, trimmed, extended].entries()) {
    const parsed = loadComposition(html);
    assert.equal(parsed.ok, true);
    const c = parsed.clips[0]!;
    const out = join(dir, `${i}.wav`), raw = join(dir, `${i}.pcm`);
    await mixAudio({ffmpeg, clips:[clip({clipId:"a", file, start:0, duration:c.end! - c.start!, offset:c.offset, fadeIn:c.fadeIn, fadeDuration:c.fadeDuration, fadeElapsed:c.fadeElapsed})], totalSeconds:c.end! - c.start!, outPath:out, format:"wav", loudness:false});
    await run(ffmpeg, ["-v", "error", "-i", out, "-f", "s16le", "-ac", "1", "-y", raw]);
    const pcm = await readFile(raw);
    samples.push(pcm.readInt16LE(Math.floor((0.75 - c.start!) * 48000) * 2));
  }
  for (const sample of samples) assert.ok(Math.abs(sample - samples[0]!) < 100, `${samples}`);
});
