// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { GRADE_CHANNELS, GRADE_HUES, GRADE_TONES, videoGradeActive } from "@frankframes/contract";
import type { GradeColor, GradeCurve, VideoGrade } from "@frankframes/contract";

const MAX_CUBE_SIZE = 65;
export const MAX_CUBE_BYTES = 24 * 1024 * 1024;

interface LutData {
  dimensions: 1 | 3;
  size: number;
  min: GradeColor;
  max: GradeColor;
  data: Buffer;
}
export interface CubeLut extends LutData { shaper?: LutData }

/** Em .cube 3D, o índice R varia mais rápido que G, e G varia antes de B. */
export function parseCubeLut(source: string): CubeLut {
  let min: GradeColor = [0, 0, 0], max: GradeColor = [1, 1, 1];
  let unityRange: [number, number] | undefined, cubeRange: [number, number] | undefined;
  let i = 0;
  const parts = new Map<1 | 3, LutData>();
  const metadata = new Set<string>();
  const decimal = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line || /^TITLE\s/i.test(line)) continue;
    const tokens = line.split(/\s+/);
    const key = tokens[0]!.toUpperCase();
    if (["LUT_1D_SIZE", "LUT_3D_SIZE", "LUT_1D_INPUT_RANGE", "LUT_3D_INPUT_RANGE", "DOMAIN_MIN", "DOMAIN_MAX"].includes(key)) {
      if (i > 0 || metadata.has(key)) throw new Error(`Cabeçalho de LUT repetido ou fora de ordem: ${key}.`);
      metadata.add(key);
      const values = tokens.slice(1).map(part => decimal.test(part) ? Number(part) : NaN);
      if (key.endsWith("_SIZE")) {
        const dimensions = key === "LUT_1D_SIZE" ? 1 : 3;
        const size = values[0] ?? 0;
        const limit = dimensions === 1 ? 65_536 : MAX_CUBE_SIZE;
        if (values.length !== 1 || !Number.isInteger(size) || size < 2 || size > limit) throw new Error(`Use uma LUT ${dimensions}D de 2 a ${limit} pontos por canal.`);
        parts.set(dimensions, { dimensions, size, data: Buffer.allocUnsafe(size ** dimensions * 16), min, max });
      } else {
        const range = key.endsWith("_RANGE");
        if (values.length !== (range ? 2 : 3) || values.some(value => !Number.isFinite(value) || Math.abs(value) > 65504)) throw new Error(`Faixa inválida na LUT: ${key}.`);
        if (key === "DOMAIN_MIN") min = values as GradeColor;
        else if (key === "DOMAIN_MAX") max = values as GradeColor;
        else if (key === "LUT_1D_INPUT_RANGE") unityRange = values as [number, number];
        else cubeRange = values as [number, number];
      }
      continue;
    }
    const count1 = parts.get(1)?.size ?? 0;
    const lut = i < count1 ? parts.get(1) : parts.get(3);
    const index = i < count1 ? i : i - count1;
    if (!lut || tokens.length !== 3 || index >= lut.size ** lut.dimensions) throw new Error("Número de amostras ou formato da LUT inválido.");
    const rgb = tokens.map(part => decimal.test(part) ? Number(part) : NaN);
    if (rgb.some(value => !Number.isFinite(value) || Math.abs(value) > 65504)) throw new Error("Amostra de cor inválida na LUT.");
    for (let c = 0; c < 3; c++) lut.data.writeFloatLE(rgb[c]!, 16 * index + 4 * c);
    lut.data.writeFloatLE(1, 16 * index + 12);
    i++;
  }
  const shaper = parts.get(1), cube = parts.get(3), lut = cube ?? shaper;
  if (!lut || i !== (shaper?.size ?? 0) + (cube?.size ?? 0) ** 3 || (unityRange && !shaper) || (cubeRange && !cube)) throw new Error("LUT .cube incompleta.");
  for (const stage of parts.values()) {
    const range = stage.dimensions === 1 ? unityRange : cubeRange;
    stage.min = range ? [range[0], range[0], range[0]] : min;
    stage.max = range ? [range[1], range[1], range[1]] : max;
    if (stage.min.some((value, c) => stage.max[c]! - value < 0.000001)) throw new Error("A faixa de entrada da LUT é inválida.");
  }
  return cube && shaper ? { ...cube, shaper } : lut;
}

