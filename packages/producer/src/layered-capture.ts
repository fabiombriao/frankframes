// FrankFrames — proprietário. Ver LICENSE na raiz.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captureFramesInParallel, openSession, startServer } from "@frankframes/engine";
import type { GpuMode, Session, StaticServer, Viewport } from "@frankframes/engine";
import type { Fps, VideoOverlay } from "@frankframes/contract";

export interface VideoFrame {
  clipId: string;
  fit: "cover" | "fill";
  position: [number, number];
  zoom: number;
  fx: number;
  fy: number;
  filter: string;
  translation?: [number, number];
  overlay?: VideoOverlay;
}

export interface GlassRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  sigma: number;
  opacity: number;
}

export interface ProgressFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  fill: number;
  rgba: [number, number, number, number];
}

export interface PageFrame {
  video: VideoFrame;
  /** Fundo sólido e opacidade do primeiro vídeo, quando precisa de composição. */
  baseOpacity?: number;
  baseColor?: [number, number, number];
  baseBackground?: string;
  baseImages?: Array<{ index: number; url: string }>;
  videoLayers?: Array<{ video: VideoFrame; opacity: number }>;
  bottomVideo?: VideoFrame;
  glass: GlassRegion[];
  progress?: ProgressFrame;
  background?: string;
  signature?: string;
}

