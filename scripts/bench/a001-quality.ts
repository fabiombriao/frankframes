// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs, promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { parseFps } from "@frankframes/contract";
import { resolveFfmpeg } from "@frankframes/producer";
import { rgbVulkan, vulkanDecodeArgs, vulkanDeviceArgs } from "../../packages/producer/src/layered-vram.ts";

const run = promisify(execFile);
const tileEdge = 16;
const packetBytes = 16;
const maxQuantized = 0xff_ff_ff;
const packetMarker = Buffer.from([39, 103, 219, 255]);

/** Erro quadrático médio em RGB a partir de texturas de diferença opacas. */
function differenceShader(width: number, height: number): string {
  const columns = Math.ceil(width / tileEdge), rows = Math.ceil(height / tileEdge);
  const tileArea = tileEdge ** 2;
  return `//!HOOK MAIN
//!BIND HOOKED
//!SAVE error_tiles
//!WIDTH ${columns}
//!HEIGHT ${rows}
//!COMPONENTS 1
vec4 hook() {
    ivec2 base = ivec2(gl_FragCoord.xy) * ${tileEdge};
    float sum = 0.0;
    for (int y = 0; y < ${tileEdge} && base.y + y < ${height}; ++y)
        for (int x = 0; x < ${tileEdge} && base.x + x < ${width}; ++x) {
            vec3 diff = texelFetch(HOOKED_raw, base + ivec2(x, y), 0).rgb * HOOKED_mul;
            sum += dot(diff, diff);
        }
    return vec4(sqrt(sum / ${3 * tileArea}.0), 0.0, 0.0, 1.0);
}

//!HOOK MAIN
//!BIND error_tiles
//!WIDTH 2
//!HEIGHT 2
vec4 hook() {
    float sum = 0.0;
    for (int y = 0; y < ${rows}; ++y)
        for (int x = 0; x < ${columns}; ++x) {
            float tile = texelFetch(error_tiles_raw, ivec2(x, y), 0).r * error_tiles_mul;
            sum += tile * tile;
        }
    float rmse = clamp(sqrt(sum * (${tileArea}.0 / ${width * height}.0)), 0.0, 1.0);
    uint packed = min(uint(rmse * ${maxQuantized}.0 + 0.5), ${maxQuantized}u);
    return gl_FragCoord.x < 1.0
        ? vec4(float(packed >> 16), float((packed >> 8) & 255u), float(packed & 255u), 255.0) / 255.0
        : vec4(39.0, 103.0, 219.0, 255.0) / 255.0;
}
`;
}

type Stream = { codec_type: string; width?: number; height?: number; avg_frame_rate?: string; nb_frames?: string; start_time?: string; duration?: string };

async function inspect(ffprobe: string, path: string) {
  const { stdout } = await run(ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries",
    "stream=codec_type,width,height,avg_frame_rate,nb_frames,start_time,duration", "-of", "json", path], { windowsHide: true, timeout: 30_000 });
  const { streams } = JSON.parse(stdout) as { streams: Stream[] };
  const video = streams.filter(stream => stream.codec_type === "video");
  const audio = streams.filter(stream => stream.codec_type === "audio");
  if (video.length !== 1 || audio.length > 1) throw new Error("A comparação exige um vídeo e até uma faixa de áudio por arquivo.");
  const { width = 0, height = 0, avg_frame_rate, nb_frames } = video[0]!;
  const fps = parseFps(avg_frame_rate, { num: 0, den: 1 });
  const frames = Number(nb_frames);
  if (!(width > 0 && height > 0) || !fps?.num || !Number.isSafeInteger(frames) || frames < 1) throw new Error("Dimensões, cadência ou contagem de quadros inválidas.");
  const videoTime = streamTime(video[0]!);
  return { width, height, fps, frames, videoTime, audioTime: audio[0] ? streamTime(audio[0]) : null };
}

function streamTime(stream: Stream): { start: number; end: number } {
  const start = Number(stream.start_time), duration = Number(stream.duration);
  if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) throw new Error("Timestamp ou duração da faixa inválida.");
  return { start, end: start + duration };
}