export async function readProjectCube(root: string, src: string): Promise<CubeLut> {
  const base = await realpath(root);
  const file = await realpath(resolve(base, src));
  const path = relative(base, file);
  if (!path || isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) throw new Error("A LUT deve estar dentro do projeto.");
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    if (size > MAX_CUBE_BYTES) throw new Error("A LUT excede 24 MiB.");
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    if (bytesRead !== size) throw new Error("A LUT mudou durante a leitura.");
    return parseCubeLut(buffer.toString("utf8"));
  } finally { await handle.close(); }
}

const n = (value: number) => value.toFixed(8);
const v3 = (values: readonly number[]) => `vec3(${values.map(n).join(", ")})`;
const zero: GradeColor = [0, 0, 0];

function curveFunction(name: string, points: GradeCurve): string {
  const lines = points.slice(1).map(([at, y], i) => {
    const [before, previous] = points[i]!;
    return `if (x <= ${n(at)}) return mix(${n(previous)}, ${n(y)}, (x - ${n(before)}) / ${n(at - before)});`;
  });
  return `float curve_${name}(float x) {\n    ${lines.join("\n    ")}\n    return ${n(points.at(-1)![1])};\n}`;
}

function hslFunctions(grade: NonNullable<VideoGrade["hsl"]>): string {
  const shifts = GRADE_HUES.flatMap((name, i) => {
    const { hue = 0, saturation = 0, lightness = 0 } = grade[name] ?? {};
    return hue || saturation || lightness ? [`shift += selection(hue, ${n(i / 6)}) * ${v3([hue / 360, saturation, lightness])};`] : [];
  });
  if (shifts.length === 0) return "";
  return `float selection(float hue, float center) {
    float dist = abs(hue - center);
    return max(0.0, 1.0 - 6.0 * min(dist, 1.0 - dist));
}
vec3 grade_hsl(vec3 rgb) {
    float high = max(max(rgb.r, rgb.g), rgb.b);
    float low = min(min(rgb.r, rgb.g), rgb.b);
    float delta = high - low;
    if (delta < 1e-5) return rgb;
    float hue = fract((high == rgb.r ? (rgb.g-rgb.b)/delta : high == rgb.g ? 2.0 + (rgb.b-rgb.r)/delta : 4.0 + (rgb.r-rgb.g)/delta) / 6.0);
    float light = (high + low) * 0.5;
    float sat = delta / (1.0 - abs(2.0 * light - 1.0));
    vec3 shift = vec3(0.0);
    ${shifts.join("\n    ")}
    hue = fract(hue + shift.x);
    sat = clamp(sat + shift.y * (shift.y < 0.0 ? sat : 1.0-sat), 0.0, 1.0);
    light = clamp(light + shift.z * (shift.z < 0.0 ? light : 1.0-light), 0.0, 1.0);
    vec3 pure = clamp(abs(fract(vec3(hue) + vec3(0.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
    return light + (pure - 0.5) * (1.0 - abs(2.0 * light - 1.0)) * sat;
}`;
}

export interface GradeShader { text: string; key: string }

