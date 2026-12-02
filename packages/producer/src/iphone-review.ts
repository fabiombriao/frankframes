// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { link, mkdtemp, rm } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createHash } from "node:crypto";
import { withExclusiveVideoWork, withVideoGpuSlot } from "./gpu-slot.ts";
import { assertDistributionSafe, detectFfmpeg, EncodePolicyError } from "@frankframes/encode";

const run = promisify(execFile);

async function digest(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Copia e calcula o hash dos bytes efetivamente gravados em uma só leitura. */
export async function copyReviewSource(input: string, output: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  const hashing = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); } });
  await pipeline(createReadStream(input), hashing, createWriteStream(output, { flags: "wx" }), { signal });
  return hash.digest("hex");
}

type ReviewStream = { codec_type: string; codec_name: string; pix_fmt?: string; profile?: string; level?: number; channels?: number; sample_rate?: string; duration?: string; start_time?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; bit_rate?: string };
const H264_MAX_MB_PER_FRAME = 8192;
const H264_MAX_MB_PER_SECOND = 245760;

function rate(value?: string): number {
  const match = /^(\d+)\/(\d+)$/.exec(value ?? "");
  return match && Number(match[2]) > 0 ? Number(match[1]) / Number(match[2]) : NaN;
}
function reviewFilter(video: ReviewStream): string {
  const sourceWidth = video.width ?? 0, sourceHeight = video.height ?? 0;
  const sourceFps = Math.max(...[rate(video.avg_frame_rate), rate(video.r_frame_rate)].filter(Number.isFinite));
  if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) || sourceWidth < 2 || sourceHeight < 2 || sourceFps <= 0) {
    throw new Error("E_REVIEW_SOURCE: resolução ou cadência inválida");
  }
  let width = sourceWidth - sourceWidth % 2, height = sourceHeight - sourceHeight % 2;
  const mbWidth = Math.ceil(width / 16), mbHeight = Math.ceil(height / 16);
  if (mbWidth * mbHeight > H264_MAX_MB_PER_FRAME || Math.max(mbWidth, mbHeight) ** 2 > H264_MAX_MB_PER_FRAME * 8) {
    const landscape = width >= height;
    const scale = Math.min((landscape ? 1920 : 1080) / sourceWidth, (landscape ? 1080 : 1920) / sourceHeight);
    width = Math.max(2, Math.round(sourceWidth * scale / 2) * 2);
    height = Math.max(2, Math.round(sourceHeight * scale / 2) * 2);
  }
  const mb = Math.ceil(width / 16) * Math.ceil(height / 16);
  const filters = [];
  if (sourceFps * mb > H264_MAX_MB_PER_SECOND) {
    filters.push(`fps=${Math.min(30, Math.floor(H264_MAX_MB_PER_SECOND / mb))}:eof_action=pass`);
  }
  filters.push(`scale_cuda=w=${width}:h=${height}:format=nv12`);
  return filters.join(",");
}

