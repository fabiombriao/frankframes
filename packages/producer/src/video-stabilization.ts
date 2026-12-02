// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Fps } from "@frankframes/contract";
import { hasShaderFailure } from "@frankframes/engine";
import { rgbVulkan, vulkanDecodeArgs, vulkanDeviceArgs } from "./layered-vram.ts";

const run = promisify(execFile);
type MotionRunner = (file: string, args: string[], options: { cwd: string; encoding: "buffer"; maxBuffer: number; windowsHide: boolean; signal?: AbortSignal }) => Promise<{ stdout: Buffer; stderr: Buffer }>;
const edge = 128;
const search = 8;
const packetBytes = 16;
const filename = "camera-motion.hook";
export type Shift = readonly [x: number, y: number];

// A primeira passagem compara deslocamentos nas duas imagens reduzidas.
// A segunda entrega apenas o melhor deslocamento, o erro residual e a margem sobre a próxima hipótese.
export function cameraMotionShader(): string {
  return [
    "//!HOOK MAIN", "//!BIND HOOKED", "//!SAVE FF_SCORES", "//!WIDTH 17", "//!HEIGHT 17", "//!COMPONENTS 1",
    "float luma(vec2 position) {",
    "    return dot(HOOKED_tex((position + 0.5) / vec2(256.0,128.0)).rgb, vec3(0.2126,0.7152,0.0722));",
    "}",
    "vec4 hook() {",
    "    vec2 shift = floor(gl_FragCoord.xy) - 8.0;",
    "    float error = 0.0;",
    "    for (int y = 12; y < 116; y += 4) for (int x = 12; x < 116; x += 4) {",
    "        vec2 p = vec2(x, y) + vec2(float((y / 4) % 3), float((x / 4) % 3));",
    "        error += min(abs(luma(p) - luma(p + vec2(128.0, 0.0) + shift)), 0.20);",
    "    }",
    "    return vec4(error / 676.0, 0.0, 0.0, 1.0);",
    "}", "",
    "//!HOOK MAIN", "//!BIND FF_SCORES", "//!WIDTH 2", "//!HEIGHT 2",
    "float score(vec2 p) {",
    "    return FF_SCORES_tex((p + 0.5) / 17.0).r;",
    "}",
    "vec4 hook() {",
    "    float best = 1.0;",
    "    vec2 at = vec2(8.0);",
    "    for (int y = 0; y < 17; y++) for (int x = 0; x < 17; x++) {",
    "        vec2 p = vec2(x,y);",
    "        float e = score(p) + dot(abs(p - 8.0), vec2(0.00004));",
    "        if (e < best) { best = e; at = p; }",
    "    }",
    "    float other = 1.0;",
    "    for (int y = 0; y < 17; y++) for (int x = 0; x < 17; x++) {",
    "        vec2 p = vec2(x,y);",
    "        if (length(p - at) >= 2.0) other = min(other, score(p));",
    "    }",
    "    return vec4(at / 255.0, clamp(best,0.0,1.0), clamp((other - best) * 8.0,0.0,1.0));",
    "}", "",
  ].join("\n");
}

export function decodeCameraMotion(buffer: Buffer, count: number): Array<Shift | null> {
  if (buffer.length !== (count - 1) * packetBytes) throw new Error("a estabilização recebeu uma quantidade inesperada de amostras");
  const result: Array<Shift | null> = [[0, 0]];
  for (let at = 0; at < buffer.length; at += packetBytes) {
    const x = buffer[at]! - search;
    const y = buffer[at + 1]! - search;
    const residual = buffer[at + 2]!;
    const confidence = buffer[at + 3]!;
    if (Math.abs(x) > search || Math.abs(y) > search) throw new Error("a GPU devolveu um deslocamento inválido");
    const stable = x === 0 && y === 0 && residual <= 8;
    const valid = Math.abs(x) < search && Math.abs(y) < search && residual <= 18 && confidence >= 6;
    result.push(stable || valid ? [x / edge, y / edge] : null);
  }
  return result;
}