/** Monta uma única passagem de cor. A LUT fica ligada como textura e a amostragem é feita em Vulkan. */
export function makeGradeShader(grade: VideoGrade, lut?: CubeLut): GradeShader | undefined {
  if (!videoGradeActive(grade)) return;
  const useLut = grade.lut && (grade.lut.strength ?? 1) > 0;
  if (useLut && !lut) throw new Error("A LUT do ajuste não foi carregada.");
  const activeLut = useLut ? lut : undefined;
  const operations: string[] = [];
  const helpers: string[] = [];
  if (grade.exposure) {
    helpers.push(`vec3 to_linear(vec3 rgb) {
    return mix(rgb / 12.92, pow((rgb + 0.055) / 1.055, vec3(2.4)), greaterThan(rgb, vec3(0.04045)));
}
vec3 to_display(vec3 rgb) {
    return mix(rgb * 12.92, 1.055 * pow(rgb, vec3(1.0 / 2.4)) - 0.055, greaterThan(rgb, vec3(0.0031308)));
}`);
    operations.push(`rgb = to_display(to_linear(rgb) * ${n(2 ** grade.exposure)});`);
  }
  if (grade.contrast) operations.push(`rgb = (rgb - 0.5) * ${n(1 + grade.contrast)} + 0.5;`);
  if (grade.temperature || grade.tint) operations.push(`rgb += ${v3([(grade.temperature ?? 0) * 0.12, -(grade.tint ?? 0) * 0.10, -(grade.temperature ?? 0) * 0.12])};`);
  if (grade.saturation) operations.push(`rgb = mix(vec3(dot(rgb, luma)), rgb, ${n(1 + grade.saturation)});`);
  if (grade.wheels && Object.values(grade.wheels).some(rgb => rgb.some(Boolean))) {
    const [shadows, midtones, highlights] = GRADE_TONES.map(key => v3(grade.wheels?.[key] ?? zero));
    operations.push("float light = clamp(dot(rgb, luma), 0.0, 1.0);", "float shadows = max(0.0, 1.0 - 2.0 * light);", "float highlights = max(0.0, 2.0 * light - 1.0);",
      `rgb += 0.25 * (shadows * ${shadows} + highlights * ${highlights} + (1.0 - shadows - highlights) * ${midtones});`);
  }
  const hsl = grade.hsl && hslFunctions(grade.hsl);
  if (hsl) {
    helpers.push(hsl);
    operations.push("rgb = grade_hsl(clamp(rgb, 0.0, 1.0));");
  }
  for (const [i, channel] of GRADE_CHANNELS.entries()) {
    const points = grade.curves?.[channel];
    if (!points?.some(([x, y]) => x !== y)) continue;
    helpers.push(curveFunction(channel, points));
    if (channel === "rgb") operations.push("rgb = vec3(curve_rgb(clamp(rgb.r,0.0,1.0)), curve_rgb(clamp(rgb.g,0.0,1.0)), curve_rgb(clamp(rgb.b,0.0,1.0)));");
    else {
      const field = `rgb.${"rgb"[i - 1]}`;
      operations.push(`${field} = curve_${channel}(clamp(${field},0.0,1.0));`);
    }
  }
  const luts = activeLut ? [activeLut.shaper, activeLut].filter((lut): lut is LutData => lut !== undefined) : [];
  if (luts.length) operations.push("vec3 mapped = rgb;");
  const texture = luts.map((lut, index) => {
    const name = `FFGRADE${index}`;
    operations.push(`vec3 coord${index} = clamp((mapped - ${v3(lut.min)}) / ${v3(lut.max.map((max, i) => max - lut.min[i]!))}, 0.0, 1.0);`);
    let dimensions = `${lut.size} ${lut.size} ${lut.size}`;
    let data = lut.data;
    if (lut.dimensions === 3) {
      operations.push(`mapped = ${name}_tex((coord${index} * ${n(lut.size - 1)} + 0.5) / ${n(lut.size)}).rgb;`);
    } else {
      const width = Math.min(lut.size, 1024), height = Math.ceil(lut.size / width);
      dimensions = `${width} ${height}`;
      if (data.length !== width * height * 16) {
        data = Buffer.alloc(width * height * 16);
        lut.data.copy(data);
      }
      helpers.push(`float lut_${index}(float t, int c) {
    float position = t * ${n(lut.size - 1)};
    int a = int(floor(position));
    int b = min(a + 1, ${lut.size - 1});
    vec2 scale = vec2(${n(width)}, ${n(height)});
    vec2 left = (vec2(a % ${width}, a / ${width}) + 0.5) / scale;
    vec2 right = (vec2(b % ${width}, b / ${width}) + 0.5) / scale;
    return mix(${name}_tex(left)[c], ${name}_tex(right)[c], fract(position));
}`);
      operations.push(`mapped = vec3(${["r", "g", "b"].map((channel, i) => `lut_${index}(coord${index}.${channel}, ${i})`).join(", ")});`);
    }
    return `//!TEXTURE ${name}\n//!SIZE ${dimensions}\n//!FORMAT rgba32f\n//!FILTER LINEAR\n//!BORDER CLAMP\n${data.toString("hex")}\n`;
  }).join("");
  if (luts.length) operations.push(`rgb = mix(rgb, mapped, ${n(grade.lut?.strength ?? 1)});`);
  const text = `${texture}//!HOOK MAIN
//!BIND HOOKED
${luts.map((_, index) => `//!BIND FFGRADE${index}\n`).join("")}${helpers.join("\n")}
vec4 hook() {
    vec4 color = HOOKED_tex(HOOKED_pos);
    vec3 rgb = clamp(color.rgb, 0.0, 1.0);
    const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
    ${operations.join("\n    ")}
    return vec4(mix(color.rgb, clamp(rgb, 0.0, 1.0), ${n(grade.strength ?? 1)}), color.a);
}
`;
  return { text, key: createHash("sha256").update(text).digest("hex").slice(0, 24) };
}