function timing(stream: ReviewStream): [number, number] {
  return [Number(stream.start_time ?? NaN), Number(stream.duration ?? NaN)];
}
export function validateIphoneReview(result: { streams: ReviewStream[] }, duration: number, hasAudio: boolean, sourceAudio?: ReviewStream, sourceVideo?: ReviewStream): void {
  const video = result.streams.filter(s => s.codec_type === "video");
  const audios = result.streams.filter(s => s.codec_type === "audio");
  const v = video[0];
  const width = v?.width ?? 0, height = v?.height ?? 0;
  const mbWidth = Math.ceil(width / 16), mbHeight = Math.ceil(height / 16), mb = mbWidth * mbHeight;
  const fps = rate(v?.avg_frame_rate), peakFps = rate(v?.r_frame_rate);
  const [vs, vd] = v ? timing(v) : [NaN, NaN];
  const bitrate = Number(v?.bit_rate);
  let audioValid = true;
  if (hasAudio) {
    const audio = audios[0];
    const [as, ad] = audio ? timing(audio) : [NaN, NaN];
    const [sas, sad] = sourceAudio ? timing(sourceAudio) : [NaN, NaN];
    const [svs] = sourceVideo ? timing(sourceVideo) : [NaN];
    audioValid = !!audio && audio.codec_name === "aac" && audio.profile === "LC" && audio.channels === 2 && audio.sample_rate === "48000" && [as, ad, sas, sad, svs].every(Number.isFinite) && ad > 0 && Math.abs(ad - sad) <= 0.15 && Math.abs((as - vs) - (sas - svs)) <= 0.15;
  }
  if (video.length !== 1 || !v || v.codec_name !== "h264" || v.pix_fmt !== "yuv420p" || v.profile !== "High" || !v.level || v.level > 41 || audios.length !== (hasAudio ? 1 : 0) || !audioValid || result.streams.length !== video.length + audios.length || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width % 2 !== 0 || height % 2 !== 0 || mb > H264_MAX_MB_PER_FRAME || Math.max(mbWidth, mbHeight) ** 2 > H264_MAX_MB_PER_FRAME * 8 || !Number.isFinite(fps) || fps <= 0 || !Number.isFinite(peakFps) || peakFps <= 0 || mb * Math.max(fps, peakFps) > H264_MAX_MB_PER_SECOND || !Number.isFinite(bitrate) || bitrate <= 0 || bitrate > 62500000 || !Number.isFinite(vs) || !Number.isFinite(vd) || Math.abs(vd - duration) > Math.max(0.25, duration * 0.01)) throw new Error("E_REVIEW_OUTPUT: parâmetros ou sincronização inesperados");
}

/** Gera uma cópia de revisão; nunca substitui um arquivo existente. */
export async function createIphoneReview(options: Parameters<typeof createIphoneReviewInternal>[0], dependencies: Parameters<typeof createIphoneReviewInternal>[1] = {}): Promise<void> {
  options.signal?.throwIfAborted();
  if (options.allowH264 !== true) throw new EncodePolicyError("E_H264_NOT_OPTED_IN", "Revisão H.264 exige opt-in explícito para AVC");
  return withVideoGpuSlot(() => withExclusiveVideoWork(() => createIphoneReviewInternal(options, dependencies), options.signal), options.signal);
}

