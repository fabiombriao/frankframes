// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { hasShaderFailure, removeOrWarn } from "@frankframes/engine";
import { rgbVulkan } from "./layered-vram.ts";
import { withExclusiveVideoWork, withVideoGpuSlot } from "./gpu-slot.ts";

export interface VulkanSceneOptions { path: string; offset?: number; duration?: number; threshold?: number; signal?: AbortSignal }
export interface VulkanSceneCut { time: number; score: number; likelyFlash?: true }
type Runner = (file: string, args: string[], signal?: AbortSignal) => Promise<{ stdout: string; stderr: string }>;
const execute = promisify(execFile);
const run: Runner = (file, args, signal) => execute(file, args, { maxBuffer: 16 * 1024 * 1024, signal, windowsHide: true });
const deviceArgs = ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "verbose", "-xerror", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
const inputArgs = (path: string, offset: number, duration?: number) => ["-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", String(offset),
  ...(duration === undefined ? [] : ["-t", String(duration)]), "-i", path];
const flashWindow = 0.125;

export function vulkanSceneArgs(options: VulkanSceneOptions): string[] {
  const { path, offset = 0, duration, threshold = 10 } = options;
  if (!path.trim() || !Number.isFinite(offset) || offset < 0 || (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) || !Number.isFinite(threshold) || threshold <= 0 || threshold > 100)
    throw new Error("E_SCDET_VULKAN: opções inválidas");
  // A volta ao plano anterior pode ter MAFD alto e score zero.
  const filter = `libplacebo=w=320:h=180:format=nv12,scdet_vulkan=threshold=${threshold}` +
    `,metadata=mode=select:key=lavfi.scd.mafd:value=${threshold}:function=expr:expr='gte(VALUE1,VALUE2)',metadata=mode=print:file=-`;
  return [...deviceArgs, ...inputArgs(path, offset, duration), "-map", "0:v:0", "-an", "-vf", filter, "-f", "null", "-"];
}

function parseSceneEvents(text: string) {
  if (!text.trim()) return [];
  const blocks = text.trim().split(/\r?\n(?=frame:)/);
  let last = -1;
  return blocks.map((block) => {
    const lines = block.split(/\r?\n/);
    const header = /^frame:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\d.]+)$/.exec(lines[0] ?? "");
    const difference = /^lavfi\.scd\.mafd=([\d.]+)$/.exec(lines[1] ?? "");
    const score = /^lavfi\.scd\.score=([\d.]+)$/.exec(lines[2] ?? "");
    const cut = /^lavfi\.scd\.time=([\d.]+)$/.exec(lines[3] ?? "");
    if (!header || !difference || !score || lines.length !== (cut ? 4 : 3)) throw new Error("E_SCDET_VULKAN: metadados inválidos");
    const time = Number(header[1]), mafd = Number(difference[1]), value = Number(score[1]);
    const cutTime = cut ? Number(cut[1]) : time;
    if (![time, mafd, value, cutTime].every(Number.isFinite) || time < last || mafd > 100 || value > 100 || Math.abs(time - cutTime) > 0.001) throw new Error("E_SCDET_VULKAN: metadados fora do intervalo");
    last = time;
    return { time, score: value, cut: Boolean(cut) };
  });
}

export function parseVulkanSceneMetadata(text: string): VulkanSceneCut[] {
  return parseSceneEvents(text).filter(event => event.cut).map(({ time, score }) => ({ time, score }));
}

function verifyVulkan(stderr: string, decoders: number) {
  if (hasShaderFailure(stderr)) throw new Error("E_SCDET_VULKAN: shader Vulkan falhou durante a análise");
  if (!/Device \d+ selected:.*NVIDIA/i.test(stderr) || [...stderr.matchAll(/Vulkan decoder initialization successful/gi)].length < decoders || !/pixfmt:vulkan/i.test(stderr))
    throw new Error("E_SCDET_VULKAN: decodificação NVIDIA Vulkan não comprovada");
}

interface FlashPair { index: number; before: number; after: number }

const flashShader = `//!HOOK MAIN
//!BIND HOOKED
//!WIDTH 2
//!HEIGHT 2
vec4 hook() {
  vec3 sum = vec3(0.0);
  for (int y=0;y<36;y++) for (int x=0;x<64;x++) {
    vec2 p=(vec2(x,y)+0.5)/vec2(64.0,36.0);
    sum += abs(HOOKED_tex(vec2(p.x*0.5,p.y)).rgb - HOOKED_tex(vec2(0.5+p.x*0.5,p.y)).rgb);
  }
  return vec4(sum/2304.0,73.0/255.0);
}
`;

