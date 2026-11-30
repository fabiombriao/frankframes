// FrankFrames — proprietário. Ver LICENSE na raiz.
export const GRADE_HUES = ["red", "yellow", "green", "cyan", "blue", "magenta"] as const;
export const GRADE_TONES = ["shadows", "midtones", "highlights"] as const;
export const GRADE_CHANNELS = ["rgb", "red", "green", "blue"] as const;

export type GradeColor = [number, number, number];
export type GradeCurve = Array<[number, number]>;

export interface VideoGrade {
  exposure?: number;
  contrast?: number;
  saturation?: number;
  temperature?: number;
  tint?: number;
  strength?: number;
  hsl?: Partial<Record<typeof GRADE_HUES[number], { hue?: number; saturation?: number; lightness?: number }>>;
  wheels?: Partial<Record<typeof GRADE_TONES[number], GradeColor>>;
  curves?: Partial<Record<typeof GRADE_CHANNELS[number], GradeCurve>>;
  lut?: { src: string; strength?: number };
}

const ranges = {
  exposure: [-3, 3], contrast: [-1, 1], saturation: [-1, 1],
  temperature: [-1, 1], tint: [-1, 1], strength: [0, 1],
} as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function validCurve(value: unknown): value is GradeCurve {
  return Array.isArray(value) && value.length >= 2 && value.length <= 16 && value.every((p, i) =>
    Array.isArray(p) && p.length === 2 && numberIn(p[0], 0, 1) && numberIn(p[1], 0, 1) &&
    (i === 0 ? p[0] === 0 : p[0] - value[i - 1][0] >= 0.00001)) && value.at(-1)?.[0] === 1;
}

/** Valida o formato autoral antes de gerar código numérico para o compositor. */
export function parseVideoGrade(value: unknown): VideoGrade | undefined {
  if (!record(value) || Object.keys(value).some(key => !Object.hasOwn(ranges, key) && !["hsl", "wheels", "curves", "lut"].includes(key))) return;
  for (const [key, range] of Object.entries(ranges)) {
    if (Object.hasOwn(value, key) && !numberIn(value[key], range[0], range[1])) return;
  }
  if (value.hsl !== undefined && (!record(value.hsl) || Object.entries(value.hsl).some(([key, p]) =>
    !(GRADE_HUES as readonly string[]).includes(key) || !record(p) || Object.entries(p).some(([name, n]) =>
      name === "hue" ? !numberIn(n, -180, 180) : !["saturation", "lightness"].includes(name) || !numberIn(n, -1, 1))))) return;
  if (value.wheels !== undefined && (!record(value.wheels) || Object.entries(value.wheels).some(([key, rgb]) =>
    !(GRADE_TONES as readonly string[]).includes(key) || !Array.isArray(rgb) || rgb.length !== 3 || rgb.some(n => !numberIn(n, -1, 1))))) return;
  if (value.curves !== undefined && (!record(value.curves) || Object.entries(value.curves).some(([key, points]) =>
    !(GRADE_CHANNELS as readonly string[]).includes(key) || !validCurve(points)))) return;
  if (value.lut !== undefined) {
    const lut = value.lut;
    if (!record(lut) || Object.keys(lut).some(key => key !== "src" && key !== "strength") ||
      typeof lut.src !== "string" || lut.src.length > 512 || !/\.cube$/i.test(lut.src) || /[\\:\x00-\x1f]/.test(lut.src) ||
      lut.src.split("/").some(part => part === "" || part.startsWith(".") || part.trim() !== part) ||
      (lut.strength !== undefined && !numberIn(lut.strength, 0, 1))) return;
  }
  return value as VideoGrade;
}

export function videoGradeActive(grade: VideoGrade): boolean {
  return (grade.strength ?? 1) > 0 && (Object.keys(ranges).some(key => key !== "strength" && grade[key as keyof typeof ranges]) ||
    Object.values(grade.hsl ?? {}).some(value => value.hue || value.saturation || value.lightness) ||
    Object.values(grade.wheels ?? {}).some(rgb => rgb.some(Boolean)) ||
    Object.values(grade.curves ?? {}).some(curve => curve.some(([x, y]) => x !== y)) ||
    (grade.lut !== undefined && (grade.lut.strength ?? 1) > 0));
}
