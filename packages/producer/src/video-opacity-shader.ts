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

/** Grafo experimental: fundo comprovadamente opaco, topo RGBA não premultiplicado.
 * Os rótulos são internos; o chamador fornece superfícies Vulkan sincronizadas.
 */
export function experimentalOpaqueVideoBlend(baseIsOpaque: boolean, opacity: number): { shader: string; graph: string } {
  if (baseIsOpaque !== true) throw new Error("E_VIDEO_BLEND_ALPHA: fundo deve ser comprovadamente opaco");
  const shader = videoOpacityShader(opacity);
  return { shader, graph: "[top]libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:custom_shader_path=opacity.hook[foreground];[base][foreground]libplacebo=inputs=2:format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none[out]" };
}
