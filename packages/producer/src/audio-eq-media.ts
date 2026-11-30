// FrankFrames — proprietário. Preparação experimental de áudio para EQ CUDA.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { copyReviewSource } from "./iphone-review.ts";
import { experimentalCudaAudioEq } from "./audio-eq-cuda.ts";

const execute = promisify(execFile);

async function digest(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Converte uma fonte em WAV float com EQ CUDA, sem alterar nem substituir arquivos existentes. */
export async function experimentalCudaEqMedia(options: {
  input: string; output: string; helper: string; ffmpeg: string; ffprobe: string;
  gainsDb: readonly [number, number, number]; signal?: AbortSignal;
  /** Janela na fonte, aplicada antes de reconstruir a continuidade temporal. */
  sourceWindow?: { start: number; duration: number };
  /** Somente WAV PCM estéreo 48 kHz, com limites exatos em amostras. */
  sourceFrames?: { start: number; count: number };
}): Promise<{ frames: number; peak: number; exceedsFullScale: boolean }> {
  const { signal } = options;
  signal?.throwIfAborted();
  const input = resolve(options.input), output = resolve(options.output);
  if (input.toLowerCase() === output.toLowerCase() || extname(output).toLowerCase() !== ".wav") {
    throw new Error("E_AUDIO_EQ_DESTINATION: escolha outro arquivo WAV.");
  }
  if (options.gainsDb.length !== 3 || options.gainsDb.some(gain => !Number.isFinite(gain) || gain < -12 || gain > 12)) {
    throw new Error("E_AUDIO_EQ_GAIN: ganhos devem ficar entre -12 e 12 dB.");
  }
  if (options.sourceWindow && (!Number.isFinite(options.sourceWindow.start) || options.sourceWindow.start < 0 || !Number.isFinite(options.sourceWindow.duration) || options.sourceWindow.duration <= 0 || !Number.isFinite(options.sourceWindow.start + options.sourceWindow.duration))) {
    throw new Error("E_AUDIO_EQ_WINDOW: informe início não negativo e duração positiva.");
  }
  if (options.sourceFrames && (options.sourceWindow !== undefined || !Number.isSafeInteger(options.sourceFrames.start) || options.sourceFrames.start < 0 || !Number.isSafeInteger(options.sourceFrames.count) || options.sourceFrames.count <= 0 || !Number.isSafeInteger(options.sourceFrames.start + options.sourceFrames.count))) {
    throw new Error("E_AUDIO_EQ_WINDOW: janela de amostras inválida.");
  }
  const originalReal = await realpath(input);
  const work = await mkdtemp(join(dirname(output), ".ff-eq-media-"));
  const snapshot = join(work, `source${extname(input)}`), raw = join(work, "decoded.f32");
  const filtered = join(work, "filtered.f32"), wav = join(work, "result.wav");
  let published = false, failure: unknown;
  let result: Awaited<ReturnType<typeof experimentalCudaAudioEq>> | undefined;
  try {
    const sourceHash = await copyReviewSource(originalReal, snapshot, signal);
    if (await realpath(input) !== originalReal || await digest(originalReal, signal) !== sourceHash) throw new Error("E_AUDIO_EQ_SOURCE_CHANGED: mídia alterada durante a cópia.");
    const commandOptions = { signal, windowsHide: true, maxBuffer: 1024 * 1024 };
    if (options.sourceFrames) {
      const sourceProbe = await execute(options.ffprobe, ["-v", "error", "-show_entries", "format=format_name:stream=codec_type,codec_name,sample_rate,channels,duration_ts,time_base,start_time", "-of", "json", snapshot], commandOptions);
      const source = JSON.parse(sourceProbe.stdout) as { format?: { format_name?: string }; streams?: Array<{ codec_type?: string; codec_name?: string; sample_rate?: string; channels?: number; duration_ts?: number; time_base?: string; start_time?: string }> };
      const audio = source.streams?.filter(stream => stream.codec_type === "audio") ?? [];
      const stream = audio[0];
      if (source.format?.format_name !== "wav" || audio.length !== 1 || !["pcm_s16le", "pcm_f32le"].includes(stream?.codec_name ?? "") || stream?.sample_rate !== "48000" || stream.channels !== 2 || stream.time_base !== "1/48000" || (stream.start_time !== undefined && Number(stream.start_time) !== 0) || !Number.isSafeInteger(stream.duration_ts) || options.sourceFrames.start + options.sourceFrames.count > stream.duration_ts!) {
        throw new Error("E_AUDIO_EQ_SOURCE: janela por amostras exige WAV PCM estéreo de 48 kHz e início zero.");
      }
    }
    const trim = options.sourceFrames ? `atrim=start_sample=${options.sourceFrames.start}:end_sample=${options.sourceFrames.start + options.sourceFrames.count},` :
      options.sourceWindow ? `atrim=start=${options.sourceWindow.start}:duration=${options.sourceWindow.duration},` : "";
    await execute(options.ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-xerror", "-i", snapshot,
      "-map", "0:a:0", "-vn", "-af", `${trim}asetpts=PTS-STARTPTS,aresample=48000:async=1:min_hard_comp=0.001`, "-ac", "2", "-ar", "48000", "-c:a", "pcm_f32le", "-f", "f32le", "-n", raw], commandOptions);
    signal?.throwIfAborted();
    result = await experimentalCudaAudioEq({ input: raw, output: filtered, helper: options.helper, gainsDb: options.gainsDb, signal });
    if (options.sourceFrames && result.frames !== options.sourceFrames.count) throw new Error("E_AUDIO_EQ_OUTPUT: janela não preservou a quantidade de amostras.");
    await execute(options.ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-xerror", "-f", "f32le", "-ac", "2", "-ar", "48000", "-i", filtered,
      "-c:a", "pcm_f32le", "-rf64", "auto", "-n", wav], commandOptions);
    const probe = await execute(options.ffprobe, ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels,duration_ts,time_base", "-of", "json", wav], commandOptions);
    const info = (JSON.parse(probe.stdout) as { streams?: Array<{ codec_name?: string; sample_rate?: string; channels?: number; duration_ts?: number; time_base?: string }> }).streams?.[0];
    if (info?.codec_name !== "pcm_f32le" || info.sample_rate !== "48000" || info.channels !== 2 || info.time_base !== "1/48000" || info.duration_ts !== result.frames) {
      throw new Error("E_AUDIO_EQ_OUTPUT: WAV com formato ou duração divergente.");
    }
    if (await realpath(input) !== originalReal || await digest(originalReal, signal) !== sourceHash) throw new Error("E_AUDIO_EQ_SOURCE_CHANGED: mídia alterada durante o processamento.");
    signal?.throwIfAborted();
    await link(wav, output);
    published = true;
  } catch (error) { failure = error; }
  try { await rm(work, { recursive: true, force: true }); }
  catch (error) { throw Object.assign(new AggregateError(failure ? [failure, error] : [error], published ? `E_AUDIO_EQ_CLEANUP: saída publicada em ${output}; limpeza falhou.` : "E_AUDIO_EQ_CLEANUP: limpeza falhou."), { published }); }
  if (failure) throw failure;
  return result!;
}

