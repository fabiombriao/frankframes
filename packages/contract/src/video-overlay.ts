// FrankFrames — proprietário. Ver LICENSE na raiz.
export const VIDEO_BLEND_MODES = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "difference", "exclusion", "hard-light", "soft-light"] as const;
export type VideoBlendMode = typeof VIDEO_BLEND_MODES[number];

/** Coordenadas normalizadas como [x, y, largura, altura]. */
export type OverlayRect = [number, number, number, number];
export interface VideoOverlay {
  rect: OverlayRect;
  opacity?: number;
  blend?: VideoBlendMode;
  /** Desvio padrão gaussiano em pixels da composição. */
  blur?: number;
  mask?: { shape: "rectangle" | "ellipse"; rect: OverlayRect; feather?: number; invert?: boolean };
}

function unit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function record(value: unknown, allowed: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key));
}

function validRect(value: unknown, mask: boolean): value is OverlayRect {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return false;
  const [x, y, width, height] = value;
  return width >= 0.001 && height >= 0.001 && (mask ? x >= 0 && y >= 0 && x + width <= 1 + 1e-9 && y + height <= 1 + 1e-9 :
    width <= 4 && height <= 4 && Math.abs(x) <= 4 && Math.abs(y) <= 4);
}

export function parseVideoOverlay(value: unknown): VideoOverlay | undefined {
  if (!record(value, ["rect", "opacity", "blend", "blur", "mask"]) || !validRect(value.rect, false) ||
    (value.opacity !== undefined && !unit(value.opacity)) ||
    (value.blur !== undefined && (typeof value.blur !== "number" || !Number.isFinite(value.blur) || value.blur < 0 || value.blur > 32)) ||
    (value.blend !== undefined && !(VIDEO_BLEND_MODES as readonly unknown[]).includes(value.blend))) return;
  if (value.mask !== undefined) {
    const mask = value.mask;
    if (!record(mask, ["shape", "rect", "feather", "invert"]) || (mask.shape !== "rectangle" && mask.shape !== "ellipse") || !validRect(mask.rect, true) ||
        (mask.feather !== undefined && !unit(mask.feather)) || (mask.invert !== undefined && typeof mask.invert !== "boolean")) return;
  }
  return value as unknown as VideoOverlay;
}

const percent = (n: number) => `${Number((n * 100).toFixed(8))}%`;

/** Máscara do preview em CSS. O shader final usa as mesmas transições lineares de alfa. */
export function videoOverlayStyle(overlay: VideoOverlay): string {
  const [x, y, width, height] = overlay.rect;
  const style = ["position:absolute", "inset:auto", `left:${percent(x)}`, `top:${percent(y)}`, `width:${percent(width)}`, `height:${percent(height)}`,
    `opacity:${overlay.opacity ?? 1}`, `mix-blend-mode:${overlay.blend ?? "normal"}`];
  const mask = overlay.mask;
  if (!mask) {
    if (overlay.blur) style.push("mask-image:linear-gradient(black, black)", "mask-origin:border-box", "mask-clip:border-box", "mask-repeat:no-repeat");
    return style.join(";");
  }
  const [l, t, w, h] = mask.rect;
  const feather = mask.feather ?? 0;
  const inverted = mask.invert === true;
  if (mask.shape === "ellipse") {
    const edge = percent(1 - feather);
    const inner = inverted ? "transparent" : "black", outer = inverted ? "black" : "transparent";
    style.push(`mask-image:radial-gradient(ellipse ${percent(w / 2)} ${percent(h / 2)} at ${percent(l + w / 2)} ${percent(t + h / 2)}, ${inner} ${edge}, ${outer} 100%)`, "mask-composite:add");
  } else {
    const axis = (direction: string, start: number, size: number) => {
      const ramp = size * feather / 2;
      return `linear-gradient(to ${direction}, transparent ${percent(start)}, black ${percent(start + ramp)}, black ${percent(start + size - ramp)}, transparent ${percent(start + size)})`;
    };
    style.push(`mask-image:${inverted ? "linear-gradient(black, black), " : ""}${axis("right", l, w)}, ${axis("bottom", t, h)}`,
      `mask-composite:${inverted ? "exclude, intersect" : "intersect"}`);
  }
  style.push("mask-origin:border-box", "mask-clip:border-box", "mask-size:100% 100%", "mask-position:0 0", "mask-repeat:no-repeat", "mask-mode:alpha");
  return style.join(";");
}
