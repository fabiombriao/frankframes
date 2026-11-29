// FrankFrames — proprietário. Ver LICENSE na raiz.
/** Sonda isolada, serializada no navegador após cada seek; não alimenta o render. */
export function sampleTranslatedVideoImages(): Array<{ clipId: string; x: number; y: number }> {
  const root = document.querySelector('[data-composition-id][data-root="true"]');
  if (!(root instanceof HTMLElement)) throw new Error("raiz ausente");
  const rootStyle = getComputedStyle(root);
  if (rootStyle.transform !== "none" || rootStyle.translate !== "none" || rootStyle.rotate !== "none" || rootStyle.scale !== "none")
    throw new Error("transformação da raiz incompatível");
  return Array.from(document.querySelectorAll<HTMLImageElement>("img[data-ff-media]")).flatMap((image) => {
    const style = getComputedStyle(image);
    if (style.display === "none" || style.visibility !== "visible" || image.getClientRects().length === 0) return [];
    if (image.parentElement !== root || style.position !== "absolute" || style.rotate !== "none" || style.scale !== "none")
      throw new Error("transformação ou posicionamento incompatível");
    const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
    if (!matrix.is2D || matrix.a !== 1 || matrix.b !== 0 || matrix.c !== 0 || matrix.d !== 1)
      throw new Error("transformação incompatível: apenas translação 2D");
    let x = matrix.e, y = matrix.f;
    if (style.translate !== "none") {
      const parts = style.translate.split(/\s+/);
      const length = (part: string, size: number): number => {
        const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%)$/.exec(part);
        if (!match) throw new Error("transformação translate incompatível");
        return Number(match[1]) * (match[2] === "%" ? size / 100 : 1);
      };
      if (parts.length > 2) throw new Error("transformação translate 3D incompatível");
      x += length(parts[0]!, image.offsetWidth);
      y += parts[1] === undefined ? 0 : length(parts[1], image.offsetHeight);
    }
    const box = image.getBoundingClientRect();
    if (![x, y, box.left, box.top, box.width, box.height].every(Number.isFinite) ||
        Math.abs(box.left - x) + Math.abs(box.top - y) + Math.abs(box.width - innerWidth) + Math.abs(box.height - innerHeight) > .01)
      throw new Error("geometria incompatível: vídeo precisa preencher o quadro antes da translação");
    return [{ clipId: image.getAttribute("data-ff-media")!, x, y }];
  });
}