/** Compartilha um único filtro entre cortes contíguos; offsets retornados são relativos ao WAV derivado. */
export async function experimentalCudaEqContiguousClips(options: Omit<Parameters<typeof experimentalCudaEqMedia>[0], "sourceWindow" | "sourceFrames"> & {
  clips: ReadonlyArray<{ startFrame: number; frames: number }>;
}): Promise<{ frames: number; peak: number; exceedsFullScale: boolean; offsets: number[] }> {
  const { clips, ...media } = options;
  if (!clips.length || clips.length > 1024) throw new Error("E_AUDIO_EQ_WINDOW: informe de 1 a 1024 clipes contíguos.");
  let end = clips[0]!.startFrame;
  const offsets: number[] = [];
  for (const clip of clips) {
    if (!Number.isSafeInteger(clip.startFrame) || clip.startFrame < 0 || !Number.isSafeInteger(clip.frames) || clip.frames <= 0 || clip.startFrame !== end || !Number.isSafeInteger(end + clip.frames)) {
      throw new Error("E_AUDIO_EQ_WINDOW: os clipes devem ser contíguos na grade de amostras.");
    }
    offsets.push(clip.startFrame - clips[0]!.startFrame);
    end += clip.frames;
  }
  const result = await experimentalCudaEqMedia({ ...media, sourceFrames: { start: clips[0]!.startFrame, count: end - clips[0]!.startFrame } });
  return { ...result, offsets };
}
