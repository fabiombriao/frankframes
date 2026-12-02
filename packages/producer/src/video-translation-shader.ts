// FrankFrames — proprietário. Ver LICENSE na raiz.
const safeTranslation = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= 1_000_000;
/** Sonda isolada: desloca uma superfície do tamanho do quadro em pixels. */
export function experimentalVideoTranslationShader(x: number, y: number, opacity = 1): string {
  if (!safeTranslation(x) || !safeTranslation(y) || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new RangeError("E_VIDEO_TRANSLATION: deslocamento inválido");
  return `//!HOOK MAIN
//!BIND HOOKED
vec4 hook() {
    vec2 p = HOOKED_pos - vec2(${x.toFixed(9)}, ${y.toFixed(9)}) * HOOKED_pt;
    if (any(lessThan(p, vec2(0.0))) || any(greaterThanEqual(p, vec2(1.0)))) return vec4(0.0);
    vec4 color = HOOKED_tex(p);
    return vec4(color.rgb, color.a * ${opacity.toFixed(9)});
}
`;
}

/** Sequência local ao fluxo: o primeiro quadro processado usa startFrame. */
export function experimentalVideoTranslationSequenceShader(
  frames: ReadonlyArray<{ x: number; y: number; opacity: number }>, startFrame = 0,
): string {
  if (!frames.length || !Number.isSafeInteger(startFrame) || startFrame < 0 || startFrame >= frames.length ||
      frames.some(({ x, y, opacity }) => !safeTranslation(x) || !safeTranslation(y) || !Number.isFinite(opacity) || opacity < 0 || opacity > 1))
    throw new RangeError("E_VIDEO_TRANSLATION: sequência ou quadro inicial inválido");
  const bufferLength = Math.max(2, frames.length);
  const data = Buffer.alloc(bufferLength * 16);
  frames.forEach(({ x, y, opacity }, i) => {
    data.writeFloatLE(x, i * 16); data.writeFloatLE(y, i * 16 + 4); data.writeFloatLE(opacity, i * 16 + 8);
  });
  if (frames.length === 1) data.copy(data, 16, 0, 16);
  return `//!BUFFER translation_data
//!VAR vec4 values[${bufferLength}]
//!STORAGE
${data.toString("hex")}

//!HOOK MAIN
//!BIND HOOKED
//!BIND translation_data
vec4 hook() {
    vec4 value = values[clamp(frame - 1 + ${startFrame}, 0, ${frames.length - 1})];
    vec2 p = HOOKED_pos - value.xy * HOOKED_pt;
    if (any(lessThan(p, vec2(0.0))) || any(greaterThanEqual(p, vec2(1.0)))) return vec4(0.0);
    vec4 color = HOOKED_tex(p);
    return vec4(color.rgb, color.a * value.z);
}
`;
}