export async function measureCameraMotion(ffmpeg: string, input: string, fps: Fps, start: number, count: number, directory: string, signal?: AbortSignal, execute: MotionRunner = run): Promise<Array<Shift | null>> {
  if (count <= 1) return [[0, 0]];
  await writeFile(join(directory, filename), cameraMotionShader());
  const graph =
    "[0:v:0]fps=" + fps.num + "/" + fps.den + ",trim=start_frame=" + start +
    ",libplacebo=w=128:h=128:" + rgbVulkan + ",tpad=stop=" + count + ":stop_mode=clone,trim=end_frame=" + count + ",split[a][b];" +
    "[a]trim=end_frame=" + (count - 1) + ",setpts=PTS-STARTPTS[p];[b]trim=start_frame=1,setpts=PTS-STARTPTS[q];" +
    "[p][q]libplacebo=inputs=2:w=256:h=128:pos_x='idx*128':pos_y=0:pos_w=128:pos_h=128:" + rgbVulkan + "[pair];" +
    "[pair]libplacebo=w=2:h=2:" + rgbVulkan + ":custom_shader_path=" + filename + ",hwdownload,format=rgba[out]";
  const result = await execute(ffmpeg, ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "verbose", "-xerror", ...vulkanDeviceArgs,
    ...vulkanDecodeArgs, "-noautorotate", "-i", input, "-filter_complex", graph, "-map", "[out]", "-an",
    "-frames:v", String(count - 1), "-fps_mode", "passthrough", "-c:v", "rawvideo", "-f", "rawvideo", "-"],
  { cwd: directory, encoding: "buffer", maxBuffer: Math.max(2 ** 20, count * packetBytes), windowsHide: true, signal });
  const stderr = result.stderr.toString();
  if (hasShaderFailure(stderr) || /error while parsing shader/i.test(stderr)) throw new Error("shader Vulkan falhou durante a análise de movimento");
  if (!/Device \d+ selected:.*NVIDIA/i.test(stderr) || !/Vulkan decoder initialization successful/i.test(stderr) || !/pixfmt:vulkan/i.test(stderr)) {
    throw new Error("decodificação e análise de movimento Vulkan não comprovadas");
  }
  return decodeCameraMotion(result.stdout, count);
}

/** Suaviza a trajetória local de cada plano. A regressão linear conserva panorâmicas a velocidade constante. */
export function stabilizeTrajectory(motion: ReadonlyArray<Shift | null>, radius: number, intensity: number): Shift[] {
  const path: Shift[] = [];
  const result: Shift[] = [];
  const margin = 0.04 * intensity;
  const clamp = (value: number) => Math.max(-margin, Math.min(margin, value));
  let start = 0;
  const fit = (end: number) => {
    for (let i = start; i < end; i++) {
      let w = 0, t = 0, tt = 0, x = 0, tx = 0, y = 0, ty = 0;
      for (let j = Math.max(start, i - radius); j < Math.min(end, i + radius + 1); j++) {
        const time = j - i;
        const weight = 1 - Math.abs(time) / (radius + 1);
        const [px, py] = path[j]!;
        w += weight; t += time * weight; tt += time * time * weight;
        x += px * weight; tx += time * px * weight;
        y += py * weight; ty += time * py * weight;
      }
      const determinant = w * tt - t * t;
      const [px, py] = path[i]!;
      result[i] = determinant <= 0 ? [0, 0] : [
        clamp((px - (x * tt - tx * t) / determinant) * intensity),
        clamp((py - (y * tt - ty * t) / determinant) * intensity),
      ];
    }
  };
  for (const [i, delta] of motion.entries()) {
    if (delta === null) {
      fit(i);
      start = i;
    }
    const previous = i === start ? [0, 0] as const : path[i - 1]!;
    path.push([previous[0] + (delta?.[0] ?? 0), previous[1] + (delta?.[1] ?? 0)]);
  }
  fit(path.length);
  return result;
}

export function stabilizationShader(shifts: ReadonlyArray<Shift>, intensity: number): string {
  if (shifts.length === 0) throw new Error("a estabilização exige ao menos um deslocamento");
  // O parser de shaders do libplacebo trata um array de tamanho 1 como vetor;
  // preencher dois itens mantém a indexação válida mesmo para um único quadro.
  const size = Math.max(2, shifts.length);
  const data = Buffer.alloc(size * 16);
  for (let i=0; i<size; i++) { const [x,y]=shifts[Math.min(i,shifts.length-1)]!; data.writeFloatLE(x,i*16); data.writeFloatLE(y,i*16+4); }
  const scale = (1 - 0.08 * intensity).toFixed(8);
  return [
    "//!BUFFER stabilization_data", "//!VAR vec4 offsets[" + size + "]", "//!STORAGE", data.toString("hex"), "",
    "//!HOOK MAIN", "//!BIND HOOKED", "//!BIND stabilization_data",
    "vec4 hook() {",
    "    vec2 shift = offsets[clamp(frame - 1, 0, " + (shifts.length - 1) + ")].xy;",
    "    vec2 point = (HOOKED_pos - 0.5) * " + scale + " + 0.5 + shift;",
    "    return HOOKED_tex(point);",
    "}", "",
  ].join("\n");
}