async function createIphoneReviewInternal(options: {
  input: string; output: string; ffmpeg: string; ffprobe: string;
  allowH264: boolean; signal?: AbortSignal;
}, dependencies: { encode?: (file: string, args: string[], options: { signal?: AbortSignal; windowsHide: boolean; maxBuffer: number }) => Promise<unknown>; cleanup?: typeof rm; probe?: (file: string, args: string[], options: { signal?: AbortSignal; windowsHide: boolean; timeout: number }) => Promise<{ stdout: string }>; probeTimeout?: number } = {}): Promise<void> {
  const { input, output, ffmpeg, ffprobe, signal } = options;
  signal?.throwIfAborted();
  if (options.allowH264 !== true) throw new EncodePolicyError("E_H264_NOT_OPTED_IN", "Revisão H.264 exige opt-in explícito para AVC");
  if (resolve(input).toLowerCase() === resolve(output).toLowerCase() || extname(output).toLowerCase() !== ".mp4") {
    throw new Error("E_REVIEW_DESTINATION: escolha outro arquivo MP4");
  }
  const facts = await detectFfmpeg(ffmpeg, { signal, timeout: 30000 });
  signal?.throwIfAborted();
  assertDistributionSafe(facts);
  if (!facts.encoders.includes("h264_nvenc")) throw new EncodePolicyError("E_ENCODER_MISSING", "FFmpeg não oferece h264_nvenc");
  const before = await digest(input, signal);
  const dir = await mkdtemp(join(dirname(resolve(output)), ".ff-review-"));
  const temporary = join(dir, "review.mp4");
  const snapshot = join(dir, `source${extname(input)}`);
  let published = false;
  let failure: unknown;
  try {
    if (await copyReviewSource(input, snapshot, signal) !== before) throw new Error("E_REVIEW_SOURCE_CHANGED: origem alterada durante a cópia");
    const probeOptions = { signal, windowsHide: true, timeout: dependencies.probeTimeout ?? 30000 };
    const probeStreams = dependencies.probe ?? run;
    const probe = await probeStreams(ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries", "stream=codec_type,codec_name,duration,start_time,width,height,avg_frame_rate,r_frame_rate", "-of", "json", snapshot], probeOptions);
    const streams = (JSON.parse(probe.stdout) as { streams: ReviewStream[] }).streams;
    const video = streams.find(s => s.codec_type === "video");
    if (video?.codec_name !== "av1") throw new Error("E_REVIEW_SOURCE: vídeo de entrada deve ser AV1");
    const duration = Number(video.duration);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("E_REVIEW_SOURCE: duração inválida");
    const audio = streams.find(s => s.codec_type === "audio");
    await (dependencies.encode ?? run)(ffmpeg, ["-hide_banner", "-loglevel", "error", "-xerror", "-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-nofind_stream_info", "-i", snapshot,
      "-map", "0:v:0", "-map", "0:a:0?", "-vf", reviewFilter(video), "-c:v", "h264_nvenc", "-profile:v", "high", "-level:v", "4.1", "-maxrate", "50M", "-bufsize", "50M", "-pix_fmt", "cuda",
      ...(audio ? ["-c:a", "aac", "-profile:a", "aac_low", "-ac", "2", "-ar", "48000"] : []), "-movflags", "+faststart", "-n", temporary],
      { signal, windowsHide: true, maxBuffer: 1024 * 1024 });
    const result = JSON.parse((await probeStreams(ffprobe, ["-v", "error", "-skip_frame:v", "all", "-show_entries", "stream=codec_type,codec_name,profile,level,channels,sample_rate,duration,start_time,width,height,avg_frame_rate,r_frame_rate,bit_rate", "-of", "json", temporary], probeOptions)).stdout) as { streams: ReviewStream[] };
    const encoded = result.streams.find(s => s.codec_type === "video");
    if (encoded?.codec_name === "h264" && encoded.profile === "High") {
      // A sondagem ignora os frames do vídeo. O SPS confirma o formato sem decodificação.
      const { stderr } = await run(ffmpeg, ["-hide_banner", "-loglevel", "info", "-xerror", "-nofind_stream_info", "-i", temporary,
        "-map", "0:v:0", "-c:v", "copy", "-bsf:v", "trace_headers", "-frames:v", "1", "-f", "null", "-"], probeOptions);
      if (/\bchroma_format_idc\s+\w+\s+= 1\s/m.test(stderr) && /\bbit_depth_luma_minus8\s+\w+\s+= 0\s/m.test(stderr) && /\bbit_depth_chroma_minus8\s+\w+\s+= 0\s/m.test(stderr)) {
        encoded.pix_fmt = "yuv420p";
      }
    }
    validateIphoneReview(result, duration, Boolean(audio), audio, video);
    if (await digest(input, signal) !== before) throw new Error("E_REVIEW_SOURCE_CHANGED: origem alterada durante a conversão");
    signal?.throwIfAborted();
    await link(temporary, output);
    published = true;
  } catch (error) {
    failure = error;
  }
  try { await (dependencies.cleanup ?? rm)(dir, { recursive: true, force: true }); }
  catch (error) {
    throw Object.assign(new AggregateError(failure ? [failure, error] : [error], published ? `E_REVIEW_CLEANUP: publicado em ${output}, mas limpeza falhou: ${dir}` : `E_REVIEW_CLEANUP: limpeza falhou: ${dir}`), { published });
  }
  if (failure) throw failure;
}