/** Serializada para o navegador, onde layout e motion já foram resolvidos pelo seek normal. */
export async function inspectFrame(sparse: boolean, allowTranslation = false): Promise<PageFrame | { error: string }> {
  const glass: GlassRegion[] = [];
  const fail = (error: string): { error: string } => ({ error });
  let video: VideoFrame | undefined;
  let bottomVideo: VideoFrame | undefined;
  const layers: Array<{ video: VideoFrame; opacity: number }> = [];
  const root = document.querySelector('[data-composition-id][data-root="true"]') ?? document.querySelector("[data-composition-id]");
  if (root === null || !(root instanceof HTMLElement)) return fail("a composição precisa de uma raiz HTML");
  if (allowTranslation) {
    for (let ancestor: HTMLElement | null = root; ancestor !== null; ancestor = ancestor.parentElement) {
      const rootStyle = getComputedStyle(ancestor);
      if (rootStyle.transform !== "none" || rootStyle.translate !== "none" || rootStyle.rotate !== "none" || rootStyle.scale !== "none")
        return fail("transformação da raiz ou ancestral incompatível");
    }
  }
  const stacked = root.hasAttribute("data-portrait-stack");
  const state = globalThis as typeof globalThis & {
    __ff: { settle: () => Promise<void> };
    __ffLayerProgress?: { element: HTMLElement; style: string; priority: string; opacity: number };
    __ffLayerBackground?: string;
    __ffBaseColor?: [number, number, number] | null;
    __ffBaseBackground?: string;
    __ffBaseImages?: Array<{ index: number; url: string }>;
    __ffBehindSolid?: { element: HTMLElement; signature: string; color: [number, number, number] };
  };
  if (state.__ffBaseColor === undefined) {
    let color: [number, number, number] = [255, 255, 255];
    let supported = true;
    let hasGradient = false;
    let backgroundLayers: string[] = [];
    let images: Array<{ index: number; url: string }> = [];
    for (const element of new Set([document.documentElement, document.body, root])) {
      const style = getComputedStyle(element);
      const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(style.backgroundColor);
      const staticGradient = style.backgroundImage !== "none" && style.backgroundImage.includes("gradient(") && !/\b(?:url|image|image-set|cross-fade|paint|element)\s*\(/i.test(style.backgroundImage);
      const imageMatch = /^url\("([^"\\]+)"\)$/.exec(style.backgroundImage);
      let imageUrl: string | undefined;
      if (imageMatch) {
        try { const url = new URL(imageMatch[1]!, document.baseURI); if (url.origin === location.origin && /^https?:$/.test(url.protocol) && /\.(?:jpe?g|png|webp)$/i.test(url.pathname)) imageUrl=url.href; } catch { /* ignora-erro: URL inválida não vira fundo de imagem */ }
      }
      const imageBacked = imageUrl !== undefined;
      if (!match || style.opacity !== "1" || style.filter !== "none" || style.backdropFilter !== "none" || style.boxShadow !== "none" || style.mixBlendMode !== "normal" || style.backgroundBlendMode.split(",").some(mode=>mode.trim()!=="normal") || style.backgroundAttachment.split(",").some(mode=>mode.trim()!=="scroll") || (style.backgroundImage !== "none" && !staticGradient && !imageBacked) || style.clipPath !== "none" || style.maskImage !== "none" ||
          [style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth].some(width=>width!=="0px") ||
          ["::before", "::after"].some(pseudo=>!["none", "normal"].includes(getComputedStyle(element,pseudo).content)) ||
          element.getAnimations().some(animation => animation.effect instanceof KeyframeEffect && animation.effect.getKeyframes().some(frame =>
            Object.keys(frame).some(key => key.startsWith("background") || ["opacity", "filter", "mixBlendMode"].includes(key))))) { supported = false; break; }
      const alpha = match[4] === undefined ? 1 : Number(match[4]);
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) { supported = false; break; }
      if (alpha > 0 || staticGradient || imageBacked) {
        const box = element.getBoundingClientRect();
        if (box.left > 0 || box.top > 0 || box.right < innerWidth || box.bottom < innerHeight || style.backgroundClip !== "border-box" ||
            [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius].some(radius=>radius!=="0px") ||
            ((staticGradient || imageBacked) && (Math.abs(box.left)>0.01 || Math.abs(box.top)>0.01 || Math.abs(box.width-innerWidth)>0.01 || Math.abs(box.height-innerHeight)>0.01 ||
              [style.paddingTop,style.paddingRight,style.paddingBottom,style.paddingLeft].some(width=>width!=="0px")))) { supported = false; break; }
      }
      color = color.map((channel, index) => channel * (1 - alpha) + Number(match[index + 1]) * alpha) as [number, number, number];
      if (alpha === 1) { backgroundLayers = []; images = []; hasGradient = false; }
      if (alpha > 0 || staticGradient || imageBacked) {
        const props=["background-color","background-image","background-size","background-position","background-repeat","background-origin","background-clip"];
        if (imageUrl) images.push({index:backgroundLayers.length,url:imageUrl});
        backgroundLayers.push(props.map(name=>`${name}:${name === "background-image" && imageUrl ? "none" : style.getPropertyValue(name)}`).join(";"));
      }
      if (staticGradient || imageBacked) hasGradient = true;
    }
    state.__ffBaseColor = supported ? color : null;
    if (supported && hasGradient) { state.__ffBaseBackground=JSON.stringify(backgroundLayers); state.__ffBaseImages=images; }
  }
  const panelHeight = innerHeight / (stacked ? 2 : 1);
  const visible = (style: CSSStyleDeclaration): boolean => style.display !== "none" && style.visibility === "visible";
  const noOutline = (style: CSSStyleDeclaration): boolean => style.outlineStyle === "none" || style.outlineWidth === "0px";
  let repaint = false;
  const elements = Array.from(document.querySelectorAll<HTMLImageElement>("[data-ff-media]")).map(media => ({ media, style: getComputedStyle(media) }));
  if (!stacked && elements.some(({ media }) => media.hasAttribute("data-video-overlay"))) {
    elements.sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0));
  }
  for (const { media, style } of elements) {
    if (!visible(style) || media.getClientRects().length === 0) continue;
    const clipId = media.getAttribute("data-ff-media")!;
    const box = media.getBoundingClientRect();
    const rawOverlay = media.getAttribute("data-video-overlay");
    let overlay: VideoOverlay | undefined;
    if (rawOverlay !== null) {
      if (stacked || !allowTranslation) return fail(`sobreposição de ${clipId} exige a rota CEF/Vulkan em quadro único`);
      try { overlay = JSON.parse(rawOverlay) as VideoOverlay; }
      catch { return fail(`dados da sobreposição de ${clipId} ilegíveis`); }
      if (!overlay || layers.length === 0) return fail(`a sobreposição de ${clipId} precisa estar acima de um vídeo de fundo`);
      if (box.width <= 0 || box.height <= 0) return fail(`a sobreposição de ${clipId} precisa ter tamanho positivo`);
    }
    let x = 0, y = 0;
    if (allowTranslation) {
      if (!/^(none|0(?:deg)?)$/.test(style.rotate) || !/^(none|1(?: 1)?)$/.test(style.scale)) return fail(`transformação incompatível no vídeo ${clipId}`);
      const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
      if (!matrix.is2D || matrix.a !== 1 || matrix.b !== 0 || matrix.c !== 0 || matrix.d !== 1)
        return fail(`transformação incompatível no vídeo ${clipId}`);
      x = matrix.e; y = matrix.f;
      if (style.translate !== "none") {
        const parts = style.translate.split(/\s+/);
        const length = (part: string, size: number): number => {
          const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|%)$/i.exec(part);
          return match ? Number(match[1]) * (match[2] === "%" ? size / 100 : 1) : NaN;
        };
        if (parts.length > 2) return fail(`transformação incompatível no vídeo ${clipId}`);
        x += length(parts[0]!, media.offsetWidth);
        y += parts[1] === undefined ? 0 : length(parts[1], media.offsetHeight);
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) return fail(`transformação incompatível no vídeo ${clipId}`);
      if (Math.abs(x) < 0.001) x = 0;
      if (Math.abs(y) < 0.001) y = 0;
      if (stacked && (x !== 0 || y !== 0)) return fail(`translação incompatível no retrato empilhado ${clipId}`);
    }
    if (layers.length === 0) {
      const behind = Array.from(root.children).filter(sibling => {
        if (sibling === media || !(sibling.compareDocumentPosition(media) & Node.DOCUMENT_POSITION_FOLLOWING) ||
            ["SCRIPT", "STYLE", "TEMPLATE", "AUDIO"].includes(sibling.tagName)) return false;
        if (sibling === state.__ffBehindSolid?.element) return true;
        const siblingStyle = getComputedStyle(sibling);
        return visible(siblingStyle) && !(siblingStyle.position !== "static" && Number(siblingStyle.zIndex) > 0);
      });
      if (behind.length) {
        const candidate = behind[0];
        if (behind.length !== 1 || !(candidate instanceof HTMLElement) || candidate.tagName !== "DIV" || candidate.children.length || candidate.textContent?.trim() ||
            candidate.hasAttribute("data-ff-start") || candidate.getAnimations().length || !state.__ffBaseColor)
          return fail(`a opacidade ou translação do vídeo de fundo ${clipId} não suporta elementos atrás do vídeo`);
        const bg = getComputedStyle(candidate), rect = candidate.getBoundingClientRect(), rootRect = root.getBoundingClientRect();
        const color = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(bg.backgroundColor);
        const alreadyHidden = state.__ffBehindSolid?.element === candidate;
        if (!color || bg.position !== "absolute" || !["auto", "0"].includes(bg.zIndex) || bg.opacity !== "1" ||
            (alreadyHidden ? candidate.style.getPropertyValue("visibility") !== "hidden" || candidate.style.getPropertyPriority("visibility") !== "important" : !visible(bg)) ||
            bg.backgroundImage !== "none" || bg.backgroundClip !== "border-box" || bg.filter !== "none" || bg.backdropFilter !== "none" || bg.boxShadow !== "none" || bg.mixBlendMode !== "normal" ||
            bg.transform !== "none" || bg.translate !== "none" || bg.rotate !== "none" || bg.scale !== "none" || bg.clipPath !== "none" || bg.maskImage !== "none" || !noOutline(bg) ||
            [bg.borderTopWidth,bg.borderRightWidth,bg.borderBottomWidth,bg.borderLeftWidth,bg.borderTopLeftRadius,bg.borderTopRightRadius,bg.borderBottomLeftRadius,bg.borderBottomRightRadius].some(value => value !== "0px") ||
            bg.transitionDuration.split(",").some(value => parseFloat(value) !== 0) ||
            ["::before", "::after"].some(pseudo => !["none", "normal"].includes(getComputedStyle(candidate, pseudo).content)) ||
            [rect.left,rect.top,rect.width-innerWidth,rect.height-innerHeight,rootRect.left,rootRect.top,rootRect.width-innerWidth,rootRect.height-innerHeight].some(value => Math.abs(value) > 0.01))
          return fail(`a opacidade ou translação do vídeo de fundo ${clipId} não suporta elementos atrás do vídeo`);
        const solid: [number, number, number] = [Number(color[1]),Number(color[2]),Number(color[3])];
        const signature = JSON.stringify([solid,rect.left,rect.top,rect.width,rect.height]);
        if (state.__ffBehindSolid && (state.__ffBehindSolid.element !== candidate || state.__ffBehindSolid.signature !== signature))
          return fail(`o elemento atrás do vídeo ${clipId} mudou durante a captura`);
        if (!alreadyHidden) {
          if (!sparse) return fail(`o fundo atrás do vídeo ${clipId} não suporta scripts ou eventos que possam observar a alteração`);
          const hasAttributeSelector = (rules: CSSRuleList): boolean => Array.from(rules).some(rule => {
            if ("selectorText" in rule && typeof rule.selectorText === "string" && rule.selectorText.includes("[")) return true;
            if (rule instanceof CSSImportRule) {
              if (!rule.styleSheet) throw new Error("folha CSS importada indisponível");
              if (hasAttributeSelector(rule.styleSheet.cssRules)) return true;
            }
            return "cssRules" in rule && hasAttributeSelector((rule as CSSGroupingRule).cssRules);
          });
          try {
            if ([...Array.from(document.styleSheets), ...document.adoptedStyleSheets].some(sheet => hasAttributeSelector(sheet.cssRules)))
              return fail(`o fundo atrás do vídeo ${clipId} não suporta seletores CSS por atributo`);
          } catch {
            return fail(`não foi possível verificar os seletores CSS do fundo atrás do vídeo ${clipId}`);
          }
          state.__ffBehindSolid = { element: candidate, signature, color: solid };
          candidate.style.setProperty("visibility", "hidden", "important");
          state.__ffBaseColor = solid;
          delete state.__ffBaseBackground;
          delete state.__ffBaseImages;
          repaint = true;
        }
      } else if (state.__ffBehindSolid) return fail(`o elemento atrás do vídeo ${clipId} mudou durante a captura`);
    }
    const bottom = stacked && Math.abs(box.top - panelHeight) < 0.01;
    if (!overlay && (Math.abs(box.left - x) + Math.abs(box.top - y - (bottom ? panelHeight : 0)) +
        Math.abs(box.width - innerWidth) + Math.abs(box.height - panelHeight) > 0.01)) {
      return fail(`o vídeo ${clipId} precisa preencher o quadro`);
    }
    const previous = bottom ? bottomVideo : video;
    if (previous !== undefined && (stacked || (!overlay && layers.length >= 2))) return fail(`vídeos simultâneos: ${previous.clipId} e ${clipId}`);
    const objectFit = style.objectFit;
    const position = /^(\d+(?:\.\d+)?)% (\d+(?:\.\d+)?)%$/.exec(style.objectPosition);
    if ((objectFit !== "cover" && objectFit !== "fill") || position === null) {
      return fail(`enquadramento de ${clipId}: use object-fit cover ou fill e object-position em porcentagem`);
    }
    if (previous === undefined && style.opacity !== "1" && (!allowTranslation || stacked || state.__ffBaseColor === null))
      return fail(`a opacidade do vídeo de fundo ${clipId} exige CEF/Vulkan e fundo estático compatível`);
    if (style.clipPath !== "none" ||
        (overlay?.mask === undefined && !overlay?.blur && style.maskImage !== "none") || style.mixBlendMode !== (overlay?.blend ?? "normal") || style.backdropFilter !== "none" ||
        (!allowTranslation && (style.transform !== "none" || style.rotate !== "none" ||
        style.scale !== "none" || style.translate !== "none")) ||
        [style.borderTopWidth, style.borderBottomWidth, style.borderLeftWidth, style.borderRightWidth,
          style.paddingTop, style.paddingBottom, style.paddingLeft, style.paddingRight,
          style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius,
          style.borderBottomRightRadius].some((value) => value !== "0px")) {
      return fail(`o vídeo ${clipId} tem transformação, borda ou efeito visual incompatível com o modo por camadas`);
    }
    if (media.parentElement !== root ||
        (!overlay && style.zIndex !== "auto" && Number(style.zIndex) !== 0 && !(bottom && Number(style.zIndex) === 1))) {
      return fail(`o vídeo ${clipId} precisa estar no fundo, diretamente na raiz e sem z-index próprio`);
    }
    const number = (prop: string, initial: number): number => Number(style.getPropertyValue(prop) || initial);
    const definition: VideoFrame = {
      clipId, fit: objectFit, position: [Number(position[1]) / 100, Number(position[2]) / 100],
      ...(allowTranslation && !overlay && (x !== 0 || y !== 0) ? { translation: [x, y] as [number, number] } : {}),
      ...(overlay ? { overlay: { ...overlay, rect: [box.left / innerWidth, box.top / innerHeight, box.width / innerWidth, box.height / innerHeight] } } : {}),
      zoom: number("--ff-zoom", 1), fx: number("--ff-fx", 0.5), fy: number("--ff-fy", 0.5), filter: style.filter,
    };
    if (bottom) bottomVideo = definition;
    else {
      layers.push({ video: definition, opacity: Number(style.opacity) });
      if (video === undefined) video = definition;
    }
  }
  if (video === undefined) return fail("o modo por camadas precisa de um vídeo de fundo em cada frame");
  if (stacked && bottomVideo === undefined) return fail("o retrato empilhado precisa de dois painéis por quadro");
  if (stacked && innerHeight % 2 !== 0) return fail("o retrato empilhado exige altura par");
  const baseOpacity = layers[0]?.opacity ?? 1;
  if ((baseOpacity !== 1 || video.translation !== undefined) && !state.__ffBaseColor)
    return fail("opacidade ou translação do vídeo de fundo exige fundo estático compatível");
  const videos = { video, ...(bottomVideo === undefined ? {} : { bottomVideo }), ...(layers.length > 1 ? { videoLayers: layers } : {}),
    ...(baseOpacity !== 1 ? { baseOpacity } : {}),
    ...((baseOpacity !== 1 || video.translation !== undefined) && state.__ffBaseBackground ? { baseBackground: state.__ffBaseBackground } : {}),
    ...((baseOpacity !== 1 || video.translation !== undefined) && state.__ffBaseImages?.length ? { baseImages: state.__ffBaseImages } : {}),
    ...((baseOpacity !== 1 || video.translation !== undefined) && state.__ffBaseColor ? { baseColor: state.__ffBaseColor } : {}) };
  if (sparse && state.__ffLayerBackground === undefined) {
    const candidate = Array.from(root.children).find((element) =>
      !element.hasAttribute("data-ff-media") && !["VIDEO", "AUDIO", "SCRIPT", "STYLE", "TEMPLATE"].includes(element.tagName),
    );
    if (candidate instanceof HTMLElement && candidate.childElementCount === 0 && candidate.textContent?.trim() === "") {
      const style = getComputedStyle(candidate);
      const box = candidate.getBoundingClientRect();
      if (candidate.getAnimations().length === 0 && !candidate.hasAttribute("data-ff-start") &&
          visible(style) && style.position === "absolute" && (style.zIndex === "auto" || style.zIndex === "0") &&
          style.backgroundImage.includes("gradient(") && !style.backgroundImage.includes("url(") &&
          style.filter === "none" && style.backdropFilter === "none" && style.mixBlendMode === "normal" &&
          style.transform === "none" && style.boxShadow === "none" && style.clipPath === "none" && style.maskImage === "none" &&
          noOutline(style) &&
          [style.borderTopWidth, style.borderBottomWidth, style.borderLeftWidth, style.borderRightWidth,
            style.borderTopLeftRadius, style.borderTopRightRadius,
            style.borderBottomLeftRadius, style.borderBottomRightRadius].every((value) => value === "0px") &&
          ["::before", "::after"].every((pseudo) => ["none", "normal"].includes(getComputedStyle(candidate, pseudo).content)) &&
          box.x === 0 && box.y === 0 && box.width === innerWidth && box.height === innerHeight) {
        const props = ["background-image", "background-color", "background-size", "background-position",
          "background-repeat", "background-origin", "background-clip", "opacity"];
        state.__ffLayerBackground = props.map((name) => `${name}:${style.getPropertyValue(name)}`).join(";");
        candidate.style.setProperty("opacity", "0", "important");
        repaint = true;
      }
    }
    state.__ffLayerBackground ??= "";
  }

  for (const element of Array.from(document.body.querySelectorAll("*"))) {
    const style = getComputedStyle(element);
    if (!visible(style) || style.backdropFilter === "none" || element.getClientRects().length === 0) continue;
    const blur = /^blur\(([\d.]+)px\)$/.exec(style.backdropFilter);
    const radius = /^([\d.]+)px$/.exec(style.borderTopLeftRadius);
    if (blur === null || radius === null ||
        [style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius].some((value) => value !== radius[0])) {
      return fail("use backdrop-filter: blur(px) e border-radius uniforme nos elementos de vidro");
    }
    let opacity = Number(style.opacity);
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
      opacity *= Number(getComputedStyle(parent).opacity);
    }
    const box = element.getBoundingClientRect();
    if (opacity === 0 || box.width === 0 || box.height === 0) continue;
    const scale = box.width / (element instanceof HTMLElement ? element.offsetWidth || box.width : box.width);
    glass.push({
      x: box.x, y: box.y, width: box.width, height: box.height,
      sigma: Number(blur[1]), radius: Number(radius[1]) * scale, opacity,
    });
  }

  const scopes = [document.documentElement, document.body, root];
  for (const root of scopes) {
    if (root.style.getPropertyValue("background") !== "none" || root.style.getPropertyPriority("background") !== "important") {
      root.style.setProperty("background", "none", "important");
      repaint = true;
    }
  }
  const background = state.__ffLayerBackground;
  const backgroundProperty = background ? { background } : {};
  if (!sparse || document.querySelector("img:not([data-ff-media]), canvas, iframe, object, embed, svg animate, svg animateTransform")) {
    if (repaint) await state.__ff.settle();
    return { ...videos, glass, ...backgroundProperty };
  }
  const animations = document.getAnimations();
  // Uma barra CSS simples pode mudar em todo frame sem invalidar o PNG que contém o restante do HTML.
  let progress: ProgressFrame | undefined;
  const separate = (animation: Animation): ProgressFrame | undefined => {
    const effect = animation.effect;
    if (!(animation instanceof CSSAnimation) || !(effect instanceof KeyframeEffect) || !(effect.target instanceof HTMLElement)) return;
    const fill = effect.target;
    const track = fill.parentElement;
    if (effect.pseudoElement || !track || fill.textContent !== "" || fill.childElementCount > 0 ||
        track.childElementCount !== 1 || track.textContent !== "" ||
        fill.getAnimations().length !== 1 || track.getAnimations().length !== 0 ||
        !effect.getKeyframes().some((frame) => "width" in frame) ||
        effect.getKeyframes().some((frame) => Object.keys(frame).some((name) =>
          !["width", "offset", "computedOffset", "easing", "composite"].includes(name)))) return;
    const style = getComputedStyle(fill);
    const parent = getComputedStyle(track);
    const bg = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(style.backgroundColor);
    const radius = /^(\d+(?:\.\d+)?)px$/.exec(parent.borderTopLeftRadius);
    const bounds = track.getBoundingClientRect();
    const box = fill.getBoundingClientRect();
    if (!bg || !radius || parent.overflowX !== "hidden" || parent.overflowY !== "hidden" ||
        style.backgroundImage !== "none" || style.borderTopWidth !== "0px" || style.borderBottomWidth !== "0px" ||
        style.borderLeftWidth !== "0px" || style.borderRightWidth !== "0px" ||
        style.boxShadow !== "none" || style.transform !== "none" || style.filter !== "none" ||
        style.mixBlendMode !== "normal" || parent.opacity !== "1" || !visible(style) || !visible(parent) ||
        !["none", "normal"].includes(getComputedStyle(fill, "::before").content) ||
        !["none", "normal"].includes(getComputedStyle(fill, "::after").content) ||
        bounds.height <= 0 || bounds.height > 32 || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) ||
        box.x !== bounds.x || box.y !== bounds.y || box.height !== bounds.height || box.width > bounds.width ||
        [parent.borderTopRightRadius, parent.borderBottomLeftRadius, parent.borderBottomRightRadius].some((value) => value !== radius[0])) return;
    // Se algum elemento posterior cruza a barra, deixe o Chrome preservar a ordem de pintura.
    for (const other of Array.from(document.body.querySelectorAll("*"))) {
      if (track.contains(other) || other.hasAttribute("data-ff-media") ||
          !(track.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      const otherStyle = getComputedStyle(other);
      if (!visible(otherStyle)) continue;
      const rect = other.getBoundingClientRect();
      if (rect.left >= bounds.right || rect.right <= bounds.left || rect.top >= bounds.bottom || rect.bottom <= bounds.top) continue;
      const transparentContainer = /^(DIV|SECTION|SPAN|MAIN)$/.test(other.tagName) &&
        otherStyle.backgroundColor === "rgba(0, 0, 0, 0)" && otherStyle.backgroundImage === "none" &&
        otherStyle.boxShadow === "none" && otherStyle.filter === "none" && otherStyle.backdropFilter === "none" &&
        noOutline(otherStyle) &&
        [otherStyle.borderTopWidth, otherStyle.borderBottomWidth, otherStyle.borderLeftWidth, otherStyle.borderRightWidth]
          .every((value) => value === "0px") &&
        !Array.from(other.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) &&
        ["::before", "::after"].every((pseudo) => ["none", "normal"].includes(getComputedStyle(other, pseudo).content));
      if (!transparentContainer) return;
    }
    return {
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      radius: Number(radius[1]), fill: box.width,
      rgba: [Number(bg[1]), Number(bg[2]), Number(bg[3]), Number(bg[4] ?? 1) * 255],
    };
  };
  const progressAnimations = animations.flatMap((animation) => {
    const sample = separate(animation);
    return sample === undefined ? [] : [{ animation, sample }];
  });
  const separated = progressAnimations.length === 1 ? progressAnimations[0] : undefined;
  const target = separated === undefined ? undefined : (separated.animation.effect as KeyframeEffect).target as HTMLElement;
  if (state.__ffLayerProgress && state.__ffLayerProgress.element !== target) {
    const { element, style, priority } = state.__ffLayerProgress;
    if (style === "") element.style.removeProperty("opacity");
    else element.style.setProperty("opacity", style, priority);
    delete state.__ffLayerProgress;
    repaint = true;
  }
  if (target && separated) {
    if (!state.__ffLayerProgress) {
      state.__ffLayerProgress = {
        element: target, style: target.style.opacity, priority: target.style.getPropertyPriority("opacity"),
        opacity: Number(getComputedStyle(target).opacity),
      };
      target.style.setProperty("opacity", "0", "important");
      repaint = true;
    }
    separated.sample.rgba[3] *= state.__ffLayerProgress.opacity;
    progress = separated.sample;
  }
  if (repaint) await state.__ff.settle();
  const signature = [];
  signature.push([String(progress !== undefined)]);
  for (const animation of animations) {
    if (animation === separated?.animation) continue;
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect) || effect.target === null || effect.target.hasAttribute("data-ff-media")) continue;
    const style = getComputedStyle(effect.target, effect.pseudoElement);
    if (!visible(style)) continue;
    const props = new Set(effect.getKeyframes().flatMap((frame) => Object.keys(frame)));
    props.delete("offset");
    props.delete("computedOffset");
    props.delete("easing");
    props.delete("composite");
    signature.push([...props].map((prop) => style.getPropertyValue(prop.replace(/[A-Z]/g, (char) => "-" + char.toLowerCase()))));
  }
  for (const element of Array.from(document.querySelectorAll("[data-ff-start]:not(video, [data-ff-media])"))) {
    signature.push([getComputedStyle(element).visibility]);
  }
  return { ...videos, glass, ...backgroundProperty, ...(progress === undefined ? {} : { progress }), signature: JSON.stringify(signature) };
}

