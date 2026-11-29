// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Shader experimental para aplicar opacidade a uma superfície RGBA no libplacebo.
 * A entrada e a saída usam alfa não premultiplicado; a combinação ainda é externa.
 */
export function videoOpacityShader(opacity: number): string {
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    throw new RangeError("E_VIDEO_OPACITY: opacidade deve estar entre 0 e 1");
  }
  return `//!HOOK MAIN
//!BIND HOOKED
vec4 hook() {
    vec4 color = HOOKED_tex(HOOKED_pos);
    return vec4(color.rgb, color.a * ${opacity.toFixed(9)});
}
`;
}
