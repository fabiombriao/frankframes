// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { VideoOrientation } from "@frankframes/engine";
import { hasShaderFailure } from "@frankframes/engine";
import { rgbVulkan, vulkanDecodeArgs, vulkanDeviceArgs, vulkanRotation } from "./layered-vram.ts";

const run = promisify(execFile);
type LumaRunner = (file: string, args: string[], options: { cwd: string; encoding: "buffer"; maxBuffer: number; timeout: number; windowsHide: boolean; signal?: AbortSignal }) => Promise<{ stdout: Buffer; stderr: Buffer }>;
const shaderName = "frame-luma.hook";
export const vulkanLumaReadbackBytes = 16;

/** A saída RGBA tem dois valores de 16 bits e um marcador em cada coluna. */
export function frameLumaShader(): string {
  return `//!HOOK MAIN
//!BIND HOOKED
//!WIDTH 2
//!HEIGHT 2
vec2 pack_value(float value) {
    float n = floor(clamp(value, 0.0, 1.0) * 65535.0 + 0.5);
    float hi = floor(n / 256.0);
    return vec2(hi, n - hi * 256.0) / 255.0;
}
vec4 hook() {
    float sum = 0.0;
    float squared = 0.0;
    for (int y = 0; y < 36; y++) for (int x = 0; x < 64; x++) {
        vec2 uv = (vec2(x, y) + 0.5) / vec2(64.0, 36.0);
        float v = dot(clamp(HOOKED_tex(uv).rgb, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
        sum += v;
        squared += v * v;
    }
    float mean = sum / 2304.0;
    float sd = sqrt(max(squared / 2304.0 - mean * mean, 0.0));
    return gl_FragCoord.x < 1.0 ? vec4(pack_value(mean), 73.0 / 255.0, 1.0)
                                 : vec4(pack_value(sd), 179.0 / 255.0, 1.0);
}
`;
}

export async function writeFrameLumaShader(directory: string): Promise<void> {
  await writeFile(join(directory, shaderName), frameLumaShader());
}

interface VulkanLumaOptions {
  ffmpeg: string;
  input: string;
  directory: string;
  time: number;
  orientation?: VideoOrientation;
  png?: string;
  signal?: AbortSignal;
}

type VulkanStats = { meanLuma: number; stdLuma: number };
const luma = "libplacebo=w=64:h=36:fit_mode=fill:" + rgbVulkan +
  ",libplacebo=w=2:h=2:" + rgbVulkan + ":custom_shader_path=" + shaderName + ",hwdownload,format=rgba";

function rotationFilters(orientation?: VideoOrientation): string[] {
  return orientation === undefined ? [] : [...vulkanRotation(orientation.rotation, orientation.displayWidth, orientation.displayHeight), ...(orientation.mirrored ? ["vflip_vulkan"] : []), ...(orientation.rotation !== 0 || orientation.mirrored ? ["sidedata=mode=delete:type=DISPLAYMATRIX"] : [])];
}

function verifyRoute(diagnostics: string): void {
  if (hasShaderFailure(diagnostics) || /error while parsing shader/i.test(diagnostics)) throw new Error("shader Vulkan falhou durante a inspeção de quadros");
  if (!/Device \d+ selected:.*NVIDIA/i.test(diagnostics) || !/Vulkan decoder initialization successful/i.test(diagnostics) ||
      !/pixfmt:vulkan/i.test(diagnostics)) {
    throw new Error("decodificação e redução de luminância NVIDIA Vulkan não comprovadas");
  }
}

function readPacket(data: Buffer): VulkanStats {
  if (data.length !== vulkanLumaReadbackBytes || !data.subarray(0, 8).equals(data.subarray(8)) || data[2] !== 73 || data[6] !== 179) {
    throw new Error("pacote de luminância Vulkan inválido");
  }
  return { meanLuma: data.readUInt16BE(0) / 257, stdLuma: data.readUInt16BE(4) / 257 };
}

const ptsTolerance = 0.000001;
const seekAnchor = (time: number): number => Math.max(0, Math.floor(time) - 1);
const timeLimit = (time: number): string => (time - ptsTolerance).toFixed(6);