export class LayeredError extends Error {
  constructor(message: string) {
    super(`${message} (renderize sem --layered para usar a captura integral)`);
  }
}

export interface LayeredCapture {
  frames: PageFrame[];
  hashes: Map<number, string>;
  background: boolean;
  rgbFrames: ReadonlySet<number>;
}

export function layerName(frame: number): string {
  return `layer-${String(frame).padStart(6, "0")}.png`;
}

export async function captureLayers(options: {
  server: StaticServer;
  url: string;
  viewport: Viewport;
  fps: Fps;
  total: number;
  workers: number;
  gpu: GpuMode;
  sparse: boolean;
  directory: string;
  signal?: AbortSignal;
  onScan?: (scanned: number) => void;
}): Promise<LayeredCapture> {
  const frames: PageFrame[] = Array.from({ length: options.total });
  const rgbFrames = new Set<number>();
  const previous = new WeakMap<Session, { frame: number; signature: string | undefined }>();
  const inspect = `(${inspectFrame.toString()})(${options.sparse})`;
  const interval = Math.max(60, Math.ceil(options.total / 10));
  let scanned = 0;
  const hashes = await captureFramesInParallel({
    url: options.url,
    viewport: options.viewport,
    fps: options.fps,
    frames: [...Array(options.total).keys()],
    workers: options.workers,
    batchSize: Math.ceil(options.total / Math.max(1, options.workers)),
    gpu: options.gpu,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    transparent: true,
    serverFailures: options.server.failures,
    shouldCapture: async (frame, session) => {
      options.signal?.throwIfAborted();
      const state = await session.evaluate<PageFrame | { error: string }>(inspect);
      if ("error" in state) throw new LayeredError(`frame ${frame}: ${state.error}`);
      frames[frame] = state;
      scanned += 1;
      if (scanned < options.total && scanned % interval === 0) options.onScan?.(scanned);
      const last = previous.get(session);
      previous.set(session, { frame, signature: state.signature });
      return state.signature === undefined || last?.frame !== frame - 1 || last.signature !== state.signature;
    },
    onFrame: (frame, png) => {
      // O Chrome usa PNG truecolor (tipo IHDR 2) quando a captura é inteiramente opaca.
      if (png[25] === 2) rgbFrames.add(frame);
      return writeFile(join(options.directory, layerName(frame)), png);
    },
  });
  const backgrounds = new Set(frames.map(({ background }) => background));
  if (backgrounds.size > 1) throw new LayeredError("o gradiente de fundo precisa ter o mesmo estilo em todos os workers");
  const background = frames[0]?.background;
  if (background !== undefined) {
    const page = "<!doctype html><style>html,body{margin:0;background:transparent}" +
      `#background{position:fixed;inset:0;${background}}</style><div id="background"></div>`;
    options.signal?.throwIfAborted();
    const server = await startServer(options.directory, { page: { path: "background.html", html: page }, fontsRoot: null });
    try {
      const session = await openSession({ url: `${server.url}background.html`, viewport: options.viewport, gpu: options.gpu, transparent: true, ...(options.signal !== undefined ? { signal: options.signal } : {}) });
      try {
        await session.seekFrame(0, options.fps);
        const { png } = await session.capture();
        await writeFile(join(options.directory, "background.png"), png);
      } finally {
        await session.close();
      }
    } finally {
      await server.close();
    }
  }
  return { frames, hashes, background: background !== undefined, rgbFrames };
}