function verifyClock(log: string, label: "candidate" | "reference", frames: number, step: number): void {
  const tag = `\\[showinfo@${label} @ [^\\]]+\\]\\s+`;
  const bases = [...log.matchAll(new RegExp(tag + "config in time_base: (\\d+)/(\\d+)", "g"))];
  if (bases.length !== 1) throw new Error(`Base de tempo variável ou ausente em ${label}.`);
  const secondsPerTick = Number(bases[0]![1]) / Number(bases[0]![2]);
  if (!Number.isFinite(secondsPerTick) || secondsPerTick <= 0) throw new Error(`Base de tempo inválida em ${label}.`);
  const pts = [...log.matchAll(new RegExp(tag + "n:\\s*(\\d+)\\s+pts:\\s*(-?\\d+)[^\\r\\n]* fmt:vulkan\\b", "g"))];
  if (pts.length !== frames || pts.some((match, index) =>
    Number(match[1]) !== index || Math.abs(Number(match[2]) * secondsPerTick - index * step) > 0.0005)) {
    throw new Error(`A ordem ou o tempo dos quadros diverge em ${label}.`);
  }
}

function summary(mse: number[], startFrame: number, endFrame: number) {
  const values = mse.slice(startFrame, endFrame);
  let sum = 0, worst = 0, worstFrame = startFrame;
  for (const [index, value] of values.entries()) {
    sum += value;
    if (value > worst) { worst = value; worstFrame = startFrame + index; }
  }
  const db = (value: number) => value === 0 ? "inf" : -10 * Math.log10(value);
  return { startFrame, endFrame, psnrDb: db(sum / values.length), minimumFrameDb: db(worst), worstFrame };
}

