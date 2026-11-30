// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash } from "node:crypto";
import { GRADE_HUES } from "@frankframes/contract";
import type { GradeColor, GradeCurve, VideoGrade } from "@frankframes/contract";
import type { CubeLut } from "./video-grade.ts";

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const fraction = (x: number) => x - Math.floor(x);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const gray = ([r, g, b]: GradeColor) => r * 0.2126 + g * 0.7152 + b * 0.0722;
const rgbMap = (rgb: GradeColor, fn: (value: number, channel: number) => number): GradeColor => [fn(rgb[0], 0), fn(rgb[1], 1), fn(rgb[2], 2)];

function sampleCurve(points: GradeCurve | undefined, x: number): number {
  if (!points) return x;
  x = clamp(x);
  for (let i = 1; i < points.length; i++) {
    const [right, end] = points[i]!;
    if (x > right) continue;
    const [left, start] = points[i - 1]!;
    return mix(start, end, (x - left) / (right - left));
  }
  return points.at(-1)![1];
}

function sampleCube(rgb: GradeColor, cube: Omit<CubeLut, "shaper">): GradeColor {
  const last = cube.size - 1;
  const coords = rgbMap(rgb, (v, c) => clamp((v - cube.min[c]!) / (cube.max[c]! - cube.min[c]!)) * last);
  const lo = coords.map(Math.floor), hi = coords.map(value => Math.min(last, Math.floor(value) + 1));
  const amounts = rgbMap(coords, (v, c) => v - lo[c]!);
  if (cube.dimensions === 1) return rgbMap(rgb, (_, c) => mix(cube.data.readFloatLE(lo[c]! * 16 + c * 4), cube.data.readFloatLE(hi[c]! * 16 + c * 4), amounts[c]!));
  const sample = (r: number, g: number, b: number, c: number) => cube.data.readFloatLE(16 * (r + cube.size * (g + cube.size * b)) + 4 * c);
  return rgbMap(rgb, (_, c) => {
    const pairs = (b: number, g: number) => mix(sample(lo[0]!, g, b, c), sample(hi[0]!, g, b, c), amounts[0]);
    const blue = (b: number) => mix(pairs(b, lo[1]!), pairs(b, hi[1]!), amounts[1]);
    return mix(blue(lo[2]!), blue(hi[2]!), amounts[2]);
  });
}

function gradeHsl(rgb: GradeColor, grade: NonNullable<VideoGrade["hsl"]>): GradeColor {
  const [r, g, b] = rgbMap(rgb, clamp);
  const high = Math.max(r, g, b), low = Math.min(r, g, b), delta = high - low;
  if (delta < 1e-5) return [r, g, b];
  const hue = fraction((high === r ? (g - b) / delta : high === g ? 2 + (b - r) / delta : 4 + (r - g) / delta) / 6);
  const light = (high + low) / 2;
  const sat = delta / (1 - Math.abs(2 * light - 1));
  let hueShift = 0, satShift = 0, lightShift = 0;
  for (const [i, key] of GRADE_HUES.entries()) {
    const adjustment = grade[key];
    if (!adjustment) continue;
    const distance = Math.abs(hue - i / 6);
    const weight = Math.max(0, 1 - 6 * Math.min(distance, 1 - distance));
    hueShift += weight * (adjustment.hue ?? 0) / 360;
    satShift += weight * (adjustment.saturation ?? 0);
    lightShift += weight * (adjustment.lightness ?? 0);
  }
  const h = fraction(hue + hueShift);
  const l = clamp(light + lightShift * (lightShift < 0 ? light : 1 - light));
  const s = clamp(sat + satShift * (satShift < 0 ? sat : 1 - sat));
  return rgbMap([0, 2 / 3, 1 / 3], offset => l + (clamp(Math.abs(fraction(h + offset) * 6 - 3) - 1) - 0.5) * (1 - Math.abs(2 * l - 1)) * s);
}

/** Equivalente numérico do shader para preparar o fallback em computadores sem GPU. */
export function softwareGradeColor(original: GradeColor, grade: VideoGrade, cube?: CubeLut): GradeColor {
  let rgb = rgbMap(original, clamp);
  if (grade.exposure) {
    const gain = 2 ** grade.exposure;
    rgb = rgbMap(rgb, v => {
      const linear = gain * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
    });
  }
  const contrast = 1 + (grade.contrast ?? 0);
  const temp = (grade.temperature ?? 0) * 0.12, tint = -(grade.tint ?? 0) * 0.10;
  rgb = rgbMap(rgb, (v, c) => (v - 0.5) * contrast + 0.5 + [temp, tint, -temp][c]!);
  if (grade.saturation) {
    const luma = gray(rgb), scale = 1 + grade.saturation;
    rgb = rgbMap(rgb, v => mix(luma, v, scale));
  }
  if (grade.wheels) {
    const light = clamp(gray(rgb)), shadows = Math.max(0, 1 - 2 * light), highlights = Math.max(0, 2 * light - 1);
    const { shadows: dark, midtones, highlights: bright } = grade.wheels;
    rgb = rgbMap(rgb, (v, c) => v + 0.25 * (shadows * (dark?.[c] ?? 0) + highlights * (bright?.[c] ?? 0) + (1 - shadows - highlights) * (midtones?.[c] ?? 0)));
  }
  if (grade.hsl && Object.values(grade.hsl).some(adjustment => adjustment.hue || adjustment.saturation || adjustment.lightness)) rgb = gradeHsl(rgb, grade.hsl);
  const names = ["red", "green", "blue"] as const;
  if (grade.curves) rgb = rgbMap(rgb, (v, c) => {
    const apply = (curve: GradeCurve | undefined, n: number) => curve?.some(([x, y]) => x !== y) ? sampleCurve(curve, n) : n;
    return apply(grade.curves?.[names[c]!], apply(grade.curves?.rgb, v));
  });
  if (cube && grade.lut) {
    const result = sampleCube(cube.shaper ? sampleCube(rgb, cube.shaper) : rgb, cube);
    rgb = rgbMap(rgb, (v, i) => mix(v, result[i]!, grade.lut!.strength ?? 1));
  }
  return rgbMap(rgb, (v, c) => mix(original[c]!, clamp(v), grade.strength ?? 1));
}

export function makeSoftwareGrade(grade: VideoGrade, cube?: CubeLut): { text: string; key: string } {
  const size = 33, last = size - 1;
  const lines = [`LUT_3D_SIZE ${size}`];
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    lines.push(softwareGradeColor([r / last, g / last, b / last], grade, cube).map(v => v.toFixed(7)).join(" "));
  }
  const text = lines.join("\n") + "\n";
  return { text, key: createHash("sha256").update(text).digest("hex").slice(0, 24) };
}