export async function inspectVulkanLuma(options: VulkanLumaOptions, execute: LumaRunner = run): Promise<VulkanStats | null> {
  const { ffmpeg, input, directory, time, orientation, png } = options;
  const first = seekAnchor(time);
  const source = ["format=vulkan", `select='gte(t,${timeLimit(time - first)})'`, ...rotationFilters(orientation)].join(",");
  const graph = png === undefined
    ? "[0:v:0]" + source + "," + luma + "[luma]"
    : "[0:v:0]" + source + ",split[l][s];[l]" + luma + "[luma];[s]libplacebo=" + rgbVulkan + ",hwdownload,format=rgba[snapshot]";
  const result = await execute(ffmpeg, ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "verbose", "-xerror",
    ...vulkanDeviceArgs, ...vulkanDecodeArgs, "-noautorotate", "-ss", String(first), "-i", input, "-filter_complex", graph,
    "-map", "[luma]", "-an", "-frames:v", "1", "-c:v", "rawvideo", "-f", "rawvideo", "pipe:1",
    ...(png === undefined ? [] : ["-map", "[snapshot]", "-an", "-frames:v", "1", "-c:v", "png", "-threads:v", "1", "-update", "1", "-y", png]),
  ], { cwd: directory, encoding: "buffer", maxBuffer: 2 ** 20, timeout: 60_000, windowsHide: true, signal: options.signal });
  verifyRoute(result.stderr.toString());
  if (result.stdout.length === 0) return null;
  return readPacket(result.stdout);
}

/** Cada PTS que cruza algum instante é medido uma vez, inclusive se atende dois pedidos. */
export async function inspectVulkanLumaGroup(options: Omit<VulkanLumaOptions, "time" | "png"> & { snapshots?: boolean }, times: number[], execute: LumaRunner = run): Promise<{ frames: Array<(VulkanStats & { png?: string }) | null>; bytes: number }> {
  const { ffmpeg, input, directory, orientation } = options;
  const first = seekAnchor(times[0]!);
  const relative = times.map(time => Number((time - first).toFixed(6)));
  const select = relative.map(time => {
    const limit = timeLimit(time);
    return `gte(t,${limit})*if(isnan(prev_t),1,lt(prev_t,${limit}))`;
  }).join("+");
  const source = ["format=vulkan", `select='${select}'`, "showinfo@ff_luma=checksum=0", ...rotationFilters(orientation)].join(",");
  const prefix = `snapshot-${randomUUID()}-`;
  const graph = options.snapshots
    ? `[0:v:0]${source},split[l][s];[l]${luma}[luma];[s]libplacebo=${rgbVulkan},hwdownload,format=rgba[snapshot]`
    : `[0:v:0]${source},${luma}[luma]`;
  const result = await execute(ffmpeg, ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "verbose", "-xerror",
    ...vulkanDeviceArgs, ...vulkanDecodeArgs, "-noautorotate", "-ss", String(first), "-t", String(relative.at(-1)! + 1),
    "-i", input, "-filter_complex", graph, "-map", "[luma]", "-an", "-frames:v", String(times.length), "-fps_mode", "passthrough",
    "-c:v", "rawvideo", "-f", "rawvideo", "pipe:1",
    ...(options.snapshots ? ["-map", "[snapshot]", "-an", "-frames:v", String(times.length), "-fps_mode", "passthrough", "-c:v", "png", "-threads:v", "1", "-start_number", "0", "-y", join(directory, `${prefix}%08d.png`)] : []),
  ], { cwd: directory, encoding: "buffer", maxBuffer: 2 ** 20, timeout: 60_000, windowsHide: true, signal: options.signal });
  const bytes = result.stdout.length;
  const stderr = result.stderr.toString();
  verifyRoute(stderr);
  if (bytes === 0) return { frames: times.map(() => null), bytes };
  if (bytes % vulkanLumaReadbackBytes !== 0) throw new Error("pacote de luminância Vulkan incompleto");
  const timeBase = /\[showinfo@ff_luma @ [^\]]+\]\s+config in time_base:\s*(\d+)\/(\d+)/.exec(stderr);
  const scale = Number(timeBase?.[1]) / Number(timeBase?.[2]);
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("base temporal de luminância Vulkan inválida");
  const selected = [...stderr.matchAll(/\[showinfo@ff_luma @ [^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(-?\d+)/g)];
  const samples = Array.from({ length: bytes / vulkanLumaReadbackBytes }, (_, index) => {
    const match = selected[index];
    const time = Number(match?.[2]) * scale;
    if (Number(match?.[1]) !== index || !Number.isFinite(time)) throw new Error("timestamp de luminância Vulkan inválido");
    const start = index * vulkanLumaReadbackBytes;
    return { time, stats: { ...readPacket(result.stdout.subarray(start, start + vulkanLumaReadbackBytes)),
      ...(options.snapshots ? { png: join(directory, `${prefix}${String(index).padStart(8, "0")}.png`) } : {}) } };
  });
  let at = 0;
  const frames = relative.map(time => {
    while (samples[at] && samples[at]!.time + ptsTolerance < time) at++;
    return samples[at]?.stats ?? null;
  });
  return { frames, bytes };
}