/** Compara vídeos CFR sincronizados. O único readback de vídeo é o pacote de 2×2 por quadro. */
export async function compareA001Quality(options: { candidate: string; comparison: string; sceneStarts: number[]; fitReference?: boolean }, pair: { ffmpeg: string; ffprobe: string }) {
  const candidate = resolve(options.candidate), comparison = resolve(options.comparison);
  const [actual, expected] = await Promise.all([inspect(pair.ffprobe, candidate), inspect(pair.ffprobe, comparison)]);
  const { width, height } = actual;
  const { fps, frames } = expected;
  const sameSize = width === expected.width && height === expected.height;
  const canReduceReference = options.fitReference && expected.width >= width && expected.height >= height &&
    Math.abs((width * expected.height) / (height * expected.width) - 1) < 0.01;
  if (!(sameSize || canReduceReference) || fps.num * actual.fps.den !== actual.fps.num * fps.den || frames !== actual.frames) {
    throw new Error("Dimensões, cadência e contagem devem ser iguais à referência.");
  }
  const { sceneStarts } = options;
  if (sceneStarts[0] !== 0 || sceneStarts.some((start, index) => !Number.isSafeInteger(start) ||
    start >= frames || (index > 0 && start <= sceneStarts[index - 1]!))) throw new Error("Limites de cena devem ser quadros crescentes a partir de 0.");
  const secondsPerFrame = fps.den / fps.num;
  const planarRgb = rgbVulkan.replace("format=rgba", "format=gbrp");
  const referenceScale = sameSize ? "" : `w=${width}:h=${height}:`;
  // showinfo verifica os PTS originais. O blend recebe os dois relógios na mesma grade CFR.
  const frameClock = `settb=expr=${fps.den}/${fps.num},setpts=N`;
  const hook = Buffer.from(differenceShader(width, height)).toString("hex");
  const graph = [
    `[0:v:0]format=vulkan,showinfo@candidate=checksum=0,${frameClock},libplacebo=fit_mode=fill:${planarRgb}[actual]`,
    `[1:v:0]format=vulkan,showinfo@reference=checksum=0,${frameClock},libplacebo=${referenceScale}fit_mode=fill:${planarRgb}[expected]`,
    `[actual][expected]blend_vulkan=all_mode=difference,libplacebo=w=2:h=2:fit_mode=fill:${rgbVulkan}:custom_shader_bin=${hook},hwdownload,format=rgba[out]`,
  ].join(";");
  const inputOpts = [...vulkanDecodeArgs, "-nofind_stream_info", "-noautorotate", "-i"];
  const started = performance.now();
  const result = await run(pair.ffmpeg, ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "verbose", "-xerror", "-copyts",
    ...vulkanDeviceArgs, ...inputOpts, candidate, ...inputOpts, comparison, "-filter_complex", graph,
    "-map", "[out]", "-an", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-f", "rawvideo", "pipe:1"],
  { encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: 180_000, windowsHide: true });
  const log = result.stderr.toString();
  if (!/Device \d+ selected:.*NVIDIA/i.test(log) || (log.match(/Vulkan decoder initialization successful/g) ?? []).length !== 2) {
    throw new Error("As duas decodificações NVIDIA Vulkan não foram comprovadas.");
  }
  verifyClock(log, "candidate", frames, secondsPerFrame);
  verifyClock(log, "reference", frames, secondsPerFrame);
  const packets = result.stdout;
  if (packets.length !== frames * packetBytes) {
    throw new Error(`Quantidade incorreta de métricas Vulkan: ${packets.length} bytes recebidos, ${frames * packetBytes} esperados.`);
  }
  const mse = Array.from({ length: frames }, (_, index) => {
    const packet = packets.subarray(index * packetBytes, (index + 1) * packetBytes);
    if (packet[3] !== 255 || !packet.subarray(4, 8).equals(packetMarker) || !packet.subarray(0, 8).equals(packet.subarray(8))) {
      throw new Error(`Pacote de métricas Vulkan inválido no quadro ${index}.`);
    }
    return (packet.readUIntBE(0, 3) / maxQuantized) ** 2;
  });
  const videoSeconds = (performance.now() - started) / 1000;

  let audio = null;
  if (actual.audioTime && expected.audioTime) {
    const hash = async (file: string) => {
      const { stdout } = await run(pair.ffmpeg, ["-v", "error", "-xerror", "-nofind_stream_info", "-i", file,
        "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-hash", "sha256", "pipe:1"], { windowsHide: true, timeout: 30_000 });
      const match = /^SHA256=([0-9a-f]{64})$/i.exec(stdout.trim());
      if (!match) throw new Error("Falha ao calcular hash dos pacotes de áudio.");
      return match[1];
    };
    const [candidateHash, referenceHash] = await Promise.all([hash(candidate), hash(comparison)]);
    const clipOffsets = (shape: typeof actual, times: NonNullable<typeof actual.audioTime>) => ({
      startAheadSeconds: times.start - shape.videoTime.start,
      tailSeconds: times.end - shape.videoTime.end,
    });
    audio = { samePackets: candidateHash === referenceHash, candidate: clipOffsets(actual, actual.audioTime),
      reference: clipOffsets(expected, expected.audioTime) };
  } else if (actual.audioTime !== expected.audioTime) {
    throw new Error("A presença de áudio diverge da referência.");
  }

  return { candidate, comparison, width, height, ...(sameSize ? {} : { referenceSize: { width: expected.width, height: expected.height } }),
    fps, frames, videoSeconds, videoDecode: "NVIDIA Vulkan",
    videoReadbackBytes: packets.length, comparisonSpace: "RGB 8-bit / sRGB / primárias BT.709",
    ...summary(mse, 0, frames), scenes: sceneStarts.map((start, index) => summary(mse, start, sceneStarts[index + 1] ?? frames)), audio };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { candidate: { type: "string" }, comparison: { type: "string" },
    "scene-start-frames": { type: "string", default: "0" }, "fit-reference": { type: "boolean" }, out: { type: "string" } }, strict: true });
  if (!values.candidate || !values.comparison || !/^(?:0)(?:,\d+)*$/.test(values["scene-start-frames"])) {
    throw new Error("Uso: --candidate MP4 --comparison VÍDEO [--fit-reference] [--scene-start-frames 0,405,918] [--out JSON_NOVO]");
  }
  const result = await compareA001Quality({ candidate: values.candidate, comparison: values.comparison,
    sceneStarts: values["scene-start-frames"].split(",").map(Number), fitReference: values["fit-reference"] }, await resolveFfmpeg());
  const json = JSON.stringify(result, null, 2) + "\n";
  if (values.out) await writeFile(values.out, json, { flag: "wx" });
  else process.stdout.write(json);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