async function compareFlashPairs(ffmpeg: string, { path, signal }: VulkanSceneOptions, pairs: FlashPair[]): Promise<number[]> {
  const start = pairs[0]!.before;
  const duration = pairs.at(-1)!.after - start + 0.5;
  const branch = (key: "before" | "after") => {
    // O cruzamento de PTS seleciona um quadro por instante, também em vídeo com quadros de duração variável.
    const select = pairs.map(pair => {
      const time = (pair[key] - start).toFixed(6);
      return `gte(t,${time})*if(isnan(prev_t),1,lt(prev_t,${time}))`;
    }).join("+");
    // Um milissegundo entre pares fazia o sincronizador do libplacebo reutilizar o quadro anterior.
    return `select='${select}',settb=1/1000,setpts=N*1000,libplacebo=w=128:h=72:${rgbVulkan}`;
  };
  const graph = `[0:v:0]split[before][after];[before]${branch("before")}[a];[after]${branch("after")}[b];` +
    `[a][b]libplacebo=inputs=2:w=256:h=72:pos_x='idx*128':pos_y=0:pos_w=128:pos_h=72:${rgbVulkan}[pair];` +
    `[pair]libplacebo=w=2:h=2:${rgbVulkan}:custom_shader_path=flash.hook,hwdownload,format=rgba[out]`;
  const directory = await mkdtemp(join(tmpdir(), "ff-flash-vulkan-"));
  try {
    await writeFile(join(directory, "flash.hook"), flashShader);
    const result = await execute(ffmpeg, [...deviceArgs, ...inputArgs(resolve(path), start, duration),
      "-filter_complex", graph, "-map", "[out]", "-an", "-frames:v", String(pairs.length), "-fps_mode", "passthrough",
      "-c:v", "rawvideo", "-f", "rawvideo", "-"], { cwd: directory, encoding: "buffer", maxBuffer: 1024 * 1024, signal, windowsHide: true });
    verifyVulkan(result.stderr.toString(), 1);
    if (result.stdout.length !== 16 * pairs.length) throw new Error("E_SCDET_VULKAN: amostra Vulkan de diferença inválida");
    return pairs.flatMap((pair, i) => {
      const packet = result.stdout.subarray(i * 16, (i + 1) * 16), pixel = packet.subarray(0, 4);
      if (pixel[3] !== 73 || !pixel.equals(packet.subarray(4, 8)) || !pixel.equals(packet.subarray(8, 12)) || !pixel.equals(packet.subarray(12, 16)))
        throw new Error("E_SCDET_VULKAN: pacote de diferença inconsistente");
      return Math.max(pixel[0]!, pixel[1]!, pixel[2]!) <= 8 ? [pair.index, pair.index + 1] : [];
    });
  } finally { await removeOrWarn(directory); }
}

/** Tempos relativos ao início solicitado. A comparação de um possível flash lê 16 bytes. */
export async function detectVulkanScenes(ffmpeg: string, options: VulkanSceneOptions, runner: Runner = run): Promise<VulkanSceneCut[]> {
  const args = vulkanSceneArgs(options);
  return withVideoGpuSlot(() => withExclusiveVideoWork(() => detectVulkanScenesInternal(ffmpeg, options, runner, args), options.signal), options.signal);
}

async function detectVulkanScenesInternal(ffmpeg: string, options: VulkanSceneOptions, runner: Runner, args: string[]): Promise<VulkanSceneCut[]> {
  try {
    const result = await runner(ffmpeg, args, options.signal);
    verifyVulkan(result.stderr, 1);
    const events = parseSceneEvents(result.stdout);
    const groups: FlashPair[][] = [];
    const offset = options.offset ?? 0;
    for (const [i, event] of events.entries()) {
      const next = events[i + 1];
      const before = Math.max(0, event.time - flashWindow);
      if (!event.cut || !next || next.time <= event.time || next.time - event.time > flashWindow ||
        event.time <= 0 || (events[i - 1]?.time ?? -1) >= before) continue;
      const pair = { index: i, before: offset + before, after: offset + next.time - 0.0001 };
      const group = groups.at(-1);
      if (group && group.length < 64 && pair.after - group[0]!.before <= 60 && pair.before - group.at(-1)!.after <= 10) group.push(pair);
      else groups.push([pair]);
    }
    const flashes = new Set<number>();
    for (const group of groups) {
      options.signal?.throwIfAborted();
      for (const index of await compareFlashPairs(ffmpeg, options, group)) flashes.add(index);
    }
    return events.flatMap(({ time, score, cut }, i): VulkanSceneCut[] => cut ? [{ time, score, ...(flashes.has(i) ? { likelyFlash: true } : {}) }] : []);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("E_SCDET_VULKAN:")) throw error;
    throw new Error(`E_SCDET_VULKAN: falha no dispositivo, codec ou processamento: ${String(error)}`, { cause: error });
  }
}
