// FrankFrames — proprietário. Ver LICENSE na raiz.
import { VIDEO_BLEND_MODES } from "@frankframes/contract";
import type { OverlayRect, VideoOverlay } from "@frankframes/contract";
import type { Viewport } from "@frankframes/engine";
import { rgbVulkan } from "./layered-vram.ts";

/** Geometria medida em cada quadro, inclusive enquanto o clipe está animado. */
export type CompositeFrame = VideoOverlay & { opacity: number };
const full: OverlayRect = [0, 0, 1, 1];

/** Duas superfícies RGBA entram na mesma passagem em VRAM. */
export function compositeVideoFilters(base: string, top: string, output: string, file: string, viewport: Viewport): string[] {
  const { width, height } = viewport;
  const pair = `${output}-textures`;
  return [
    `[${base}][${top}]libplacebo=inputs=2:w=${2 * width}:h=${height}:pos_x='idx*${width}':pos_y=0:pos_w=${width}:pos_h=${height}:${rgbVulkan},format=vulkan[${pair}]`,
    `[${pair}]libplacebo=w=${width}:h=${height}:fit_mode=fill:${rgbVulkan}:custom_shader_path=${file},format=vulkan[${output}]`,
  ];
}

/** O mapa por quadro só transporta parâmetros. O cálculo de cor e alfa fica no shader. */
export function videoCompositeShader(frames: readonly CompositeFrame[]): string {
  if (!frames.length) throw new RangeError("Sobreposição sem quadros.");
  const data = Buffer.alloc(frames.length * 48);
  frames.forEach(({ rect, opacity, blend, mask }, i) => {
    const values = [...rect, ...(mask?.rect ?? full), opacity, VIDEO_BLEND_MODES.indexOf(blend ?? "normal"),
      mask === undefined ? 0 : mask.shape === "rectangle" ? 1 : 2, (mask?.feather ?? 0) + (mask?.invert ? 2 : 0)];
    values.forEach((value, c) => data.writeFloatLE(value, i * 48 + c * 4));
  });
  return `//!BUFFER overlay_parameters
//!VAR vec4 settings[${frames.length * 3}]
//!STORAGE
${data.toString("hex")}

//!HOOK MAIN
//!BIND HOOKED
//!BIND overlay_parameters
//!WIDTH HOOKED.w 2 /
vec3 screen_color(vec3 b, vec3 s) { return b + s - b * s; }
vec3 hard_light(vec3 b, vec3 s) { return mix(screen_color(b, 2.0*s - 1.0), 2.0*b*s, lessThanEqual(s, vec3(0.5))); }
vec3 soft_light(vec3 b, vec3 s) {
    vec3 d = mix(sqrt(max(b, 0.0)), ((16.0*b-12.0)*b+4.0)*b, lessThanEqual(b, vec3(0.25)));
    return mix(b + (2.0*s-1.0)*(d-b), b - (1.0-2.0*s)*b*(1.0-b), lessThanEqual(s, vec3(0.5)));
}
vec3 blend_colors(vec3 b, vec3 s, int mode) {
    if (mode == 1) return b*s;
    if (mode == 2) return screen_color(b, s);
    if (mode == 3) return hard_light(s, b);
    if (mode == 4) return min(b, s);
    if (mode == 5) return max(b, s);
    if (mode == 6) return abs(b - s);
    if (mode == 7) return b + s - 2.0*b*s;
    if (mode == 8) return hard_light(b, s);
    if (mode == 9) return soft_light(b, s);
    return s;
}
float mask_coverage(vec2 p, vec4 region, int shape, float softness) {
    if (shape == 0) return 1.0;
    vec2 center = region.xy + region.zw * 0.5;
    vec2 normalized = abs(2.0*(p - center)/region.zw);
    float coverage;
    bool inverted = softness >= 2.0;
    float feather = softness - (inverted ? 2.0 : 0.0);
    if (shape == 1) {
        vec2 edges = feather > 0.0 ? clamp((vec2(1.0) - normalized) / feather, 0.0, 1.0) : vec2(lessThanEqual(normalized, vec2(1.0)));
        coverage = edges.x * edges.y;
    } else {
        float radius = length(normalized);
        coverage = feather > 0.0 ? clamp((1.0 - radius) / feather, 0.0, 1.0) : float(radius <= 1.0);
    }
    return inverted ? 1.0 - coverage : coverage;
}
vec4 hook() {
    // HOOKED_pos percorre a imagem emparelhada. O lado direito tem a fonte de cima.
    vec2 p = HOOKED_pos;
    int step_index = clamp(frame - 1, 0, ${frames.length - 1}) * 3;
    vec4 box = settings[step_index];
    vec4 mask = settings[step_index + 1];
    vec4 effect = settings[step_index + 2];
    vec4 bottom = HOOKED_tex(vec2(p.x * 0.5, p.y));
    if (effect.x <= 0.0) return bottom;
    vec2 local = (p - box.xy) / box.zw;
    if (any(lessThan(local, vec2(0.0))) || any(greaterThanEqual(local, vec2(1.0)))) return bottom;
    float coverage = mask_coverage(local, mask, int(effect.z), effect.w);
    if (coverage <= 0.0) return bottom;
    float texel = HOOKED_pt.x * 0.5;
    vec4 top = HOOKED_tex(vec2(clamp(0.5 + local.x * 0.5, 0.5 + texel, 1.0 - texel), local.y));
    float alpha_top = top.a * coverage * effect.x;
    vec3 top_color = mix(top.rgb, blend_colors(bottom.rgb, top.rgb, int(effect.y)), bottom.a);
    float alpha = alpha_top + (1.0-alpha_top)*bottom.a;
    vec3 color = (top_color * alpha_top + (1.0-alpha_top) * bottom.rgb * bottom.a) / max(alpha, 1e-6);
    return vec4(color, alpha);
}
`;
}
