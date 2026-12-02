// FrankFrames — proprietário. Ver LICENSE na raiz.
import { parse } from "parse5";
import { generate as generateCss, lexer as cssLexer, parse as parseCss } from "css-tree";
import { migrateVolumeKeyframes } from "./keyframes-edit.ts";
import { ATTRS, clipSourceTimeAt, clipTimelineTimeAt, findRoot, listPresets, loadComposition, MIN_DURATION_SECONDS, parseMotionValue, parseSpeedCurve } from "@frankframes/contract";
import type { Composition, ResolvedClip } from "@frankframes/contract";
import { HTML_NAMESPACE, TEXT_FORMAT_ATTR, TextFormatError, patchTextRuns, readTextFormats, rebaseTextRuns, validateTextRunBounds } from "./text-format.ts";
import type { TextFormatEdit, TextRun } from "./text-format.ts";
import { curveFrameWindow, visualSpeedCurve } from "./video-timing.ts";
import { PORTRAIT_PANELS } from "./face-tracks.ts";

interface P5Location {
  startOffset: number;
  endOffset: number;
  startTag?: { startOffset: number; endOffset: number };
  endTag?: { startOffset: number; endOffset: number };
  attrs?: Record<string, { startOffset: number; endOffset: number }>;
}

interface P5Node {
  nodeName: string;
  value?: string;
  namespaceURI?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: P5Node[];
  content?: { childNodes: P5Node[] };
  sourceCodeLocation?: P5Location | null;
}

export interface ClipTextPart {
  index: number;
  tag: string;
  text: string;
  formatUnsupported?: true;
  runs?: TextRun[];
}

export interface ClipPatch {
  clipId: string;
  /** `null` remove o atributo. */
  attributes?: Record<string, string | null>;
  /** Substitui o texto do elemento — só quando ele tem um único nó de texto. */
  text?: string;
  /** Edita nós de texto sem substituir os elementos que os contêm. */
  textParts?: Array<{ index: number; original: string; text: string }>;
  textFormat?: TextFormatEdit[];
  /**
   * Atributos escritos entre aspas simples (JSON legível: `data-keyframes='[{"time":1}]'`). O valor
   * guarda `"` sem escape; só `&` e `'` viram entidade.
   */
  singleQuoted?: string[];
}

/** Códigos das edições do Studio (`applyEdits`, split, trim, copy, keyframes, legendas): entram no `docs/reference/diagnostics.md`. */
export const EDIT_ERROR_CODES = [
  "E_BACKGROUND_UNSUPPORTED",
  "E_LAYER_COPY_UNSUPPORTED",
  "E_CLIP_NOT_FOUND",
  "E_AMBIGUOUS_CLIP",
  "E_TEXT_NOT_EDITABLE",
  "E_TEXT_FORMAT",
  "E_ATTRIBUTE_INVALID",
  "E_SPLIT_UNSUPPORTED",
  "E_SPLIT_OUT_OF_RANGE",
  "E_DELETE_UNSUPPORTED",
  "E_TRIM_OUT_OF_RANGE",
  "E_TRIM_UNSUPPORTED",
  "E_COPY_UNSUPPORTED",
  "E_COPY_OUT_OF_RANGE",
  "E_EXTRACT_AUDIO_UNSUPPORTED",
  "E_MEDIA_REVERSE_INVALID",
  "E_MEDIA_SPEED_CURVE_INVALID",
  "E_MULTICAM_RANGE",
  "E_TRANSITION_GAP",
  "E_KEYFRAME_NOT_FOUND",
  "E_KEYFRAME_EXISTS",
  "E_KEYFRAME_PROP",
  "E_KEYFRAME_OUT_OF_RANGE",
  "E_CAPTIONS_LEGACY",
  "E_CAPTIONS_CUE_NOT_FOUND",
  "E_CAPTION_WORD_OUTSIDE",
] as const;
export type EditCode = (typeof EDIT_ERROR_CODES)[number];

export class EditError extends Error {
  readonly code: EditCode;
  readonly hint?: string;

  constructor(code: EditError["code"], message: string, hint?: string) {
    super(message);
    this.name = "EditError";
    this.code = code;
    if (hint !== undefined) this.hint = hint;
  }
}

function attr(node: P5Node, name: string): string | undefined {
  for (const item of node.attrs ?? []) if (item.name === name) return item.value;
  return undefined;
}

function* walk(nodes: P5Node[] | undefined): Generator<P5Node> {
  for (const node of nodes ?? []) {
    yield node;
    yield* walk(node.content?.childNodes);
    yield* walk(node.childNodes);
  }
}

function findClips(document: P5Node, clipId: string): P5Node[] {
  const found: P5Node[] = [];
  for (const node of walk(document.childNodes)) {
    if (node.nodeName === "#text") continue;
    if (attr(node, "data-clip-id") === clipId || attr(node, "data-composition-id") === clipId) found.push(node);
  }
  return found;
}

const ATTRIBUTE_NAME = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/;

interface Replacement {
  start: number;
  end: number;
  text: string;
}

/** Aplica trocas de trás para frente para não deslocar as posições seguintes. */
function applyReplacements(source: string, replacements: Replacement[]): string {
  const ordered = [...replacements].sort((a, b) => b.start - a.start);
  let result = source;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const replacement of ordered) {
    if (replacement.end > lastStart) throw new EditError("E_AMBIGUOUS_CLIP", "duas edições sobrepostas no mesmo elemento");
    result = result.slice(0, replacement.start) + replacement.text + result.slice(replacement.end);
    lastStart = replacement.start;
  }
  return result;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const NON_VISUAL_TEXT = new Set([
  "script", "style", "template", "noscript", "title", "textarea",
  "iframe", "xmp", "noembed", "noframes", "plaintext", "audio", "video", "canvas",
]);
type TextRange = Pick<ClipTextPart, "tag" | "text"> & Pick<Replacement, "start" | "end"> & { owner: P5Node; localIndex: number };

function presentTextParts(ranges: Generator<TextRange>): ClipTextPart[] {
  const formats = new Map<P5Node, Map<number, TextRun[]>>();
  return Array.from(ranges, ({ tag, text, owner, localIndex }, index) => {
    if (owner.namespaceURI !== HTML_NAMESPACE) return { index, tag, text, formatUnsupported: true };
    const raw = attr(owner, TEXT_FORMAT_ATTR);
    if (raw === undefined) return { index, tag, text };
    let parsed = formats.get(owner);
    if (!parsed) {
      parsed = readTextFormats(raw);
      formats.set(owner, parsed);
    }
    const runs = parsed.get(localIndex);
    return { index, tag, text, ...(runs?.length && { runs }) };
  });
}

function* clipTextRanges(node: P5Node, descendants = true): Generator<TextRange> {
  if (NON_VISUAL_TEXT.has(node.nodeName)) return;
  const children = node.childNodes ?? [];
  const location = node.sourceCodeLocation;
  if (children.length === 0 && location?.startTag && location.endTag) {
    yield { tag: node.nodeName, text: "", start: location.startTag.endOffset, end: location.endTag.startOffset, owner: node, localIndex: 0 };
    return;
  }
  let localIndex = 0;
  for (const child of children) {
    if (child.nodeName === "#text") {
      const range = child.sourceCodeLocation;
      const value = child.value ?? "";
      if (range && (value.trim() !== "" || children.length === 1)) {
        yield { tag: node.nodeName, text: value, start: range.startOffset, end: range.endOffset, owner: node, localIndex };
      }
      localIndex++;
    } else if (descendants && attr(child, "data-composition-id") === undefined &&
      attr(child, "data-composition-src") === undefined) {
      yield* clipTextRanges(child);
    }
  }
}

/** Texto autoral dos clips no próprio arquivo, indexado uma vez para o inspetor. */
export function authoredClipText(source: string): Map<string, { text: string | null; parts: ClipTextPart[] }> {
  const result = new Map<string, { text: string | null; parts: ClipTextPart[] }>();
  for (const node of walk(parseSource(source).childNodes)) {
    const id = attr(node, "data-clip-id");
    if (id === undefined || result.has(id)) continue;
    if (attr(node, "data-composition-src") !== undefined) continue;
    const parts = presentTextParts(clipTextRanges(node));
    const plain = (node.childNodes ?? []).every((child) => child.nodeName === "#text");
    result.set(id, { text: plain ? parts[0]?.text.trim() ?? null : null, parts });
  }
  return result;
}

/** Metadados autorais dos clips indexados por ID. */
export function authoredClipLabels(source: string, attribute = "data-ff-label"): Map<string, string> {
  const labels = new Map<string, string>();
  for (const node of walk(parseSource(source).childNodes)) {
    const id = attr(node, "data-clip-id");
    const label = attr(node, attribute);
    if (id !== undefined && label !== undefined && !labels.has(id)) labels.set(id, label);
  }
  return labels;
}

export const STUDIO_LAYER_ATTR = "data-ff-studio-layer";
const LAYER_EXCLUDED = new Set(["script", "style", "link", "meta", "noscript", "title", "desc", "metadata", "source", "track", "br"]);

export interface AuthoredLayer {
  id: string;
  ordinal: number;
  depth: number;
  label: string;
  name: string;
  positionLocked: boolean;
  clipId: string | null;
  authoredTiming?: true;
  style: string;
  text: ClipTextPart[];
  surface?: "image" | "canvas";
}

function* layerNodes(node: P5Node, depth = 0): Generator<{ node: P5Node; depth: number }> {
  for (const child of node.content?.childNodes ?? node.childNodes ?? []) {
    if (!child.attrs || LAYER_EXCLUDED.has(child.nodeName)) continue;
    const visible = child.nodeName !== "template" && child.sourceCodeLocation?.startTag !== undefined;
    if (visible) yield { node: child, depth };
    if (child.nodeName !== "canvas") yield* layerNodes(child, depth + Number(visible));
  }
}

function layerRoot(source: string): P5Node | undefined {
  return findRoot(parseSource(source) as unknown as Parameters<typeof findRoot>[0]) as unknown as P5Node | undefined;
}

/** Dá nomes autorais aos elementos de uma saída nova de geração, preservando rótulos já escolhidos. */
export function nameGeneratedLayers(source: string): string {
  const root = layerRoot(source);
  if (!root) return source;
  const replacements: Replacement[] = [];
  for (const { node } of layerNodes(root)) {
    if (attr(node, "data-ff-label") !== undefined) continue;
    let label = attr(node, "aria-label")?.trim();
    if (!label) {
      if (node.nodeName === "img") label = attr(node, "alt")?.trim() || "Imagem";
      else if (node.nodeName === "canvas") label = "Canvas";
      else if (node.nodeName === "video") label = "Vídeo";
      else if (node.nodeName === "audio") label = "Áudio";
      else if (attr(node, "data-ff-background") !== undefined) label = "Fundo";
      else label = Array.from(clipTextRanges(node, false), part => part.text.trim()).filter(Boolean).join(" ") || attr(node, "data-clip-id");
    }
    label = label?.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!label) continue;
    const location = node.sourceCodeLocation!;
    replacements.push(...attributeReplacements(source, location.startTag!, location.attrs, {
      clipId: "", attributes: { "data-ff-label": label },
    }));
  }
  return applyReplacements(source, replacements);
}

/** Adiciona identificadores ao HTML servido no Studio. O arquivo autoral nunca recebe os identificadores. */
export function annotateStudioLayers(source: string, prefix = "", startDepth = 0): { html: string; layers: AuthoredLayer[] } {
  const root = layerRoot(source);
  if (!root) return { html: source, layers: [] };
  const replacements: Replacement[] = [];
  const layers = Array.from(layerNodes(root), ({ node, depth }, ordinal): AuthoredLayer => {
    const id = prefix + ordinal;
    const clipId = attr(node, "data-clip-id") ?? null;
    const authoredTiming = attr(node, "data-start") !== undefined || attr(node, "data-duration") !== undefined ||
      attr(node, "data-composition-src") !== undefined;
    const style = attr(node, "style") ?? "";
    const text = presentTextParts(clipTextRanges(node, false));
    const summary = text.map((part) => part.text.trim()).filter(Boolean).join(" ").slice(0, 65);
    const className = attr(node, "class")?.trim().split(/\s+/).filter(Boolean).join(".");
    const name = attr(node, "data-ff-label") ?? "";
    const background = !summary && node.nodeName === "div" && (attr(node, "data-ff-background") !== undefined || className?.split(".").some(part => /(?:^|[-_])fundo(?:$|[-_])/.test(part)));
    const untimedBackground = background && attr(node, "aria-hidden") === "true" && !authoredTiming;
    const label = name || (untimedBackground ? "Fundo" : clipId) ||
      summary || (background ? "Fundo" : className ? node.nodeName + "." + className : node.nodeName);
    const location = node.sourceCodeLocation!;
    replacements.push(...attributeReplacements(source, location.startTag!, location.attrs, {
      clipId: "", attributes: { [STUDIO_LAYER_ATTR]: id },
    }));
    const surface = node.nodeName === "img" ? "image" : node.nodeName === "canvas" ? "canvas" : undefined;
    return { id, ordinal, depth: startDepth + depth, label, name, positionLocked: attr(node, "data-ff-position-locked") === "true", clipId, style, text,
      ...(authoredTiming && { authoredTiming: true }), ...(surface && { surface }) };
  });
  return { html: applyReplacements(source, replacements), layers };
}

export function editStudioLayer(source: string, ordinal: number, patch: Pick<ClipPatch, "textParts" | "textFormat"> & { style?: string; name?: string; positionLocked?: boolean }): string {
  const root = layerRoot(source);
  const node = root ? Array.from(layerNodes(root))[ordinal]?.node : undefined;
  const location = node?.sourceCodeLocation;
  if (!node || !location?.startTag) throw new EditError("E_CLIP_NOT_FOUND", "camada ausente no arquivo");
  const replacements: Replacement[] = [];
  if (patch.positionLocked !== undefined) {
    replacements.push(...attributeReplacements(source, location.startTag, location.attrs, { clipId: "", attributes: { "data-ff-position-locked": patch.positionLocked ? "true" : null } }));
  }
  if (patch.name !== undefined) {
    if (patch.name.length > 120 || /[\x00-\x1f\x7f]/.test(patch.name)) throw new EditError("E_ATTRIBUTE_INVALID", "nome de camada inválido");
    replacements.push(...attributeReplacements(source, location.startTag, location.attrs, { clipId: "", attributes: { "data-ff-label": patch.name.trim() || null } }));
  }
  if (patch.style !== undefined) {
    replacements.push(...attributeReplacements(source, location.startTag, location.attrs, {
      clipId: "", attributes: { style: patch.style.trim() === "" ? null : patch.style },
    }));
  }
  if (patch.textParts || patch.textFormat) {
    replacements.push(...textReplacements(source, Array.from(clipTextRanges(node, false)), patch, "camada"));
  }
  return applyReplacements(source, replacements);
}

/** Duplica somente conteúdo estático cuja inserção não altera seletores ou referências. */
export function duplicateStudioLayer(source: string, ordinal: number): string {
  const doc = parseSource(source);
  const nodes = Array.from(walk(doc.childNodes));
  const root = findRoot(doc as unknown as Parameters<typeof findRoot>[0]) as unknown as P5Node | undefined;
  const node = root && Array.from(layerNodes(root))[ordinal]?.node;
  const loc = node?.sourceCodeLocation;
  const fail = (): never => { throw new EditError("E_LAYER_COPY_UNSUPPORTED", "camada não duplicável com segurança: use conteúdo estático, posição absoluta inline e CSS com seletores simples"); };
  if (!node || !loc?.startTag || !loc.endTag || !["div", "span", "p"].includes(node.nodeName)) return fail();
  // Subconjunto fechado: escapes, funções e propriedades desconhecidas exigem análise CSS real.
  const declarations = (style: string): boolean => {
    const seen = new Set<string>();
    for (const part of style.split(";")) {
      if (!part.trim()) continue;
      const match = /^\s*([a-z-]+)\s*:\s*([#a-z0-9.%+\-\s]+)\s*$/i.exec(part);
      if (!match) return false;
      const property = match[1]!.toLowerCase();
      if (seen.has(property) || !/^(position|left|top|right|bottom|width|height|color|background-color|font-size|font-family|font-weight|font-style|line-height|text-align|text-decoration|margin|padding|border|border-radius|display|overflow|box-sizing)$/.test(property)) return false;
      seen.add(property);
    }
    return true;
  };
  const inline = attr(node, "style") ?? "";
  if (!declarations(inline) || !/(?:^|;)\s*position\s*:\s*absolute\s*(?:;|$)/i.test(inline) ||
      !/(?:^|;)\s*left\s*:\s*-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|%)\s*(?:;|$)/i.test(inline) ||
      !/(?:^|;)\s*top\s*:\s*-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|%)\s*(?:;|$)/i.test(inline)) return fail();
  const safeTags = new Set(["#documentType", "#text", "#comment", "html", "head", "body", "title", "meta", "style", "main", "div", "span", "p", "b", "strong", "i", "em", "small"]);
  const siblings = new Set(root?.childNodes ?? []);
  const safeVideo = (n: typeof nodes[number]): boolean => n.nodeName === "video" && siblings.has(node) && siblings.has(n) &&
    (n.childNodes ?? []).every(c => c.nodeName === "#text" && !(c.value ?? "").trim()) &&
    !!attr(n, "src") && /^(?!\/|[a-z]+:)[a-z0-9_./% -]+$/i.test(attr(n, "src")!) &&
    !n.attrs?.some(a => !/^(?:src|id|class|style|muted|playsinline|preload|data-[a-z0-9-]+)$/.test(a.name) ||
      (a.name === "style" && !declarations(a.value)));
  if (nodes.some(n => !safeVideo(n) && (!safeTags.has(n.nodeName) || n.attrs?.some(a =>
    !/^(?:id|class|style|charset|data-[a-z0-9-]+)$/.test(a.name) || (a.name === "style" && !declarations(a.value)))))) return fail();
  for (const sheet of nodes.filter(n => n.nodeName === "style")) {
    const css = (sheet.childNodes ?? []).map(n => n.value ?? "").join("");
    const rule = /(?:\.[a-zA-Z_][\w-]*|[a-zA-Z][\w-]*)\s*\{([^{}]*)\}/g;
    let valid = true;
    const rest = css.replace(rule, (_all, body: string) => { if (!declarations(body) || /(?:^|;)\s*position\s*:/i.test(body)) valid = false; return ""; });
    if (!valid || rest.trim()) return fail();
  }
  for (const child of [node, ...walk(node.childNodes)]) {
    if (child.nodeName === "#text") continue;
    if (!["div", "span", "p", "b", "strong", "i", "em", "small"].includes(child.nodeName) || !child.sourceCodeLocation?.startTag || !child.sourceCodeLocation?.endTag) return fail();
    if (child.attrs?.some(a => !["class", "style", "data-ff-label"].includes(a.name))) return fail();
  }
  return source.slice(0, loc.endOffset) + source.slice(loc.startOffset, loc.endOffset) + source.slice(loc.endOffset);
}

const pureTranslatePx = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)px`;
const translateFunction = new RegExp(String.raw`^translate\(\s*${pureTranslatePx}(?:\s*,\s*${pureTranslatePx})?\s*\)$`, "i");
const translateAxisFunction = new RegExp(String.raw`^translate[XY]\(\s*${pureTranslatePx}\s*\)$`, "i");
const translateProperty = new RegExp(String.raw`^${pureTranslatePx}(?:\s+${pureTranslatePx})?$`, "i");

/** Deslocamento puro em px: move a caixa sem alterar a pintura do fundo separado. */
function pureTranslation(property: string, value: string): boolean {
  return property === "transform" ? translateFunction.test(value) || translateAxisFunction.test(value) : property === "translate" && translateProperty.test(value);
}

/** Analisa a cascata estática de cartões com múltiplas classes, recusando seletores ambíguos. */
function separateMultiClassBackground(source: string, node: P5Node, nodes: P5Node[]): string | undefined {
  const loc = node.sourceCodeLocation;
  if (!loc?.startTag || !loc.endTag || attr(node, "style")) return undefined;
  const classes = new Set((attr(node, "class") ?? "").split(/\s+/).filter(Boolean));
  if (classes.size < 2 || nodes.some(n => n.nodeName === "link" || n.nodeName === "script" || n.attrs?.some(a => a.name.startsWith("on")))) return undefined;
  const values = new Map<string, { value: string; score: number; order: number }>();
  let order = 0, unsafe = false, glassUnsafe = false;
  const paints = new Set(["position", "background", "background-color", "border", "border-radius", "box-shadow", "backdrop-filter"]);
  const relevant = new Set([...paints, "animation", "animation-name", "transition", "filter", "backdrop-filter", "mix-blend-mode", "isolation", "z-index"]);
  for (const sheet of nodes.filter(n => n.nodeName === "style")) {
    const css = (sheet.childNodes ?? []).map(n => n.value ?? "").join("");
    let parsed;
    try { parsed = parseCss(css, { onParseError: () => { unsafe = true; } }); } catch { return undefined; }
    if (parsed.type !== "StyleSheet") return undefined;
    parsed.children.forEach(rule => {
      if (rule.type === "Atrule") {
        if (!["font-face", "property", "keyframes"].includes(rule.name.toLowerCase())) unsafe = true;
        return;
      }
      if (rule.type !== "Rule" || rule.prelude.type !== "SelectorList") { unsafe = true; return; }
      for (const selector of rule.prelude.children) {
        if (selector.type !== "Selector") { unsafe = true; continue; }
        const text = generateCss(selector);
        if (/:(?:has|empty|first-child|last-child|only-child|first-of-type|last-of-type|only-of-type|nth-[\w-]+)\b|[+~]/i.test(text)) { unsafe = true; continue; }
        const parts = selector.children.toArray();
        const lastCombinator = parts.findLastIndex(p => p.type === "Combinator");
        const tail = parts.slice(lastCombinator + 1);
        const descendants = Array.from(walk(node.childNodes)).filter(child => !child.nodeName.startsWith("#"));
        const mayMatchChild = descendants.some(child => tail.every(p => p.type === "TypeSelector" ? p.name === child.nodeName || p.name === "*" : p.type === "ClassSelector" ? (attr(child, "class") ?? "").split(/\s+/).includes(p.name) : p.type === "IdSelector" ? attr(child, "id") === p.name : true));
        if (mayMatchChild) rule.block.children.forEach(decl => {
          if (decl.type === "Declaration" && /^(?:mix-blend-mode|filter|backdrop-filter|z-index)$/i.test(decl.property)) unsafe = true;
        });
        // Pseudo-elementos de outros tipos não podem pertencer ao novo div.
        const mayMatch = tail.every(p => p.type === "TypeSelector" ? p.name === "div" || p.name === "*" : p.type === "ClassSelector" ? classes.has(p.name) : p.type === "IdSelector" ? attr(node, "id") === p.name : true);
        if (!mayMatch) continue;
        if (tail.some(p => p.type === "PseudoElementSelector")) { unsafe = true; continue; }
        if (lastCombinator !== -1 || tail.some(p => !["TypeSelector", "ClassSelector", "IdSelector"].includes(p.type))) { unsafe = true; continue; }
        const specificity = tail.reduce((n, p) => n + (p.type === "IdSelector" ? 100 : p.type === "ClassSelector" ? 10 : p.type === "TypeSelector" && p.name !== "*" ? 1 : 0), 0);
        rule.block.children.forEach(decl => {
          if (decl.type !== "Declaration") { unsafe = true; return; }
          const property = decl.property.toLowerCase();
          const value = generateCss(decl.value);
          if (/^(?:opacity|transform|transform-origin|translate|rotate|scale|clip-path|mask(?:-.+)?)$/.test(property) &&
              !pureTranslation(property, value) &&
              !(property === "opacity" && /^(?:1(?:\.0+)?|100(?:\.0+)?%)$/.test(value))) glassUnsafe = true;
          if (!relevant.has(property)) { if (/^(?:background|border|box-shadow|animation|transition|filter|mask|clip|mix-blend|isolation)/.test(property)) unsafe = true; return; }
          if (!paints.has(property) || /(?:var\(|url\(|currentcolor|inherit|initial|revert|unset)/i.test(value) || cssLexer.matchProperty(property, value).error) { unsafe = true; return; }
          const score = specificity + (decl.important ? 10000 : 0);
          const previous = values.get(property);
          if (!previous || score > previous.score || (score === previous.score && order > previous.order)) values.set(property, { value, score, order });
          order++;
        });
      }
    });
  }
  // A nova caixa não pode alterar pintura de descendentes ou seletores estruturais.
  for (const child of walk(node.childNodes)) {
    if (/(?:mix-blend-mode|filter|backdrop-filter|z-index)\s*:/i.test(attr(child, "style") ?? "")) unsafe = true;
  }
  const get = (key: string): string | undefined => values.get(key)?.value;
  const background = get("background") ?? get("background-color");
  const border = get("border");
  const radius = get("border-radius");
  const shadow = get("box-shadow");
  const backdrop = get("backdrop-filter");
  const borderMatch = border?.match(/^(\d+)px\s+solid\s+(.+)$/i);
  if (unsafe || (get("background") && get("background-color")) || !background ||
      !/^(?:#[0-9a-f]{3,8}|rgba?\([\d.,%\s]+\))$/i.test(background) ||
      !["absolute", "relative", "fixed"].includes(get("position") ?? "") ||
      (border && !borderMatch) || (radius && !/^\d+px$/i.test(radius)) ||
      (shadow && /(?:var\(|url\(|currentcolor)/i.test(shadow)) || (backdrop && (glassUnsafe || !/^blur\((?:\d+(?:\.\d+)?|\.\d+)px\)$/i.test(backdrop)))) return undefined;
  const size = borderMatch ? Number(borderMatch[1]) : 0;
  const style = `all:initial!important;display:block!important;visibility:inherit!important;transform:none!important;opacity:1!important;position:absolute!important;left:-${size}px!important;top:-${size}px!important;width:calc(100% + ${size * 2}px)!important;height:calc(100% + ${size * 2}px)!important;box-sizing:border-box!important;z-index:-1!important;background-color:${background}!important${border ? `;border:${border}!important` : ""}${radius ? `;border-radius:${radius}!important` : ""}${shadow ? `;box-shadow:${shadow}!important` : ""}${backdrop ? `;backdrop-filter:${backdrop}!important` : ""}`;
  const replacements = attributeReplacements(source, loc.startTag, loc.attrs, { clipId: "", attributes: { style: `background:transparent!important;border-color:transparent!important;box-shadow:none!important;isolation:isolate!important${backdrop ? ";backdrop-filter:none!important" : ""}` } });
  replacements.push({ start: loc.startTag.endOffset, end: loc.startTag.endOffset, text: `<div data-ff-background="" data-ff-label="Fundo" aria-hidden="true" style="${escapeAttribute(style)}"></div>` });
  return applyReplacements(source, replacements);
}

/** Separa apenas os subconjuntos verificáveis de estilos inline ou classes. Não escreve arquivos. */
export function separateStudioBackground(source: string, ordinal: number): string {
  const doc = parseSource(source);
  const nodes = Array.from(walk(doc.childNodes));
  const root = layerRoot(source);
  const node = root && Array.from(layerNodes(root))[ordinal]?.node;
  const loc = node?.sourceCodeLocation;
  const fail = (): never => { throw new EditError("E_BACKGROUND_UNSUPPORTED", "fundo não separável: use cor e estilos suportados; CSS de classe exige uma classe, regras simples e position com z-index:0"); };
  if (node?.nodeName === "div" && (attr(node, "class") ?? "").trim().split(/\s+/).length > 1) {
    const separated = separateMultiClassBackground(source, node, nodes);
    if (separated) return separated;
    return fail();
  }
  if (!node || node.nodeName !== "div" || !loc?.startTag || !loc.endTag ||
      nodes.some((n) => n.nodeName === "link" || n.nodeName === "script" || n.attrs?.some((a) => a.name.startsWith("on")) || attr(n, "style")?.includes("--"))) return fail();
  const sheets = nodes.filter((n) => n.nodeName === "style");
  if (sheets.length) {
    const classes = (attr(node, "class") ?? "").split(/\s+/).filter(Boolean);
    if (classes.length !== 1) return fail();
    let cardRule = "";
    for (const sheet of sheets) {
      const css = (sheet.childNodes ?? []).map((n) => n.value ?? "").join("");
      // Keyframes limitados a translateX em pixels não alteram a pintura interna.
      const withoutKeyframes = css.replace(/@keyframes\s+[a-zA-Z_][\w-]*\s*\{\s*from\s*\{\s*transform\s*:\s*translateX\(\s*-?\d+px\s*\)\s*;?\s*\}\s*to\s*\{\s*transform\s*:\s*translateX\(\s*-?\d+px\s*\)\s*;?\s*\}\s*\}/g, "");
      const rules = Array.from(withoutKeyframes.matchAll(/\.([a-zA-Z_][\w-]*)\s*\{([^{}]*)\}/g));
      if (withoutKeyframes.replace(/\.([a-zA-Z_][\w-]*)\s*\{([^{}]*)\}/g, "").trim()) return fail();
      for (const rule of rules) {
        if (rule[1] === classes[0]) {
          if (cardRule) return fail();
          cardRule = rule[2]!;
        }
      }
    }
    // O subconjunto evita cascata ambígua e propriedades que pintam fora da caixa interna.
    if (!cardRule || attr(node, "style")) return fail();
    const parts = cardRule.split(";").map((x) => x.trim()).filter(Boolean);
    const entries = parts.map((part) => { const i = part.indexOf(":"); return [part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim()] as const; });
    const allowed = new Set(["position", "left", "top", "right", "bottom", "width", "height", "color", "font-size", "font-family", "font-weight", "line-height", "text-align", "padding", "opacity", "transform", "transform-origin", "animation", "animation-name", "animation-duration", "animation-delay", "animation-timing-function", "animation-iteration-count", "animation-fill-mode", "background-color", "background", "border", "border-radius", "box-shadow", "z-index"]);
    if (entries.some(([k,v]) => !allowed.has(k) || !v || !/^[a-zA-Z0-9#.,%() _+\-]+$/.test(v)) || new Set(entries.map(([k]) => k)).size !== entries.length) return fail();
    const values = new Map(entries);
    const bg = values.get("background-color");
    const gradient = values.get("background");
    if (gradient && (!/^linear-gradient\(\s*\d+deg\s*,\s*#(?:[0-9a-f]{3}|[0-9a-f]{6})\s*,\s*#(?:[0-9a-f]{3}|[0-9a-f]{6})\s*\)$/i.test(gradient) || bg)) return fail();
    if (values.get("z-index") !== "0" || nodes.some((n) => n !== node && /(?:^|;)\s*z-index\s*:/i.test(attr(n, "style") ?? "")) || sheets.some((sheet) => /z-index\s*:\s*-/.test((sheet.childNodes ?? []).map((n) => n.value ?? "").join("")))) return fail();
    if ((!gradient && (!bg || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(bg))) || !["absolute", "relative", "fixed"].includes(values.get("position") ?? "")) return fail();
    if (values.has("border") && !/^\d+px solid #(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(values.get("border")!)) return fail();
    if (values.has("box-shadow") && !/^-?\d+px -?\d+px \d+px #(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(values.get("box-shadow")!)) return fail();
    // Uma borda sobre fundo translúcido teria mistura diferente nas bordas.
    if (values.has("border") && bg && bg.length === 9 && !bg.endsWith("ff") && !bg.endsWith("FF")) return fail();
    const radius = values.get("border-radius");
    if (radius && (!/^\d+px$/.test(radius) || entries.some(([key]) => key === "transform" || key.startsWith("animation")))) return fail();
    const border = values.get("border");
    const size = border ? Number.parseInt(border, 10) : 0;
    const shadow = values.get("box-shadow");
    const replacements = attributeReplacements(source, loc.startTag, loc.attrs, { clipId: "", attributes: { style: "background:transparent;isolation:isolate;border-color:transparent;box-shadow:none" } });
    replacements.push({ start: loc.startTag.endOffset, end: loc.startTag.endOffset, text: `<div data-ff-background="" aria-hidden="true" style="position:absolute;left:-${size}px;top:-${size}px;width:calc(100% + ${size * 2}px);height:calc(100% + ${size * 2}px);box-sizing:border-box;z-index:-1;${gradient ? `background:${gradient}` : `background-color:${bg}`}${border ? `;border:${border}` : ""}${radius ? `;border-radius:${radius}` : ""}${shadow ? `;box-shadow:${shadow}` : ""}"></div>` });
    return applyReplacements(source, replacements);
  }
  const plainTextTree = (n: P5Node): boolean => (n.childNodes ?? []).every((child) =>
    child.nodeName === "#text" || (["span", "b", "strong", "i", "em"].includes(child.nodeName) &&
      (child.attrs?.length ?? 0) === 0 && plainTextTree(child)));
  if (!plainTextTree(node)) return fail();
  const style = attr(node, "style");
  if (!style || /[{}!\\]/.test(style)) return fail();
  const allowed = new Set(["position", "left", "top", "right", "bottom", "width", "height", "color", "font-size", "font-family", "font-weight", "line-height", "text-align", "animation", "animation-name", "animation-duration", "animation-delay", "animation-timing-function", "animation-iteration-count", "animation-fill-mode", "opacity", "transform", "transform-origin", "background-color"]);
  const declarations = style.split(";").map((v) => v.trim()).filter(Boolean);
  const entries = declarations.map((d) => { const i = d.indexOf(":"); return [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()] as const; });
  if (entries.some(([k, v]) => !allowed.has(k) || !v || !/^[a-zA-Z0-9#.,%() _+\-]+$/.test(v)) || new Set(entries.map(([k]) => k)).size !== entries.length) return fail();
  const values = new Map(entries);
  const bg = values.get("background-color");
  const rgb = bg?.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0(?:\.\d+)?|1(?:\.0+)?|\.\d+))?\s*\)$/i);
  const safeRgb = rgb && [rgb[1], rgb[2], rgb[3]].every(value => Number(value) <= 255) &&
    (bg!.toLowerCase().startsWith("rgba(") ? rgb[4] !== undefined : rgb[4] === undefined);
  if (!bg || (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(bg) && !safeRgb) || !["absolute", "relative", "fixed"].includes(values.get("position") ?? "")) return fail();
  const retained = entries.filter(([k]) => k !== "background-color").map(([k, v]) => `${k}:${v}`).join(";");
  const replacements = attributeReplacements(source, loc.startTag, loc.attrs, { clipId: "", attributes: { style: retained + ";isolation:isolate" } });
  replacements.push({ start: loc.startTag.endOffset, end: loc.startTag.endOffset, text: `<div data-ff-background="" aria-hidden="true" style="position:absolute;left:0;top:0;width:100%;height:100%;z-index:-1;background-color:${bg}"></div>` });
  return applyReplacements(source, replacements);
}

function textReplacements(source: string, parts: TextRange[], patch: Pick<ClipPatch, "textParts" | "textFormat">, label: string): Replacement[] {
  const textChanges = new Map<number, string>();
  const replacements: Replacement[] = [];
  const owners = new Map<P5Node, { runs: Map<number, TextRun[]>; removed: number[] }>();
  const originalPart = (index: number, original: string): TextRange => {
    const part = parts[index];
    if (!part || part.text !== original) {
      throw new EditError("E_TEXT_NOT_EDITABLE", `trecho inválido ou alterado em "${label}"; recarregue o inspetor`);
    }
    return part;
  };
  const ownerState = (owner: P5Node) => {
    let found = owners.get(owner);
    if (!found) {
      found = { runs: readTextFormats(attr(owner, TEXT_FORMAT_ATTR)), removed: [] };
      owners.set(owner, found);
    }
    return found;
  };
  for (const { index, original, text } of patch.textParts ?? []) {
    const part = originalPart(index, original);
    if (textChanges.has(index)) throw new EditError("E_TEXT_NOT_EDITABLE", "O mesmo trecho foi editado duas vezes.");
    textChanges.set(index, text);
    if (text === original) continue;
    replacements.push({ start: part.start, end: part.end, text: escapeText(text) });
    if (attr(part.owner, TEXT_FORMAT_ATTR) !== undefined || patch.textFormat?.length) {
      const state = ownerState(part.owner);
      const runs = state.runs.get(part.localIndex) ?? [];
      validateTextRunBounds(original, runs);
      state.runs.set(part.localIndex, rebaseTextRuns(original, text, runs));
      if (text === "") state.removed.push(part.localIndex);
    }
  }
  for (const edit of patch.textFormat ?? []) {
    const part = originalPart(edit.index, edit.original);
    if (part.owner.namespaceURI !== HTML_NAMESPACE) throw new TextFormatError("Esta camada usa outra forma de desenho. Selecione um trecho HTML.");
    const value = textChanges.get(edit.index) ?? part.text;
    const state = ownerState(part.owner);
    const previous = state.runs.get(part.localIndex) ?? [];
    validateTextRunBounds(value, previous);
    state.runs.set(part.localIndex, patchTextRuns(value, previous, edit));
  }
  for (const [owner, { runs, removed }] of owners) {
    const location = owner.sourceCodeLocation!;
    const author = Object.fromEntries([...runs].filter(([, ranges]) => ranges.length).map(([index, ranges]) =>
      [index - removed.filter(old => old < index).length, ranges]));
    const value = Object.keys(author).length ? JSON.stringify(author) : null;
    if ((attr(owner, TEXT_FORMAT_ATTR) ?? null) === value) continue;
    replacements.push(...attributeReplacements(source, location.startTag!, location.attrs, { clipId: "", attributes: { [TEXT_FORMAT_ATTR]: value } }));
  }
  return replacements;
}

/** `nome="valor"`, ou `nome='valor'` quando o patch pede aspas simples para esse atributo. */
function attributeText(patch: ClipPatch, name: string, value: string): string {
  if (patch.singleQuoted?.includes(name) !== true) return `${name}="${escapeAttribute(value)}"`;
  return `${name}='${value.replace(/&/g, "&amp;").replace(/'/g, "&#39;")}'`;
}

/** Trocas que levam os atributos de `patch.attributes` para a tag de abertura (`null` remove, ausente acrescenta). */
function attributeReplacements(
  source: string,
  startTag: { startOffset: number; endOffset: number },
  attrs: P5Location["attrs"],
  patch: ClipPatch,
): Replacement[] {
  const out: Replacement[] = [];
  for (const [name, value] of Object.entries(patch.attributes ?? {})) {
    if (!ATTRIBUTE_NAME.test(name)) throw new EditError("E_ATTRIBUTE_INVALID", `atributo inválido: ${name}`);
    const range = attrs?.[name];
    if (value === null) {
      if (!range) continue;
      // Remove o espaço anterior junto com "nome=valor".
      const start = source[range.startOffset - 1] === " " ? range.startOffset - 1 : range.startOffset;
      out.push({ start, end: range.endOffset, text: "" });
    } else if (range) {
      out.push({ start: range.startOffset, end: range.endOffset, text: attributeText(patch, name, value) });
    } else {
      // Elemento vazio `<img ... />`: o atributo entra antes do espaço e da barra, não depois dela.
      let at = startTag.endOffset - 1;
      if (source[at - 1] === "/") at = source[at - 2] === " " ? at - 2 : at - 1;
      out.push({ start: at, end: at, text: ` ${attributeText(patch, name, value)}` });
    }
  }
  return out;
}

/**
 * Edita atributos e texto mantendo o arquivo original intacto fora dos trechos
 * alterados — usa a localização do parse5 em vez de re-serializar o documento.
 */
export function applyPatches(source: string, patches: ClipPatch[]): string {
  const document = parseSource(source);
  const replacements: Replacement[] = [];

  for (const patch of patches) {
    const matches = findClips(document, patch.clipId);
    if (matches.length === 0) throw new EditError("E_CLIP_NOT_FOUND", `clip "${patch.clipId}" não existe`);
    if (matches.length > 1) throw new EditError("E_AMBIGUOUS_CLIP", `clip "${patch.clipId}" aparece ${matches.length} vezes`);
    const node = matches[0]!;
    const location = node.sourceCodeLocation;
    if (!location?.startTag) throw new EditError("E_CLIP_NOT_FOUND", `clip "${patch.clipId}" sem localização no arquivo`);

    replacements.push(...attributeReplacements(source, location.startTag, location.attrs, patch));

    if (patch.textParts !== undefined || patch.textFormat !== undefined) {
      if (patch.text !== undefined) {
        throw new EditError("E_TEXT_NOT_EDITABLE", 'envie "text" ou "textParts"');
      }
      replacements.push(...textReplacements(source, Array.from(clipTextRanges(node)), patch, patch.clipId));
    }

    if (patch.text !== undefined) {
      const children = node.childNodes ?? [];
      const texts = children.filter((child) => child.nodeName === "#text");
      if (texts.length !== 1 || children.length !== 1) {
        throw new EditError("E_TEXT_NOT_EDITABLE", `clip "${patch.clipId}" tem marcação interna; edite o texto no arquivo`);
      }
      const textNode = texts[0]!;
      const range = textNode.sourceCodeLocation;
      if (!range) throw new EditError("E_TEXT_NOT_EDITABLE", `clip "${patch.clipId}" sem localização de texto`);
      replacements.push(...textReplacements(source, Array.from(clipTextRanges(node)), {
        textParts: [{ index: 0, original: textNode.value ?? "", text: patch.text }],
      }, patch.clipId));
    }
  }

  return applyReplacements(source, replacements);
}

/** Preserva os relógios autorais quando uma edição altera a borda final. */
export function applyStudioClipPatch(source: string, patch: ClipPatch): string {
  const phaseClip = flatten(loadComposition(source).clips).find(item => item.id === patch.clipId);
  const phaseAttrs = patch.attributes;
  let interpolationOffsetGenerated = false;
  let interpolationWindowGenerated = false;
  let reverseWindowGenerated = false;
  let curveWindowGenerated = false;
  let curveOffsetGenerated = false;
  let stabilizationWindowGenerated = false;
  if (phaseClip?.tag === "video" && phaseClip.videoStabilize !== undefined && !phaseClip.reversePlayback && !phaseClip.speedCurve && !phaseClip.frameInterpolation &&
      phaseClip.fadeDuration === undefined && phaseAttrs && Object.hasOwn(phaseAttrs,"data-duration")) {
    const duration=phaseAttrs["data-duration"]===null ? NaN : Number(phaseAttrs["data-duration"]);
    const previous=phaseClip.start !== undefined && phaseClip.end !== undefined ? phaseClip.end-phaseClip.start : NaN;
    if(!Number.isFinite(duration) || duration<=0 || !Number.isFinite(previous) || duration>previous ||
       (duration<previous && (Object.keys(phaseAttrs).length!==1 || phaseClip.audioRole === "voice" || phaseClip.volumeExtensionKeyframes?.length || phaseClip.keyframes?.some(point=>point.volume!==undefined)))) {
      throw new EditError("E_TRIM_UNSUPPORTED",`clip "${patch.clipId}": não foi possível preservar a janela de estabilização`);
    }
    if(duration<previous){
      stabilizationWindowGenerated=true;
      patch={...patch,attributes:{...phaseAttrs,"data-fade-elapsed":"0","data-fade-duration":String(Number(previous.toFixed(12)))}};
    }
  }
  if (phaseClip?.tag === "video" && phaseClip.reversePlayback && phaseClip.speedCurve && !phaseClip.frameInterpolation && phaseAttrs && Object.hasOwn(phaseAttrs, "data-duration")) {
    const duration = phaseAttrs["data-duration"] === null ? NaN : Number(phaseAttrs["data-duration"]);
    const previous = phaseClip.start !== undefined && phaseClip.end !== undefined ? phaseClip.end - phaseClip.start : NaN;
    const windowDuration = phaseClip.fadeDuration ?? previous;
    const offset = phaseClip.offset + clipSourceTimeAt(previous, phaseClip.playbackRate, phaseClip.speedCurve) - clipSourceTimeAt(duration, phaseClip.playbackRate, phaseClip.speedCurve);
    if (Object.keys(phaseAttrs).length !== 1 || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(previous) ||
        !Number.isFinite(offset) || offset < 0 || !Number.isFinite(windowDuration) || (phaseClip.fadeElapsed ?? 0) + duration > windowDuration + 1e-9 ||
        (phaseClip.fadeDuration === undefined && phaseClip.volumeExtensionKeyframes?.length)) {
      throw new EditError("E_TRIM_UNSUPPORTED", `clip "${patch.clipId}": não foi possível preservar a janela invertida da curva`);
    }
    curveWindowGenerated = phaseClip.fadeDuration === undefined;
    curveOffsetGenerated = true;
    patch = { ...patch, attributes: { ...phaseAttrs, "data-offset": String(Number(offset.toFixed(12))),
      ...(curveWindowGenerated ? { "data-fade-elapsed": "0", "data-fade-duration": String(Number(windowDuration.toFixed(12))) } : {}) } };
  }
  if (phaseClip?.tag === "video" && phaseClip.reversePlayback && !phaseClip.speedCurve && !phaseClip.frameInterpolation &&
      !phaseClip.videoPhase && phaseClip.fadeDuration === undefined && phaseAttrs && Object.hasOwn(phaseAttrs,"data-duration")) {
    const duration = phaseAttrs["data-duration"] === null ? NaN : Number(phaseAttrs["data-duration"]);
    const previous = phaseClip.start !== undefined && phaseClip.end !== undefined ? phaseClip.end - phaseClip.start : NaN;
    const offset = phaseClip.offset + (previous - duration) * phaseClip.playbackRate;
    if (Object.keys(phaseAttrs).length !== 1 || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(previous) || duration > previous ||
        !Number.isFinite(offset) || offset < 0 || phaseClip.audioRole === "voice" || phaseClip.volumeExtensionKeyframes?.length || phaseClip.keyframes?.some(point => point.volume !== undefined)) {
      throw new EditError("E_TRIM_UNSUPPORTED", `clip "${patch.clipId}": não foi possível preservar a janela invertida`);
    }
    reverseWindowGenerated = true;
    patch = { ...patch, attributes: { ...phaseAttrs, "data-offset": String(Number(offset.toFixed(12))),
      "data-fade-elapsed": "0", "data-fade-duration": String(Number(previous.toFixed(12))),
      "data-video-phase-elapsed": "0", "data-video-phase-duration": String(Number(previous.toFixed(12))) } };
  }
  if (phaseClip?.frameInterpolation && phaseClip.reversePlayback && phaseAttrs &&
      Object.keys(phaseAttrs).length === 1 && Object.hasOwn(phaseAttrs, "data-duration")) {
    const duration = phaseAttrs["data-duration"] === null ? NaN : Number(phaseAttrs["data-duration"]);
    const previous = phaseClip.start !== undefined && phaseClip.end !== undefined ? phaseClip.end - phaseClip.start : NaN;
    const offset = phaseClip.offset + (previous - duration) * phaseClip.playbackRate;
    const windowDuration = phaseClip.fadeDuration ?? previous;
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(offset) || offset < 0 ||
        !Number.isFinite(windowDuration) || (phaseClip.fadeElapsed ?? 0) + duration > windowDuration + 1e-9 ||
        (phaseClip.fadeDuration === undefined && (phaseClip.audioRole === "voice" || phaseClip.volumeExtensionKeyframes?.length || phaseClip.keyframes?.some(point => point.volume !== undefined)))) {
      throw new EditError("E_TRIM_UNSUPPORTED", `clip "${patch.clipId}": borda final fora da janela de interpolação`);
    }
    interpolationWindowGenerated = phaseClip.fadeDuration === undefined;
    patch = { ...patch, attributes: { ...phaseAttrs, "data-offset": String(Number(offset.toFixed(12))),
      ...(interpolationWindowGenerated ? { "data-fade-elapsed": "0", "data-fade-duration": String(Number(windowDuration.toFixed(12))) } : {}) } };
    interpolationOffsetGenerated = true;
  } else if (phaseClip?.frameInterpolation && phaseClip.reversePlayback && phaseClip.fadeDuration === undefined && phaseAttrs && Object.hasOwn(phaseAttrs, "data-duration")) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${patch.clipId}": altere a duração isoladamente para preservar a janela de interpolação`);
  }
  if (phaseClip?.videoPhase && phaseAttrs && Object.hasOwn(phaseAttrs, "data-duration") &&
      !["data-start", "data-offset", "data-playback-rate", "data-speed-curve", "data-playback-reverse", "data-frame-interpolation", "data-video-phase-elapsed", "data-video-phase-duration"].some(key => Object.hasOwn(phaseAttrs, key))) {
    const duration = phaseAttrs["data-duration"] === null ? NaN : Number(phaseAttrs["data-duration"]);
    const previous = phaseClip.start !== undefined && phaseClip.end !== undefined ? phaseClip.end - phaseClip.start : NaN;
    const offset = phaseClip.offset + (phaseClip.reversePlayback ? (previous - duration) * phaseClip.playbackRate : 0);
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(offset) || offset < 0 ||
        phaseClip.videoPhase.elapsed + duration > phaseClip.videoPhase.duration + 1e-9) {
      throw new EditError("E_TRIM_UNSUPPORTED", `clip "${patch.clipId}": borda final fora da janela visual original`);
    }
    patch = { ...patch, attributes: { ...phaseAttrs, "data-offset": String(Number(offset.toFixed(12))) } };
  } else if (phaseClip?.videoPhase && phaseAttrs && ["data-duration", "data-offset", "data-playback-rate", "data-speed-curve", "data-playback-reverse", "data-frame-interpolation", "data-video-phase-elapsed", "data-video-phase-duration"].some(key => Object.hasOwn(phaseAttrs, key))) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${patch.clipId}": alteração incompatível com a fase visual preservada`);
  }
  const applyChecked = (next: ClipPatch): string => {
    const result = applyPatches(source, [next]);
    const clip = flatten(loadComposition(result).clips).find(item => item.id === patch.clipId);
    const node = findClips(parseSource(result), patch.clipId)[0];
    const originalNode = findClips(parseSource(source), patch.clipId)[0];
    const alreadyAnchored = originalNode && attr(originalNode, "data-fade-duration") !== undefined;
    if (clip?.isMedia && node && attr(node, "data-fade-duration") !== undefined && !alreadyAnchored && !interpolationWindowGenerated && !reverseWindowGenerated && !curveWindowGenerated && !stabilizationWindowGenerated &&
        (clip.playbackRate !== 1 || clip.keyframes?.some(point => point.volume !== undefined) || clip.volumeExtensionKeyframes?.length)) {
      throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clip.id}": âncora de fade incompatível com automação de volume ou velocidade`);
    }
    return result;
  };
  const attrs = patch.attributes;
  if (attrs && ["data-duration", "data-offset", "data-playback-rate", "data-fade-in", "data-fade-out", "data-fade-duration", "data-fade-elapsed", "data-keyframes", "data-volume-keyframes", "data-volume-elapsed", "data-volume-window-start", "data-volume-window-duration", "data-volume-extension-keyframes", "data-audio-role"].some(key => Object.hasOwn(attrs, key))) {
    const clip = flatten(loadComposition(source).clips).find(item => item.id === patch.clipId);
    const visualWindowOnly = clip?.videoPhase &&
      Object.hasOwn(attrs, "data-duration") && Object.keys(attrs).every(key => ["data-duration", "data-offset"].includes(key));
    const interpolatedWindowOnly = clip?.frameInterpolation && Object.hasOwn(attrs, "data-duration") &&
      ((!clip.reversePlayback && Object.keys(attrs).length === 1) ||
       (clip.reversePlayback && interpolationOffsetGenerated && Object.keys(attrs).every(key => ["data-duration", "data-offset"].includes(key))));
    const curveWindowOnly = clip?.speedCurve && clip.reversePlayback && curveOffsetGenerated && Object.hasOwn(attrs, "data-duration") &&
      Object.keys(attrs).every(key => ["data-duration", "data-offset"].includes(key));
    const stabilizationWindowOnly = clip?.tag === "video" && clip.videoStabilize !== undefined && !clip.reversePlayback && !clip.speedCurve && !clip.frameInterpolation &&
      Object.hasOwn(attrs, "data-duration") && Object.keys(attrs).length === 1;
    const roleOnly = Object.hasOwn(attrs, "data-audio-role") && Object.keys(attrs).every(key => ["data-audio-role", "data-volume", "data-audio-eq"].includes(key));
    if (clip?.fadeDuration !== undefined && (interpolatedWindowOnly || curveWindowOnly || stabilizationWindowOnly)) {
      const duration = attrs["data-duration"] === null ? NaN : Number(attrs["data-duration"]);
      if (!Number.isFinite(duration) || duration <= 0 || (clip.fadeElapsed ?? 0) + duration > clip.fadeDuration + 1e-9) {
        throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clip.id}": borda final fora da janela de interpolação`);
      }
    } else if (clip?.fadeDuration !== undefined && !visualWindowOnly && !roleOnly) throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clip.id}": edição incompatível com âncora de fade`);
  }
  if (!attrs || !Object.hasOwn(attrs, "data-duration")) return applyChecked(patch);
  const composition = loadComposition(source);
  const all = flatten(composition.clips);
  const clip = all.find(item => item.id === patch.clipId);
  if (!clip) return applyChecked(patch);
  const nextDuration = attrs["data-duration"];
  const oldDuration = clip.start !== undefined && clip.end !== undefined ? clip.end - clip.start : undefined;
  if (nextDuration !== null && nextDuration !== undefined && oldDuration !== undefined && Number(nextDuration) === oldDuration) return applyChecked(patch);
  const hasMotion = (composition.motion[clip.id] ?? []).length > 0;
  const hasVolume = clip.keyframes?.some(point => point.volume !== undefined) === true;
  if ((hasMotion || hasVolume) && Object.hasOwn(attrs, "data-start")) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clip.id}": altere início e duração separadamente para preservar a sincronização da automação`);
  }
  if ((hasMotion || hasVolume) && (!composition.ok || oldDuration === undefined || !Number.isFinite(oldDuration) || oldDuration <= 0)) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clip.id}": duração ou referências não resolvidas para preservar automação`);
  }
  if (hasMotion && nextDuration !== null && nextDuration !== undefined && Number(nextDuration) + (clip.animationElapsed ?? 0) > (clip.animationDuration ?? oldDuration!) + 1e-9) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clip.id}": não é possível estender a animação visual além da duração original; ajuste os keyframes ou a duração original no arquivo`);
  }
  const preserved = { ...attrs };
  if (hasVolume && clip.volumeWindowStart === undefined && clip.volumeWindowDuration === undefined) {
    preserved["data-volume-window-start"] = seconds(clip.volumeElapsed ?? 0);
    preserved["data-volume-window-duration"] = seconds(oldDuration!);
  }
  if (hasMotion) preserved["data-animation-duration"] = seconds(clip.animationDuration ?? oldDuration!);
  return applyChecked({ ...patch, attributes: preserved });
}

/** Menor pedaço que um split pode deixar de cada lado, em segundos. */
const MIN_SPLIT_PIECE = 0.001;

function seconds(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

function flatten(clips: ResolvedClip[], into: ResolvedClip[] = []): ResolvedClip[] {
  for (const clip of clips) {
    into.push(clip);
    flatten(clip.children, into);
  }
  return into;
}

function parseSource(source: string): P5Node {
  return parse(source, { sourceCodeLocationInfo: true }) as unknown as P5Node;
}

/** Campos da raiz editáveis pelo inspetor de Composição (§9d). Campo ausente não é tocado. */
export interface CompositionPatch {
  /** Segundos. `null` remove `data-duration`: a duração passa a ser derivada dos clips (§7). */
  duration?: number | null;
  width?: number;
  height?: number;
  /** `"30"` ou racional exato `"30000/1001"`; o contrato valida. */
  fps?: string;
  markers?: number[];
  frameRange?: { in: number | null; out: number | null } | null;
  audioMixer?: unknown;
  audioNormalization?: boolean;
  trackLocks?: string[];
}

/**
 * Grava `data-duration`, `data-width`, `data-height` e `data-fps` na raiz, no mesmo ponto do arquivo e sem
 * reformatar o resto. Aqui só o tipo do valor é conferido; faixa e formato (inteiro > 0, fps racional,
 * duração > 0) são do contrato, que o chamador roda sobre o resultado antes de gravar.
 */
export function editComposition(source: string, patch: CompositionPatch): string {
  const attributes: Record<string, string | null> = {};
  if (patch.duration !== undefined) {
    if (patch.duration !== null && !Number.isFinite(patch.duration)) {
      throw new EditError("E_ATTRIBUTE_INVALID", '"duration" precisa ser número em segundos ou null (derivada)');
    }
    attributes[ATTRS.duration] = patch.duration === null ? null : seconds(patch.duration);
  }
  for (const [key, name] of [["width", ATTRS.width], ["height", ATTRS.height]] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value)) throw new EditError("E_ATTRIBUTE_INVALID", `"${key}" precisa ser número`);
    attributes[name] = String(value);
  }
  if (patch.fps !== undefined) {
    if (typeof patch.fps !== "string" || patch.fps.trim() === "") {
      throw new EditError("E_ATTRIBUTE_INVALID", '"fps" precisa ser texto como "30" ou "30000/1001"');
    }
    attributes[ATTRS.fps] = patch.fps.trim();
  }
  if (patch.markers !== undefined) {
    if (!Array.isArray(patch.markers) || patch.markers.some((n) => !Number.isFinite(n) || n < 0)) throw new EditError("E_ATTRIBUTE_INVALID", "marcadores inválidos");
    attributes["data-ff-markers"] = patch.markers.length ? patch.markers.join(",") : null;
  }
  if (patch.frameRange !== undefined) {
    const range = patch.frameRange;
    if (range !== null && (!range || [range.in, range.out].some(n => n !== null && (!Number.isSafeInteger(n) || n < 0)) || (range.in !== null && range.out !== null && range.in > range.out))) throw new EditError("E_ATTRIBUTE_INVALID", "intervalo de quadros inválido");
    attributes["data-ff-frame-range"] = range === null ? null : JSON.stringify(range);
  }
  if (patch.audioMixer !== undefined) attributes["data-audio-mixer"] = JSON.stringify(patch.audioMixer);
  if (patch.audioNormalization !== undefined) attributes["data-audio-normalization"] = String(patch.audioNormalization);
  if (patch.trackLocks !== undefined) {
    const locks = validateTrackLocks(patch.trackLocks);
    attributes["data-ff-track-locks"] = locks.length ? JSON.stringify(locks) : null;
  }
  if (Object.keys(attributes).length === 0) {
    throw new EditError("E_ATTRIBUTE_INVALID", "nenhum campo da composição para editar (duration, width, height, fps)");
  }

  const root = findRoot(parseSource(source) as unknown as Parameters<typeof findRoot>[0]) as unknown as P5Node | undefined;
  const location = root?.sourceCodeLocation;
  if (root === undefined || !location?.startTag) {
    throw new EditError("E_CLIP_NOT_FOUND", "raiz da composição (data-composition-id) não encontrada no arquivo");
  }
  return applyReplacements(source, attributeReplacements(source, location.startTag, location.attrs, { clipId: "", attributes }));
}

/** Lê metadados do Studio sem modificar a composição. */
export function readCompositionMarkers(source: string): number[] {
  const root = findRoot(parseSource(source) as unknown as Parameters<typeof findRoot>[0]) as unknown as P5Node | undefined;
  const value = root && attr(root, "data-ff-markers");
  if (value === undefined) return [];
  const parts = value.split(",");
  if (parts.some((part) => !/^(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(part) || !Number.isFinite(Number(part)))) throw new EditError("E_ATTRIBUTE_INVALID", "marcadores inválidos na composição");
  return parts.map(Number);
}

export function readCompositionFrameRange(source: string): { in: number | null; out: number | null } | null {
  const root = findRoot(parseSource(source) as unknown as Parameters<typeof findRoot>[0]) as unknown as P5Node | undefined;
  const value = root && attr(root, "data-ff-frame-range");
  if (value === undefined) return null;
  let range: any;
  try { range = JSON.parse(value); } catch { throw new EditError("E_ATTRIBUTE_INVALID", "intervalo de quadros inválido"); }
  if (!range || Array.isArray(range) || Object.keys(range).sort().join(",") !== "in,out" || [range.in, range.out].some((n: unknown) => n !== null && (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)) || (range.in !== null && range.out !== null && range.in > range.out)) throw new EditError("E_ATTRIBUTE_INVALID", "intervalo de quadros inválido");
  return range;
}

function validateTrackLocks(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(key => typeof key !== "string" ||
      !/^(?:audio|video|text):(?:0|-?[1-9]\d*)$/.test(key) || !Number.isSafeInteger(Number(key.split(":")[1]))) ||
      new Set(value).size !== value.length) throw new EditError("E_ATTRIBUTE_INVALID", "bloqueios de faixa inválidos");
  return value;
}

export function readCompositionTrackLocks(source: string): string[] {
  if (!source.includes("data-ff-track-locks")) return [];
  const root = findRoot(parseSource(source) as unknown as Parameters<typeof findRoot>[0]) as unknown as P5Node | undefined;
  const value = root && attr(root, "data-ff-track-locks");
  if (value === undefined) return [];
  let locks: unknown;
  try { locks = JSON.parse(value); } catch { throw new EditError("E_ATTRIBUTE_INVALID", "bloqueios de faixa inválidos"); }
  return validateTrackLocks(locks);
}

export interface ClipLocation {
  node: P5Node;
  /** Offsets do elemento inteiro (abertura até fechamento) no arquivo. */
  start: number;
  end: number;
}

/** Ids com `data-clip-id` explícito, uma única vez, no arquivo. Só esses clips são editáveis. */
export function explicitClipIds(source: string): Set<string> {
  const seen = new Map<string, number>();
  for (const node of walk(parseSource(source).childNodes)) {
    if (node.nodeName === "#text") continue;
    const id = attr(node, "data-clip-id");
    if (id !== undefined) seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, count]) => count === 1).map(([id]) => id));
}

/** Localiza o elemento com `data-clip-id` explícito; exatamente um, senão `E_CLIP_NOT_FOUND`. */
export function locateClip(source: string, clipId: string): ClipLocation {
  const nodes = [...walk(parseSource(source).childNodes)].filter(
    (node) => node.nodeName !== "#text" && attr(node, "data-clip-id") === clipId,
  );
  if (nodes.length !== 1) {
    throw new EditError("E_CLIP_NOT_FOUND", `clip "${clipId}" precisa de data-clip-id explícito no arquivo para ser editado`);
  }
  const node = nodes[0]!;
  const location = node.sourceCodeLocation;
  if (!location) throw new EditError("E_CLIP_NOT_FOUND", `clip "${clipId}" sem localização no arquivo`);
  return { node, start: location.startOffset, end: location.endOffset };
}

/** Clip da raiz (não aninhado em sub-composição). `code` é o erro da operação; `hint` completa a frase. */
export function topLevelClip(
  composition: Composition,
  clipId: string,
  code: EditError["code"],
  hint = "edite no arquivo dela",
): ResolvedClip {
  const clip = flatten(composition.clips).find((item) => item.id === clipId);
  if (clip === undefined) throw new EditError("E_CLIP_NOT_FOUND", `clip "${clipId}" não existe`);
  if (!composition.clips.includes(clip)) {
    throw new EditError(code, `clip "${clipId}" está dentro de uma sub-composição; ${hint}`);
  }
  return clip;
}

/**
 * Clips fora de `ids` cujo `data-start` referencia o fim de algum clip de `ids`.
 * Quem for reescrito precisa ter `data-clip-id` no arquivo; senão lança `code`.
 */
export function referrersOf(all: ResolvedClip[], ids: Set<string>, source: string, code: EditError["code"]): ResolvedClip[] {
  const referrers = all.filter(
    (item) => !ids.has(item.id) && item.startExpr.kind === "reference" && ids.has(item.startExpr.refId),
  );
  const known = referrers.length > 0 ? explicitClipIds(source) : new Set<string>();
  for (const referrer of referrers) {
    if (!known.has(referrer.id)) {
      const target = referrer.startExpr.kind === "reference" ? referrer.startExpr.refId : "";
      throw new EditError(code, `clip "${referrer.id}" referencia "${target}" mas não tem data-clip-id no arquivo`);
    }
  }
  return referrers;
}

/** Remove o trecho; se a linha ficar só com espaço, remove a linha inteira. */
export function removeRange(source: string, start: number, end: number): string {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const newline = source.indexOf("\n", end);
  const lineEnd = newline === -1 ? source.length : newline;
  const alone = /^[ \t]*$/.test(source.slice(lineStart, start)) && /^[ \t\r]*$/.test(source.slice(end, lineEnd));
  if (alone) {
    const after = newline === -1 ? source.length : newline + 1;
    return source.slice(0, lineStart) + source.slice(after);
  }
  return source.slice(0, start) + source.slice(end);
}

/** Sufixo de `data-start` por referência: `" + 1.5"`, `" - 0.2"` ou vazio. */
export function refSuffix(offset: number): string {
  return offset > 0 ? ` + ${seconds(offset)}` : offset < 0 ? ` - ${seconds(-offset)}` : "";
}

/** Separa o áudio de um vídeo da raiz, sem acessar nem copiar a mídia. */
export function extractClipAudio(source: string, request: { clipId: string; newId: string }): string {
  const { clipId, newId } = request;
  const fail = (message: string): never => { throw new EditError("E_EXTRACT_AUDIO_UNSUPPORTED", message); };
  if (!/^[A-Za-z0-9_.:-]+$/.test(newId)) throw new EditError("E_ATTRIBUTE_INVALID", `id inválido: ${newId}`);
  const composition = loadComposition(source);
  if (!composition.ok) return fail("composição inválida; corrija os diagnósticos antes de separar o áudio");
  if (flatten(composition.clips).some((item) => item.id === newId) || findClips(parseSource(source), newId).length > 0) throw new EditError("E_AMBIGUOUS_CLIP", `id "${newId}" já existe`);
  const clip = topLevelClip(composition, clipId, "E_EXTRACT_AUDIO_UNSUPPORTED");
  const location = locateClip(source, clipId);
  const node = location.node;
  if (clip.tag !== "video" || clip.hasAudio !== true || !clip.mediaSrc || !attr(node, "src")) return fail("clip precisa ser vídeo com src e áudio habilitado");
  if (clip.isSubComposition || clip.children.length > 0 || (node.childNodes ?? []).some((child) => child.nodeName !== "#text" || (child.value ?? "").trim() !== "")) return fail("vídeo com filhos não é suportado");
  if (composition.audioMixer?.some((item) => item.solo === true)) return fail("desative o solo no mixer antes de separar o áudio");
  const visual = composition.audioMixer?.find((item) => item.group === "visual" && item.track === clip.track);
  const audio = composition.audioMixer?.find((item) => item.group === "audio" && item.track === clip.track);
  if ((visual?.mute ? 0 : visual?.gain ?? 1) !== (audio?.mute ? 0 : audio?.gain ?? 1)) return fail("mixer das faixas visual e de áudio altera o ganho");
  const names = ["src", "data-start", "data-duration", "data-offset", "data-playback-rate", "data-speed-curve", "data-preserve-pitch", "data-playback-reverse", "data-volume", "data-volume-keyframes", "data-volume-elapsed", "data-volume-window-start", "data-volume-window-duration", "data-volume-extension-keyframes", "data-audio-eq", "data-fade-in", "data-fade-out", "data-fade-elapsed", "data-fade-duration", "data-fade-source-padding", "data-audio-role", "data-track"];
  let attrs = names.flatMap((name) => { const value = attr(node, name); return value === undefined ? [] : [` ${name}="${escapeAttribute(value)}"`]; }).join("");
  if (clip.keyframes?.length && attr(node, "data-volume-keyframes") === undefined) attrs += ` data-volume-keyframes="${escapeAttribute(JSON.stringify(clip.keyframes))}"`;
  const element = `<audio data-clip-id="${escapeAttribute(newId)}"${attrs}></audio>`;
  const lineStart = source.lastIndexOf("\n", location.start - 1) + 1;
  const lead = source.slice(lineStart, location.start);
  const separator = /^[ \t]*$/.test(lead) ? `\n${lead}` : "";
  const inserted = source.slice(0, location.end) + separator + element + source.slice(location.end);
  const result = applyPatches(inserted, [{ clipId, attributes: { "data-has-audio": "false" } }]);
  if (!loadComposition(result).ok) return fail("separação resultaria em composição inválida");
  return result;
}

export interface MulticamEdit {
  clipId: string;
  audioId: string;
  alternate: { src: string; duration: number; shift: number };
  startWithAlternate: boolean;
  cuts: ReadonlyArray<{ time: number; id: string }>;
}

/** Cria cortes de imagem no vídeo mestre e mantém a fala em um único clip. */
export function editMulticam(source: string, request: MulticamEdit): string {
  const { clipId, audioId, alternate, startWithAlternate, cuts } = request;
  const fail = (message: string): never => { throw new EditError("E_MULTICAM_RANGE", message); };
  const { start, end, offset, playbackRate, mediaSrc, speedCurve, reversePlayback } = topLevelClip(loadComposition(source), clipId, "E_EXTRACT_AUDIO_UNSUPPORTED");
  if (start === undefined || end === undefined || !alternate.src || alternate.src === mediaSrc || !Number.isFinite(alternate.shift) ||
    !Number.isFinite(alternate.duration) || alternate.duration <= 0 || (!startWithAlternate && cuts.length === 0)) {
    return fail("selecione outra câmera e defina ao menos um trecho para ela");
  }

  const edges = [{ time: start, id: clipId }, ...cuts];
  const edits: ClipPatch[] = [];
  let useAlternate = startWithAlternate;
  for (let i = 0; i < edges.length; i++) {
    const from = edges[i]!;
    const to = edges[i + 1]?.time ?? end;
    if (!Number.isFinite(to) || to - from.time <= MIN_SPLIT_PIECE) return fail("as trocas precisam estar em ordem e dentro do vídeo");
    if (useAlternate) {
      const source = (local: number) => clipSourceTimeAt(local, playbackRate, speedCurve);
      const inPoint = offset + (reversePlayback ? source(end - start) - source(to - start) : source(from.time - start)) + alternate.shift;
      const outPoint = offset + (reversePlayback ? source(end - start) - source(from.time - start) : source(to - start)) + alternate.shift;
      if (inPoint < -0.000001 || outPoint > alternate.duration + 0.000001) return fail(`a segunda câmera não cobre o trecho de ${seconds(from.time)} s a ${seconds(to)} s`);
      edits.push({ clipId: from.id, attributes: { src: alternate.src, "data-offset": seconds(Math.max(0, inPoint)) } });
    }
    useAlternate = !useAlternate;
  }

  let result = extractClipAudio(source, { clipId, newId: audioId });
  let previousId = clipId;
  for (const { time, id } of cuts) {
    result = splitClip(result, { clipId: previousId, at: time, newId: id });
    previousId = id;
  }
  return applyPatches(result, edits);
}

/** Aplica os mesmos fades a todos os clips de áudio seguros de uma faixa. */
export function fadeAudioTrack(source: string, track: number, fadeIn: number, fadeOut: number, videoIds?: ReadonlySet<string>, replaceExisting = false): string {
  const fail = (): never => { throw new EditError("E_ATTRIBUTE_INVALID", "Faixa contém áudio ou composição incompatível com fades em lote."); };
  if (!Number.isSafeInteger(track) || ![fadeIn, fadeOut].every(n => Number.isFinite(n) && n >= 0)) return fail();
  const composition = loadComposition(source);
  const doc = parseSource(source);
  const nodes = Array.from(walk(doc.childNodes));
  if (!composition.ok || nodes.some(n => attr(n, "data-composition-src") !== undefined) || nodes.filter(n => attr(n, "data-composition-id") !== undefined).length !== 1) return fail();
  const selected = (c: typeof composition.clips[number]) => c.track === track && (videoIds ? c.tag === "video" && videoIds.has(c.id) : c.tag === "audio");
  const clips = composition.clips.filter(selected);
  if (!clips.length || flatten(composition.clips).filter(selected).length !== clips.length || (videoIds && clips.length !== videoIds.size)) return fail();
  const ids = explicitClipIds(source);
  const links = clipLinkGroups(source);
  const numericTime = (value: string | undefined) => value !== undefined && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number.isFinite(Number(value));
  for (const clip of clips) {
    if (clip.fadeDuration !== undefined || !ids.has(clip.id) || links.has(clip.id) || clip.isSubComposition || clip.children.length || clip.keyframes !== undefined || composition.motion[clip.id] !== undefined) return fail();
    const node = locateClip(source, clip.id).node;
    if (videoIds && !replaceExisting && ((attr(node, "data-fade-in") !== undefined && Number(attr(node, "data-fade-in")) !== fadeIn) || (attr(node, "data-fade-out") !== undefined && Number(attr(node, "data-fade-out")) !== fadeOut))) return fail();
    const start = attr(node, "data-start");
    const duration = attr(node, "data-duration");
    if ((start !== undefined && !numericTime(start)) || ["data-end", "data-offset"].some(name => attr(node, name) !== undefined && !numericTime(attr(node, name))) || !numericTime(duration) || fadeIn > Number(duration) || fadeOut > Number(duration) || (attr(node, "data-keyframes") !== undefined || attr(node, "data-volume-keyframes") !== undefined) || (node.childNodes ?? []).some(n => n.nodeName !== "#text" || (n.value ?? "").trim() !== "")) return fail();
  }
  const next = applyPatches(source, clips.map(clip => ({ clipId: clip.id, attributes: { "data-fade-in": String(fadeIn), "data-fade-out": String(fadeOut) } })));
  if (!loadComposition(next).ok) return fail();
  return next;
}

export interface SplitRequest {
  clipId: string;
  /** Instante do corte, em segundos desde o início da composição. */
  at: number;
  /** Id da segunda metade; precisa ser livre. */
  newId: string;
}

/**
 * Divide um clip da raiz em dois no instante `at`. A primeira metade fica com o
 * id original e perde o fade de saída; a segunda é uma cópia do elemento que
 * começa no fim da primeira (`data-start="<id>"`), perde o fade de entrada e,
 * se for mídia, avança `data-offset` pelo trecho já tocado. Quem referenciava o
 * fim do clip original passa a referenciar o fim da segunda metade, então nada
 * mais na timeline se move.
 */
export function splitClip(source: string, request: SplitRequest): string {
  const { clipId, at, newId } = request;
  if (!Number.isFinite(at)) throw new EditError("E_SPLIT_OUT_OF_RANGE", "instante do corte precisa ser número");
  if (!/^[A-Za-z0-9_.:-]+$/.test(newId)) throw new EditError("E_ATTRIBUTE_INVALID", `id inválido: ${newId}`);

  const composition = loadComposition(source);
  const all = flatten(composition.clips);
  if (all.some((clip) => clip.id === newId)) throw new EditError("E_AMBIGUOUS_CLIP", `id "${newId}" já existe`);
  const clip = topLevelClip(composition, clipId, "E_SPLIT_UNSUPPORTED", "divida no arquivo dela");
  if (clip.isSubComposition || clip.children.length > 0) {
    throw new EditError("E_SPLIT_UNSUPPORTED", `clip "${clipId}" contém outros clips; dividir copiaria a sub-timeline inteira`);
  }
  const originalNode = locateClip(source, clipId).node;
  if (attr(originalNode, "id") === clipId && PORTRAIT_PANELS.some(panel => panel.clipId === clipId) &&
      [...walk(parseSource(source).childNodes)].some(node => attr(node, "data-portrait-stack") !== undefined)) {
    throw new EditError("E_SPLIT_UNSUPPORTED", "Vincule os dois painéis do podcast antes de dividir.");
  }
  const nodes = Array.from(walk([originalNode]));
  if (nodes.some(node => node !== originalNode && attr(node, "data-transition") !== undefined)) {
    throw new EditError("E_SPLIT_UNSUPPORTED", `clip "${clipId}" tem transição em descendente; mova a transição para o clip`);
  }
  const innerMotion = nodes.some(node => node !== originalNode && ["data-enter", "data-exit", "data-emphasis", "data-camera", "data-keyframes", "data-split", "data-unit"].some(name => attr(node, name) !== undefined)) || attr(originalNode, "data-split") !== undefined;
  if (innerMotion && nodes.some(node => attr(node, "id") !== undefined)) {
    throw new EditError("E_SPLIT_UNSUPPORTED", `clip "${clipId}" contém identificador HTML; dividir duplicaria o id`);
  }
  if (innerMotion && nodes.some(node => node.nodeName === "script" || (node !== originalNode && attr(node, "data-clip-id") !== undefined))) {
    throw new EditError("E_SPLIT_UNSUPPORTED", `clip "${clipId}" contém script ou identificador interno; divisão não comprovada`);
  }
  const incoming = attr(originalNode, "data-transition") !== undefined;
  const outgoing = composition.clips.filter(other => other.startExpr.kind === "reference" && other.startExpr.refId === clipId &&
    ((explicitClipIds(source).has(other.id) && attr(locateClip(source, other.id).node, "data-transition") !== undefined) ||
      (other.startExpr.offset < 0 && (composition.motion[other.id] ?? []).some(target => target.layer === true))));
  if (clip.start === undefined || clip.end === undefined) {
    throw new EditError("E_SPLIT_UNSUPPORTED", `clip "${clipId}" não tem início e fim resolvidos`);
  }
  const partnerId = incoming && clip.startExpr.kind === "reference" ? clip.startExpr.refId : undefined;
  const partner = partnerId === undefined ? undefined : all.find(c => c.id === partnerId);
  const splitOutgoing = outgoing.filter(c => c.start === undefined || at > c.start);
  const unsupportedOutgoing = splitOutgoing.some(c => {
    if (c.start === undefined || !explicitClipIds(source).has(c.id)) return true;
    const raw = attr(locateClip(source, c.id).node, "data-transition");
    const parsed = parseMotionValue(raw ?? "");
    if (!parsed.ok) return true;
    const preset = listPresets("transition").find(item => item.name === parsed.preset);
    return preset === undefined;
  });
  if ((incoming && partner?.end === undefined) || unsupportedOutgoing) {
    throw new EditError("E_SPLIT_UNSUPPORTED", `clip "${clipId}": corte dentro de transição ou parceiro não resolvido`);
  }
  if (at <= clip.start + MIN_SPLIT_PIECE || at >= clip.end - MIN_SPLIT_PIECE) {
    throw new EditError(
      "E_SPLIT_OUT_OF_RANGE",
      `corte em ${seconds(at)}s fora do clip "${clipId}" (${seconds(clip.start)}s a ${seconds(clip.end)}s)`,
    );
  }
  let splitVideoPhase = clip.videoPhase;
  if (clip.tag === "video" && !clip.freezeFrame && !clip.speedCurve && !clip.videoPhase && !clip.frameInterpolation) {
    // O FPS da fonte pode diferir do da composição e só é conhecido na sondagem.
    splitVideoPhase = { elapsed: 0, duration: clip.end - clip.start };
  }
  const elapsed = clip.fadeElapsed ?? 0;
  const originalDuration = clip.fadeDuration ?? (clip.end - clip.start);
  const insideFade = (clip.fadeIn !== undefined && elapsed + at - clip.start < clip.fadeIn) ||
    (clip.fadeOut !== undefined && elapsed + at - clip.start > Math.max(0, originalDuration - clip.fadeOut));
  const roleWindow = clip.audioRole === "music" || clip.audioRole === "voice";
  const retimedWindow = (clip.tag === "audio" || clip.tag === "video") && (clip.playbackRate !== 1 || clip.speedCurve !== undefined);
  const stabilizationWindow = clip.tag === "video" && clip.videoStabilize !== undefined && !clip.reversePlayback && !clip.speedCurve;
  const needsWindow = roleWindow || retimedWindow || stabilizationWindow || insideFade || clip.fadeDuration !== undefined || splitVideoPhase !== undefined ||
    (clip.fadeOut !== undefined && at - clip.start < clip.fadeOut) ||
    (clip.fadeIn !== undefined && clip.end - at < clip.fadeIn);
  const anchored = needsWindow && (clip.tag === "audio" || clip.tag === "video") && (roleWindow || retimedWindow || stabilizationWindow || clip.fadeIn !== undefined || clip.fadeOut !== undefined || clip.fadeDuration !== undefined || splitVideoPhase !== undefined);
  if ((insideFade || clip.fadeDuration !== undefined) && !anchored) {
    throw new EditError("E_SPLIT_UNSUPPORTED", `clip "${clipId}": corte dentro de fade com velocidade ou automação: comportamento não comprovado`);
  }

  if (clip.keyframes !== undefined) source = migrateVolumeKeyframes(source, clipId, "separate");
  const location = locateClip(source, clipId);
  // Quem referencia o clip precisa ter id no arquivo para ser reescrito.
  const referrers = referrersOf(all, new Set([clipId]), source, "E_SPLIT_UNSUPPORTED");

  const first = at - clip.start;
  const splitSeconds = (value: number) => String(Number(value.toFixed(12)));
  const splitRefSuffix = (offset: number) => offset > 0 ? ` + ${splitSeconds(offset)}` : offset < 0 ? ` - ${splitSeconds(-offset)}` : "";
  const splitIncoming = incoming && partner?.end !== undefined && at < partner.end;
  const copyAttributes: Record<string, string | null> = {
    "data-clip-id": newId,
    "data-start": clipId,
    "data-duration": splitSeconds(clip.end - at),
    "data-fade-in": null,
    "data-transition": null,
    "data-transition-duration": null,
    "data-transition-elapsed": null,
    "data-transition-partner-trim-offset": null,
  };
  if (splitVideoPhase) {
    copyAttributes["data-video-phase-elapsed"] = String(Number((splitVideoPhase.elapsed + first).toFixed(12)));
    copyAttributes["data-video-phase-duration"] = String(splitVideoPhase.duration);
  }
  if (splitIncoming && partnerId !== undefined && partner?.end !== undefined) {
    const overlap = partner.end - clip.start;
    const transitionElapsed = clip.transitionElapsed ?? 0;
    copyAttributes["data-start"] = `${partnerId}${splitRefSuffix(-(partner.end - at))}`;
    copyAttributes["data-transition"] = attr(originalNode, "data-transition")!;
    copyAttributes["data-transition-duration"] = splitSeconds(clip.transitionDuration ?? overlap);
    copyAttributes["data-transition-elapsed"] = splitSeconds(transitionElapsed + first);
    if (clip.transitionPartnerTrimOffset !== undefined && clip.transitionPartnerTrimOffset > first) {
      copyAttributes["data-transition-partner-trim-offset"] = splitSeconds(clip.transitionPartnerTrimOffset - first);
    }
  }
  if (anchored) {
    copyAttributes["data-fade-in"] = clip.fadeIn !== undefined && elapsed + first < clip.fadeIn ? attr(originalNode, "data-fade-in") ?? null : null;
    copyAttributes["data-fade-elapsed"] = splitSeconds(elapsed + first);
    copyAttributes["data-fade-duration"] = splitSeconds(originalDuration);
  }
  if (composition.motion[clipId] !== undefined) {
    copyAttributes["data-animation-elapsed"] = splitSeconds((clip.animationElapsed ?? 0) + first);
    copyAttributes["data-animation-duration"] = splitSeconds(clip.animationDuration ?? (clip.end - clip.start));
  }
  if (clip.keyframes !== undefined) {
    copyAttributes["data-volume-elapsed"] = splitSeconds((clip.volumeElapsed ?? 0) + first);
    copyAttributes["data-volume-window-start"] = splitSeconds(clip.volumeWindowStart ?? clip.volumeElapsed ?? 0);
    copyAttributes["data-volume-window-duration"] = splitSeconds(clip.volumeWindowDuration ?? (clip.end - clip.start));
  }
  const sourceAt = (time: number) => clipSourceTimeAt(time, clip.playbackRate, clip.speedCurve);
  if ((clip.tag === "video" || clip.tag === "audio") && !clip.freezeFrame && !clip.reversePlayback) copyAttributes["data-offset"] = splitSeconds(clip.offset + sourceAt(first));
  if (clip.speedCurve) copyAttributes["data-speed-curve"] = JSON.stringify({ ...clip.speedCurve, elapsed: clip.speedCurve.elapsed + first });
  const copy = applyPatches(source.slice(location.start, location.end), [{ clipId, attributes: copyAttributes,
    ...(clip.speedCurve ? { singleQuoted: ["data-speed-curve"] } : {}) }]);

  const lineStart = source.lastIndexOf("\n", location.start - 1) + 1;
  const lead = source.slice(lineStart, location.start);
  const separator = /^[ \t]*$/.test(lead) ? `\n${lead}` : "";
  const inserted = source.slice(0, location.end) + separator + copy + source.slice(location.end);

  const firstAttributes: Record<string, string | null> = { "data-duration": splitSeconds(first), "data-fade-out": null };
  if (splitVideoPhase) {
    firstAttributes["data-video-phase-elapsed"] = String(splitVideoPhase.elapsed);
    firstAttributes["data-video-phase-duration"] = String(splitVideoPhase.duration);
  }
  if (clip.reversePlayback) firstAttributes["data-offset"] = splitSeconds(clip.offset + (clip.speedCurve ? sourceAt(clip.end - clip.start) - sourceAt(first) : (clip.end - at) * clip.playbackRate));
  if (splitIncoming && partner?.end !== undefined) {
    firstAttributes["data-transition-duration"] = splitSeconds(clip.transitionDuration ?? (partner.end - clip.start));
    firstAttributes["data-transition-elapsed"] = splitSeconds(clip.transitionElapsed ?? 0);
  }
  if (anchored) {
    firstAttributes["data-fade-out"] = clip.fadeOut !== undefined && elapsed + first > Math.max(0, originalDuration - clip.fadeOut) ? attr(originalNode, "data-fade-out") ?? null : null;
    firstAttributes["data-fade-elapsed"] = splitSeconds(elapsed);
    firstAttributes["data-fade-duration"] = splitSeconds(originalDuration);
  }
  if (composition.motion[clipId] !== undefined) {
    firstAttributes["data-animation-elapsed"] = splitSeconds(clip.animationElapsed ?? 0);
    firstAttributes["data-animation-duration"] = splitSeconds(clip.animationDuration ?? (clip.end - clip.start));
  }
  if (clip.keyframes !== undefined) {
    firstAttributes["data-volume-window-start"] = splitSeconds(clip.volumeWindowStart ?? clip.volumeElapsed ?? 0);
    firstAttributes["data-volume-window-duration"] = splitSeconds(clip.volumeWindowDuration ?? (clip.end - clip.start));
  }
  const patches: ClipPatch[] = [{ clipId, attributes: firstAttributes }];
  for (const referrer of referrers) {
    const offset = referrer.startExpr.kind === "reference" ? referrer.startExpr.offset : 0;
    const attributes: Record<string, string | null> = { "data-start": `${newId}${splitRefSuffix(offset)}` };
    if (splitOutgoing.includes(referrer)) {
      attributes["data-transition-duration"] = splitSeconds(referrer.transitionDuration ?? -offset);
      attributes["data-transition-elapsed"] = splitSeconds(referrer.transitionElapsed ?? 0);
      if (referrer.transitionPartnerTrimOffset !== undefined && referrer.start !== undefined) {
        attributes["data-transition-partner-trim-offset"] = splitSeconds(at - referrer.start);
      }
    }
    patches.push({ clipId: referrer.id, attributes });
  }
  const result = applyPatches(inserted, patches);
  if (!loadComposition(result).ok) throw new EditError("E_SPLIT_UNSUPPORTED", "divisão resultaria em composição inválida");
  return result;
}

export interface DuplicateRequest {
  clipId: string;
  /** Início da cópia, em segundos desde o começo da composição (≥ 0). */
  at: number;
  /** Id da cópia; precisa ser livre. */
  newId: string;
}

export interface DuplicateResult {
  source: string;
  /** Coisas que a cópia não carrega ou que o autor deve olhar. */
  warnings: string[];
}

/**
 * Copia um clip da raiz, com tudo o que há dentro dele, para logo depois do original (mesmo pai, mesma
 * indentação). A cópia começa em `at` (`data-start` absoluto) e ganha `data-clip-id=newId`; todo
 * descendente com id passa a `<newId>-<id>` e os `data-start` internos que apontavam para eles seguem
 * a renomeação (referência para fora da cópia fica como está). Nenhum outro clip é tocado.
 * `data-transition` da raiz não é copiado (a cópia deixa de encostar no parceiro): vira aviso.
 */
export function duplicateClip(source: string, request: DuplicateRequest): DuplicateResult {
  return copyClipMarkup(source, request);
}

function copyClipMarkup(source: string, request: DuplicateRequest, group?: {
  starts: ReadonlyMap<string, string>;
}): DuplicateResult {
  const { clipId, at, newId } = request;
  if (!Number.isFinite(at) || at < 0) throw new EditError("E_COPY_OUT_OF_RANGE", "início da cópia precisa ser um número ≥ 0");
  if (!/^[A-Za-z0-9_.:-]+$/.test(newId)) throw new EditError("E_ATTRIBUTE_INVALID", `id inválido: ${newId}`);

  const composition = loadComposition(source);
  const all = flatten(composition.clips);
  const clip = topLevelClip(composition, clipId, "E_COPY_UNSUPPORTED", "copie o clip no arquivo da sub-composição");
  const location = locateClip(source, clipId);

  const byId = new Map(all.map((item) => [item.id, item]));
  const inside = flatten([clip]);
  // Ids que a cópia cria: o da raiz vira `newId`; os dos descendentes, `<newId>-<id>`.
  const renamed = new Map<string, string>(inside.map((item) => [item.id, item.id === clipId ? newId : `${newId}-${item.id}`]));
  if (group) {
    for (const id of explicitClipIds(source.slice(location.start, location.end))) {
      if (!renamed.has(id)) renamed.set(id, `${newId}-${id}`);
    }
  }
  for (const created of renamed.values()) {
    if (all.some((item) => item.id === created) || explicitClipIds(source).has(created)) {
      throw new EditError("E_AMBIGUOUS_CLIP", `id "${created}" já existe`);
    }
  }

  const warnings: string[] = [];
  const text = source.slice(location.start, location.end);
  const snippet = parseSource(text);
  const replacements: Replacement[] = [];
  const replaceAttribute = (node: P5Node, name: string, value: string | null): void => {
    const range = node.sourceCodeLocation?.attrs?.[name];
    // Todo clip tem `data-clip-id` e `data-start` (é o que o faz clip): nada a inserir, só trocar.
    if (!range) return;
    if (value === null) {
      const start = text[range.startOffset - 1] === " " ? range.startOffset - 1 : range.startOffset;
      replacements.push({ start, end: range.endOffset, text: "" });
    } else {
      replacements.push({ start: range.startOffset, end: range.endOffset, text: `${name}="${escapeAttribute(value)}"` });
    }
  };

  const seenHtmlIds = new Set<string>();
  for (const node of walk(snippet.childNodes)) {
    if (node.nodeName === "#text") continue;
    const htmlId = attr(node, "id");
    if (htmlId !== undefined && !seenHtmlIds.has(htmlId)) {
      seenHtmlIds.add(htmlId);
      warnings.push(`id HTML duplicado: ${htmlId}`);
    }
    // O id do clip vem de `data-clip-id`, ou de `data-composition-id` quando não há o primeiro.
    const idAttribute = attr(node, "data-clip-id") !== undefined ? "data-clip-id" : attr(node, "data-composition-id") !== undefined ? "data-composition-id" : undefined;
    if (idAttribute === undefined) continue;
    const oldId = attr(node, idAttribute)!;
    const created = renamed.get(oldId);
    if (created === undefined) continue;
    replaceAttribute(node, idAttribute, created);

    if (group) {
      const start = group.starts.get(oldId);
      if (start !== undefined) replaceAttribute(node, "data-start", start);
      continue;
    }

    if (oldId === clipId) {
      replaceAttribute(node, "data-start", seconds(at));
      if (attr(node, "data-transition") !== undefined) {
        replaceAttribute(node, "data-transition", null);
        replaceAttribute(node, "data-transition-duration", null);
        replaceAttribute(node, "data-transition-elapsed", null);
        replaceAttribute(node, "data-transition-partner-trim-offset", null);
        warnings.push("transição não copiada");
      }
      continue;
    }
    const expr = byId.get(oldId)?.startExpr;
    if (expr?.kind === "reference") {
      const target = renamed.get(expr.refId);
      if (target !== undefined) replaceAttribute(node, "data-start", `${target}${refSuffix(expr.offset)}`);
    }
  }
  const copy = applyReplacements(text, replacements);

  const lineStart = source.lastIndexOf("\n", location.start - 1) + 1;
  const lead = source.slice(lineStart, location.start);
  const separator = /^[ \t]*$/.test(lead) ? `\n${lead}` : "";
  return { source: source.slice(0, location.end) + separator + copy + source.slice(location.end), warnings };
}

export interface DeleteRequest {
  clipId: string;
}

/**
 * Exclui um clip da raiz e tudo o que está dentro dele sem mover mais nada. Quem começava no fim
 * dele (`data-start="<id>"` ou `"<id> + x"`) ganha `data-start` absoluto igual ao início que já
 * tinha; se esse clip era a segunda ponta de uma transição com o excluído, `data-transition` sai
 * junto (o par deixou de existir), e o início continua o mesmo. Recusa (`E_DELETE_UNSUPPORTED`)
 * quando o cálculo atravessaria escopos: o `data-start` por referência resolve por id no arquivo
 * todo, mas o número que sai é do escopo do referenciador.
 */
export function deleteClip(source: string, request: DeleteRequest): string {
  const { clipId } = request;
  const composition = loadComposition(source);
  const all = flatten(composition.clips);
  const clip = topLevelClip(composition, clipId, "E_DELETE_UNSUPPORTED", "edite o arquivo da sub-composição");
  locateClip(source, clipId);
  const removed = new Set(flatten([clip]).map((item) => item.id));
  const referrers = referrersOf(all, removed, source, "E_DELETE_UNSUPPORTED");

  const patches: ClipPatch[] = [];
  for (const referrer of referrers) {
    const target = referrer.startExpr.kind === "reference" ? referrer.startExpr.refId : "";
    // Mesmo escopo: referenciador na raiz apontando para o próprio clip (não para um descendente).
    if (!composition.clips.includes(referrer) || target !== clipId) {
      throw new EditError(
        "E_DELETE_UNSUPPORTED",
        `clip "${referrer.id}" referencia "${target}" a partir de outro escopo; ajuste o data-start dele no arquivo antes de excluir`,
      );
    }
    if (referrer.start === undefined) {
      throw new EditError("E_DELETE_UNSUPPORTED", `clip "${referrer.id}" não tem início resolvido; corrija o contrato antes de excluir`);
    }
    const attributes: Record<string, string | null> = { "data-start": seconds(referrer.start) };
    if (attr(locateClip(source, referrer.id).node, "data-transition") !== undefined) {
      attributes["data-transition"] = null;
      attributes["data-transition-duration"] = null;
      attributes["data-transition-elapsed"] = null;
      attributes["data-transition-partner-trim-offset"] = null;
    }
    patches.push({ clipId: referrer.id, attributes });
  }

  const patched = patches.length > 0 ? applyPatches(source, patches) : source;
  const location = locateClip(patched, clipId);
  const result = removeRange(patched, location.start, location.end);
  const remaining = loadComposition(result);
  if (composition.ok && remaining.diagnostics.some(d => d.severity === "error" && d.code !== "E_DURATION_UNRESOLVED")) {
    throw new EditError("E_DELETE_UNSUPPORTED", "exclusão invalidaria uma transição ou referência dependente");
  }
  return result;
}

export interface TrimStartRequest {
  clipId: string;
  /** Novo início, em segundos no tempo da raiz (o mesmo de `clip.start`). */
  start: number;
}

/**
 * Apara o clip pela borda esquerda: o início vai para `start` e o fim fica onde estava. Em vídeo/áudio
 * `data-offset` avança `delta × data-playback-rate` (o trecho cortado é o começo da fonte); `data-start`
 * por referência continua referência, só muda o deslocamento. Motion mantém sua âncora original.
 * Como o fim não muda, quem referencia o clip não se move.
 */
export function trimClipStart(source: string, request: TrimStartRequest): string {
  const { clipId, start } = request;
  if (!Number.isFinite(start)) throw new EditError("E_TRIM_OUT_OF_RANGE", "início precisa ser número");
  const composition = loadComposition(source);
  const clip = topLevelClip(composition, clipId, "E_TRIM_UNSUPPORTED", "apare no arquivo dela");
  if (clip.isSubComposition || clip.children.length > 0) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}" contém outros clips; aparar deslocaria a sub-timeline`);
  }
  if (clip.start === undefined || clip.end === undefined) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}" não tem início e fim resolvidos; declare data-duration`);
  }
  const location = locateClip(source, clipId);
  const explicitIds = explicitClipIds(source);
  const transitionPartners = composition.clips.filter(other =>
    other.startExpr.kind === "reference" && other.startExpr.refId === clipId &&
    (explicitIds.has(other.id)
      ? attr(locateClip(source, other.id).node, "data-transition") !== undefined
      : other.startExpr.offset < 0 && (composition.motion[other.id] ?? []).some(target => target.layer === true)),
  );
  const invadedPartners = transitionPartners.filter(other => other.start !== undefined && start > other.start);
  const anonymousPartner = invadedPartners.find(other => !explicitIds.has(other.id));
  if (anonymousPartner) {
    throw new EditError("E_TRIM_UNSUPPORTED", `transição de "${anonymousPartner.id}" precisa de data-clip-id para preservar a janela`);
  }
  const isTransition = attr(location.node, "data-transition") !== undefined;
  if (isTransition && clip.startExpr.kind !== "reference") {
    throw new EditError("E_TRIM_UNSUPPORTED", "transição sem parceiro resolvido");
  }

  const maxStart = clip.end - MIN_DURATION_SECONDS;
  if (start < 0 || start > maxStart) {
    throw new EditError(
      "E_TRIM_OUT_OF_RANGE",
      `início ${seconds(start)}s fora do permitido para "${clipId}": entre 0 e ${seconds(maxStart)}s`,
    );
  }
  const delta = start - clip.start;
  if (delta === 0) return source;
  if (delta < 0 && clip.hasAudio && clip.fadeDuration === undefined && (clip.playbackRate !== 1 || clip.speedCurve !== undefined) &&
      (!clip.videoPhase || clip.videoPhase.elapsed + delta < -1e-9) &&
      (clip.reversePlayback || clip.offset + clipSourceTimeAt(delta, clip.playbackRate, clip.speedCurve) >= -1e-9)) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": extensão de áudio com velocidade alterada ainda não preserva a referência original`);
  }
  if (delta < 0 && clip.videoStabilize && (!clip.videoPhase || clip.videoPhase.elapsed + delta < -1e-9) &&
      (clip.reversePlayback || clip.offset + clipSourceTimeAt(delta, clip.playbackRate, clip.speedCurve) >= -1e-9)) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": extensão anterior à janela de estabilização ainda não preserva a trajetória`);
  }
  if (clip.frameInterpolation && delta < 0 && clip.fadeDuration === undefined) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": não há janela de interpolação anterior ao início original`);
  }
  let nextVideoPhase = clip.videoPhase;
  if (clip.tag === "video" && !clip.freezeFrame && !clip.speedCurve && !clip.frameInterpolation) {
    if (nextVideoPhase || delta > 0 || !clip.reversePlayback) {
      const elapsed = (nextVideoPhase?.elapsed ?? 0) + delta;
      if (elapsed < -1e-9 && clip.reversePlayback) throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": não há fase visual anterior ao início original`);
      nextVideoPhase = { elapsed: clip.reversePlayback ? Math.max(0, elapsed) : elapsed, duration: nextVideoPhase?.duration ?? clip.end - clip.start };
    } else if (delta < 0) {
      throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": não há fase visual anterior ao início original`);
    }
  }
  if (delta !== 0 && clip.keyframes !== undefined) {
    if ((clip.volumeElapsed ?? 0) + delta < -1e-9) throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": não há âncora para estender a automação de volume`);
    source = migrateVolumeKeyframes(source, clipId, "separate");
  }
  const fadeElapsed = (clip.fadeElapsed ?? 0) + delta;
  // Compensa somente o erro das operações em ponto flutuante, sem ocultar diferenças serializáveis.
  const fadeRoundoff = Number.EPSILON * Math.max(1, Math.abs(start), Math.abs(clip.start), Math.abs(clip.fadeElapsed ?? 0)) * 4;
  if (clip.fadeDuration !== undefined && fadeElapsed < -fadeRoundoff) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": não há âncora para estender o fade além do início original`);
  }
  const motion = composition.motion[clipId] ?? [];
  if (delta !== 0 && motion.length > 0) {
    const elapsed = (clip.animationElapsed ?? 0) + delta;
    if (elapsed < -1e-9) throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": não há âncora para estender a animação além do início original`);
  }
  const media = clip.tag === "video" || clip.tag === "audio";
  const crossesFade = media && clip.fadeDuration === undefined && delta !== 0 && ((clip.fadeIn !== undefined && clip.fadeIn > 0 && delta < clip.fadeIn) ||
      (clip.fadeOut !== undefined && clip.fadeOut > 0 && (clip.fadeOut > clip.end - clip.start || start > clip.end - clip.fadeOut)));
  const anchorReverseAudio = media && clip.hasAudio && clip.reversePlayback && !clip.speedCurve && clip.fadeDuration === undefined && delta > 0 && !clip.fadeIn && !clip.fadeOut;
  const anchorRetimedAudio = media && clip.hasAudio && !clip.reversePlayback && !clip.speedCurve && clip.playbackRate !== 1 && clip.fadeDuration === undefined && delta > 0;
  const anchorInterpolation = clip.frameInterpolation !== undefined && clip.fadeDuration === undefined && delta > 0;
  const anchorStabilization = clip.tag === "video" && clip.videoStabilize !== undefined && !clip.frameInterpolation && !clip.reversePlayback && !clip.speedCurve &&
    clip.fadeDuration === undefined && delta > 0 && !clip.volumeExtensionKeyframes?.length;
  if (clip.tag === "video" && clip.videoStabilize !== undefined && !clip.frameInterpolation && !clip.reversePlayback && !clip.speedCurve &&
      clip.fadeDuration === undefined && delta > 0 && !anchorStabilization)
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": não foi possível preservar a janela de estabilização neste aparo`);
  const anchorNewFade = (crossesFade || anchorReverseAudio || anchorRetimedAudio || anchorInterpolation || anchorStabilization) && delta > 0 && !clip.freezeFrame &&
    (!clip.reversePlayback || clip.tag === "audio" || clip.speedCurve !== undefined || nextVideoPhase !== undefined || anchorReverseAudio || anchorInterpolation) &&
    !clip.volumeExtensionKeyframes?.length && (clip.audioRole !== "voice" || anchorStabilization || anchorRetimedAudio || (clip.tag === "video" && clip.reversePlayback && clip.speedCurve !== undefined));
  if (crossesFade && !anchorNewFade) {
    throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": aparo atravessa ou desloca fade de áudio; ajuste o fade antes de aparar`);
  }
  if (anchorReverseAudio && !anchorNewFade) throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": janela de áudio invertido não comprovada`);
  if (anchorRetimedAudio && !anchorNewFade) throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": janela de áudio acelerado não comprovada`);
  if (anchorInterpolation && !anchorNewFade) throw new EditError("E_TRIM_UNSUPPORTED", `clip "${clipId}": janela de interpolação não comprovada`);
  const preciseSeconds = (value: number) => value.toFixed(12).replace(/\.?0+$/, "");
  const attributes: Record<string, string | null> = { "data-duration": preciseSeconds(clip.end - start) };
  if (nextVideoPhase && preciseSeconds(nextVideoPhase.elapsed) === "0" &&
      preciseSeconds(clip.end - start) === preciseSeconds(nextVideoPhase.duration)) {
    attributes["data-video-phase-elapsed"] = null;
    attributes["data-video-phase-duration"] = null;
  } else if (nextVideoPhase) {
    attributes["data-video-phase-elapsed"] = preciseSeconds(nextVideoPhase.elapsed);
    attributes["data-video-phase-duration"] = preciseSeconds(nextVideoPhase.duration);
  }
  if (delta !== 0 && clip.fadeDuration !== undefined) attributes["data-fade-elapsed"] = preciseSeconds(Math.max(0, fadeElapsed));
  if (clip.videoPhase && clip.fadeDuration !== undefined && !clip.fadeIn && !clip.fadeOut &&
      clip.audioRole === undefined && clip.keyframes === undefined && !clip.volumeExtensionKeyframes?.length &&
      preciseSeconds(clip.fadeDuration) === preciseSeconds(clip.videoPhase.duration) &&
      preciseSeconds(clip.fadeElapsed ?? 0) === preciseSeconds(clip.videoPhase.elapsed) &&
      preciseSeconds(Math.max(0, fadeElapsed)) === "0" && preciseSeconds(clip.end - start) === preciseSeconds(clip.fadeDuration)) {
    attributes["data-fade-elapsed"] = null;
    attributes["data-fade-duration"] = null;
  }
  if (anchorNewFade) {
    attributes["data-fade-elapsed"] = preciseSeconds(delta);
    attributes["data-fade-duration"] = preciseSeconds(clip.end - clip.start);
  }
  if (delta !== 0 && clip.keyframes !== undefined) {
    attributes["data-volume-elapsed"] = preciseSeconds(Math.max(0, (clip.volumeElapsed ?? 0) + delta));
    attributes["data-volume-window-start"] = preciseSeconds(clip.volumeWindowStart ?? clip.volumeElapsed ?? 0);
    attributes["data-volume-window-duration"] = preciseSeconds(clip.volumeWindowDuration ?? (clip.end - clip.start));
  }
  if (delta !== 0 && motion.length > 0) {
    attributes["data-animation-elapsed"] = preciseSeconds(Math.max(0, (clip.animationElapsed ?? 0) + delta));
    attributes["data-animation-duration"] = preciseSeconds(clip.animationDuration ?? (clip.end - clip.start));
  }
  if (clip.startExpr.kind === "reference") {
    const offset = clip.startExpr.offset + delta;
    const magnitude = preciseSeconds(Math.abs(offset));
    attributes["data-start"] = `${clip.startExpr.refId}${magnitude === "0" ? "" : `${offset > 0 ? " + " : " - "}${magnitude}`}`;
  } else {
    attributes["data-start"] = preciseSeconds(start);
  }
  if (isTransition && delta !== 0 && clip.startExpr.kind === "reference") {
    const overlap = -clip.startExpr.offset;
    const original = clip.transitionDuration ?? overlap;
    const elapsed = (clip.transitionElapsed ?? 0) + delta;
    if (overlap - delta <= 1e-9 || elapsed < -1e-9) {
      throw new EditError("E_TRIM_UNSUPPORTED", "corte fora da janela original da transição");
    }
    attributes["data-transition-duration"] = preciseSeconds(original);
    attributes["data-transition-elapsed"] = preciseSeconds(Math.max(0, elapsed));
    if (clip.transitionPartnerTrimOffset !== undefined) {
      const trimOffset = clip.transitionPartnerTrimOffset - delta;
      attributes["data-transition-partner-trim-offset"] = trimOffset > 0 ? preciseSeconds(trimOffset) : null;
    }
  }
  if (media) {
    if (clip.fadeDuration === undefined && !anchorNewFade && delta > 0 && clip.fadeIn !== undefined && clip.fadeIn > 0) attributes["data-fade-in"] = null;
    const offset = clip.freezeFrame || clip.reversePlayback ? clip.offset : clip.offset + clipSourceTimeAt(delta, clip.playbackRate, clip.speedCurve);
    if (offset < -1e-9) {
      const earliest = clip.start + clipTimelineTimeAt(-clip.offset, clip.playbackRate, clip.speedCurve);
      throw new EditError(
        "E_TRIM_OUT_OF_RANGE",
        `não há mídia antes do começo da fonte em "${clipId}": o início mais cedo é ${preciseSeconds(Math.max(0, earliest))}s`,
      );
    }
    attributes["data-offset"] = preciseSeconds(Math.max(0, offset));
    if (clip.speedCurve && delta !== 0) attributes["data-speed-curve"] = JSON.stringify({ ...clip.speedCurve, elapsed: clip.speedCurve.elapsed + delta });
  }
  const transitionPatches = transitionPartners.filter(other => explicitIds.has(other.id) && other.start !== undefined &&
    (start > other.start || other.transitionPartnerTrimOffset !== undefined)).map(other => ({ clipId: other.id, attributes: {
    ...(start > other.start! ? {
      "data-transition-duration": preciseSeconds(other.transitionDuration ?? (clip.end! - other.start!)),
      "data-transition-elapsed": preciseSeconds(other.transitionElapsed ?? 0),
    } : {}),
    "data-transition-partner-trim-offset": start > other.start! ? preciseSeconds(start - other.start!) : null,
  } }));
  const result = applyPatches(source, [{ clipId, attributes, ...(attributes["data-speed-curve"] ? { singleQuoted: ["data-speed-curve"] } : {}) }, ...transitionPatches]);
  if (!loadComposition(result).ok) {
    throw new EditError("E_TRIM_UNSUPPORTED", "corte resultaria em composição inválida");
  }
  return result;
}

/** Tolerância para dizer que A termina onde B começa (segundos). */
const ADJACENT_EPS = 1e-6;
const REFERENCE_ID = /^[A-Za-z0-9_.:-]+$/;

export interface TransitionRequest {
  /** Clip B, o que entra. */
  clipId: string;
  /** Preset de transição, ou `null` para remover a transição e deixar B encostado em A. */
  preset: string | null;
  /** Sobreposição em segundos (> 0); obrigatória com preset. */
  dur?: number;
  /** Chaves do preset (`dir`, `fx`...); a validação fina é do contrato. */
  params?: Record<string, string>;
}

/** Próximo `clip-N` livre entre os ids da composição e os `data-clip-id` do arquivo. */
function freeClipId(source: string, used: string[]): string {
  const taken = new Set([...used, ...[...source.matchAll(/\bdata-clip-id\s*=\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "")]);
  let n = 1;
  for (const id of taken) {
    const match = /^clip-(\d+)$/.exec(id);
    if (match) n = Math.max(n, Number(match[1]) + 1);
  }
  while (taken.has(`clip-${n}`)) n += 1;
  return `clip-${n}`;
}

/**
 * Dá `data-clip-id` ao clip sem id explícito (id automático `tag#n` não cabe em `data-start`).
 * O elemento é achado pelo próprio contrato: o candidato certo é o que, ao ganhar o id, deixa a lista de ids
 * da composição igual à original com `partner.id` trocado por `newId`.
 */
function nameClip(source: string, partner: ResolvedClip, allIds: string[], newId: string): string {
  const expected = allIds.map((id) => (id === partner.id ? newId : id));
  for (const node of walk(parseSource(source).childNodes)) {
    if (node.nodeName !== partner.tag) continue;
    if (attr(node, "data-clip-id") !== undefined || attr(node, "data-composition-id") !== undefined) continue;
    const tag = node.sourceCodeLocation?.startTag;
    if (!tag) continue;
    // Elemento vazio `<img ... />`: o atributo entra antes da barra.
    const at = source[tag.endOffset - 2] === "/" ? tag.endOffset - 2 : tag.endOffset - 1;
    const candidate = `${source.slice(0, at)} data-clip-id="${newId}"${source.slice(at)}`;
    const ids = flatten(loadComposition(candidate).clips).map((clip) => clip.id);
    if (ids.length === expected.length && ids.every((id, index) => id === expected[index])) return candidate;
  }
  throw new EditError(
    "E_CLIP_NOT_FOUND",
    `clip "${partner.id}" não tem data-clip-id e não foi possível localizá-lo no arquivo; dê um data-clip-id a ele`,
  );
}

/**
 * Liga o clip B a quem termina onde ele começa (A) por uma transição (§7b.10): B passa a começar `dur` antes
 * do fim de A (`data-start="<A> - <dur>"`) e ganha `data-transition`. Com `preset: null` a transição sai e B
 * volta a começar no fim de A. A é o clip da raiz, anterior a B no documento, que termina no início de B, ou
 * o que B já referencia numa transição existente; nenhum → `E_TRANSITION_GAP`. Se A não tem `data-clip-id`, ele
 * é gravado no mesmo resultado. Função pura: o contrato do resultado é validado por quem chama.
 */
export function applyTransition(source: string, request: TransitionRequest): string {
  const { clipId, preset } = request;
  const params = request.params ?? {};
  const composition = loadComposition(source);
  const all = flatten(composition.clips);
  const clip = topLevelClip(composition, clipId, "E_TRANSITION_GAP", "transição só entre clips da raiz");
  const location = locateClip(source, clipId);
  if (clip.start === undefined) {
    throw new EditError("E_TRANSITION_GAP", `clip "${clipId}" não tem início resolvido; corrija o contrato antes`);
  }

  // Texto do atributo, validado antes de qualquer outra coisa para não gravar lixo.
  let value: string | undefined;
  if (preset !== null) {
    const dur = request.dur;
    if (typeof dur !== "number" || !Number.isFinite(dur) || dur <= 0) {
      throw new EditError("E_ATTRIBUTE_INVALID", '"dur" da transição precisa ser um número > 0');
    }
    if (!listPresets("transition").some((item) => item.name === preset)) {
      throw new EditError(
        "E_ATTRIBUTE_INVALID",
        `"${preset}" não é um preset de transição (${listPresets("transition").map((item) => item.name).join(", ")})`,
      );
    }
    value = [preset, ...Object.entries(params).map(([key, item]) => `${key}=${item}`)].join(" ");
    const parsed = parseMotionValue(value);
    const same =
      parsed.ok &&
      parsed.preset === preset &&
      Object.keys(parsed.params).length === Object.keys(params).length &&
      Object.entries(params).every(([key, item]) => parsed.params[key] === item);
    if (!same) throw new EditError("E_ATTRIBUTE_INVALID", `parâmetros inválidos para a transição: ${JSON.stringify(params)}`);
  }

  // Parceiro A: o referenciado com sobreposição (transição existente) ou o que termina onde B começa.
  const before = composition.clips.slice(0, composition.clips.indexOf(clip));
  const expr = clip.startExpr;
  const hasTransition = attr(location.node, "data-transition") !== undefined;
  const overlapping = expr.kind === "reference" && expr.offset < 0;
  let partner: ResolvedClip | undefined;
  if (overlapping) partner = before.find((item) => item.id === expr.refId);
  partner ??= [...before]
    .reverse()
    .find((item) => item.end !== undefined && Math.abs(item.end - clip.start!) <= ADJACENT_EPS);

  if (preset === null && !hasTransition && !overlapping) return source;
  if (partner === undefined) {
    throw new EditError("E_TRANSITION_GAP", `nenhum clip termina onde "${clipId}" começa; encoste um clip nele antes de criar a transição`);
  }

  let named = source;
  let reference = partner.id;
  if (!REFERENCE_ID.test(partner.id)) {
    reference = freeClipId(source, all.map((item) => item.id));
    named = nameClip(source, partner, all.map((item) => item.id), reference);
  }

  if (preset === null) {
    return applyPatches(named, [{ clipId, attributes: { "data-transition": null, "data-transition-duration": null, "data-transition-elapsed": null, "data-transition-partner-trim-offset": null, "data-start": reference } }]);
  }
  return applyPatches(named, [
    { clipId, attributes: { "data-start": `${reference}${refSuffix(-request.dur!)}`, "data-transition": value!, "data-transition-duration": null, "data-transition-elapsed": null, "data-transition-partner-trim-offset": null } },
  ]);
}

const LINK_GROUP_ATTR = "data-ff-link-group";
const LINK_ID = /^[A-Za-z0-9_.:-]+$/;

/** Indexa os vínculos autorais, recusando escopos e IDs que não podem ser interpretados sem ambiguidade. */
function clipLinkIndex(source: string): Map<string, { id: string; node: P5Node }> {
  let duplicate = false;
  const doc = parse(source, { sourceCodeLocationInfo: true, onParseError: (error) => {
    if (error.code === "duplicate-attribute") duplicate = true;
  } }) as unknown as P5Node;
  if (duplicate) throw new EditError("E_AMBIGUOUS_CLIP", "atributo HTML duplicado");
  const composition = loadComposition(source);
  if (!composition.ok) throw new EditError("E_ATTRIBUTE_INVALID", "composição inválida; corrija o contrato antes de editar vínculos");
  const nodes = [...walk(doc.childNodes)];
  const index = new Map<string, { id: string; node: P5Node }>();
  for (const node of nodes) {
    const group = attr(node, LINK_GROUP_ATTR);
    if (group === undefined) continue;
    const id = attr(node, "data-clip-id");
    if (!LINK_ID.test(group) || !id || !LINK_ID.test(id)) throw new EditError("E_ATTRIBUTE_INVALID", "ID de grupo ou clip inválido");
    const clip = topLevelClip(composition, id, "E_ATTRIBUTE_INVALID");
    if (clip.isSubComposition || findClips(doc, id).length !== 1 || index.has(id)) throw new EditError("E_AMBIGUOUS_CLIP", `vínculo ambíguo ou em subcomposição: ${id}`);
    index.set(id, { id: group, node });
  }
  return index;
}

function selectedLinkNodes(source: string, ids: string[]): P5Node[] {
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== "string" || !LINK_ID.test(id)) || new Set(ids).size !== ids.length) throw new EditError("E_ATTRIBUTE_INVALID", "seleção de IDs inválida ou duplicada");
  const doc = parseSource(source);
  const composition = loadComposition(source);
  return ids.map((id) => {
    const matches = findClips(doc, id);
    if (matches.length !== 1 || attr(matches[0]!, "data-clip-id") !== id) throw new EditError("E_AMBIGUOUS_CLIP", `clip ausente, sem ID explícito ou ambíguo: ${id}`);
    const clip = topLevelClip(composition, id, "E_ATTRIBUTE_INVALID");
    if (clip.isSubComposition) throw new EditError("E_ATTRIBUTE_INVALID", `subcomposição não suportada: ${id}`);
    return matches[0]!;
  });
}

/** Grupos autorais indexados por ID de clip. */
export function clipLinkGroups(source: string): Map<string, string> {
  return new Map([...clipLinkIndex(source)].map(([clipId, entry]) => [clipId, entry.id]));
}

/** Retorna IDs dos membros na ordem do documento. */
export function linkedClipMembers(source: string, groupId: string): string[] {
  if (typeof groupId !== "string" || !LINK_ID.test(groupId)) throw new EditError("E_ATTRIBUTE_INVALID", "ID de grupo inválido");
  return [...clipLinkIndex(source)].filter(([, entry]) => entry.id === groupId).map(([id]) => id);
}

/** Acrescenta clips a um grupo explícito; não transfere membros de outro grupo. */
export function linkClips(source: string, ids: string[], groupId: string): string {
  if (typeof groupId !== "string" || !LINK_ID.test(groupId) || !Array.isArray(ids) || ids.length < 2) throw new EditError("E_ATTRIBUTE_INVALID", "grupo válido e ao menos dois clips são necessários");
  const index = clipLinkIndex(source);
  const nodes = selectedLinkNodes(source, ids);
  const replacements: Replacement[] = [];
  nodes.forEach((node, i) => {
    const current = index.get(ids[i]!)?.id;
    if (current !== undefined && current !== groupId) throw new EditError("E_ATTRIBUTE_INVALID", `clip "${ids[i]}" já pertence a outro grupo`);
    if (current === undefined) replacements.push(...attributeReplacements(source, node.sourceCodeLocation!.startTag!, node.sourceCodeLocation!.attrs, { clipId: ids[i]!, attributes: { [LINK_GROUP_ATTR]: groupId } }));
  });
  return applyReplacements(source, replacements);
}

/** Remove o vínculo apenas dos clips selecionados. */
export function unlinkClips(source: string, ids: string[]): string {
  clipLinkIndex(source);
  const nodes = selectedLinkNodes(source, ids);
  const replacements: Replacement[] = [];
  for (const node of nodes) {
    const range = node.sourceCodeLocation?.attrs?.[LINK_GROUP_ATTR];
    if (range) replacements.push({ start: range.startOffset, end: range.endOffset, text: "" });
  }
  return applyReplacements(source, replacements);
}

function copyTime(value: number): string {
  return value.toFixed(12).replace(/\.?0+$/, "");
}

function copyTimeReference(id: string, offset: number): string {
  if (offset === 0) return id;
  return `${id}${offset > 0 ? " + " : " - "}${copyTime(Math.abs(offset))}`;
}

/** Duplica o grupo a partir do último fim, em ordem de documento e com vínculos próprios. */
export function duplicateLinkedClips(source: string, request: {
  groupId: string;
  newGroupId: string;
  newIds: ReadonlyMap<string, string>;
  /** Início do grupo copiado; omitido duplica após o último membro. */
  at?: number;
}): DuplicateResult {
  const fail = (message: string): never => { throw new EditError("E_COPY_UNSUPPORTED", message); };
  const members = linkedClipMembers(source, request.groupId);
  if (members.length < 2) return fail("grupo precisa ter ao menos dois membros");
  if (request.newGroupId === request.groupId || linkedClipMembers(source, request.newGroupId).length) return fail("novo grupo já existente");
  if (request.newIds.size !== members.length || members.some(id => !request.newIds.has(id))) return fail("informe um novo ID para cada membro");
  const ids = members.map(id => request.newIds.get(id)!);
  if (new Set(ids).size !== ids.length) return fail("novos IDs duplicados");

  const composition = loadComposition(source);
  const roots = members.map(id => topLevelClip(composition, id, "E_COPY_UNSUPPORTED"));
  const all = flatten(composition.clips);
  const renamed = new Map<string, string>();
  for (const root of roots) {
    const id = request.newIds.get(root.id)!;
    for (const clip of flatten([root])) renamed.set(clip.id, clip === root ? id : `${id}-${clip.id}`);
  }
  if (roots.some(clip => clip.start === undefined || clip.end === undefined)) return fail("todos os membros precisam de início e fim resolvidos");
  const start = Math.min(...roots.map(clip => clip.start!));
  const end = Math.max(...roots.map(clip => clip.end!));
  if (request.at !== undefined && (!Number.isFinite(request.at) || request.at < 0)) return fail("início da cópia precisa ser um número não negativo");
  const delta = request.at === undefined ? end - start : request.at - start;
  if (composition.duration.kind === "authored" && end + delta - composition.duration.seconds > 1e-12) {
    return fail("a cópia ultrapassaria a duração fixa. Aumente a duração no painel Composição ou escolha duração derivada.");
  }

  const starts = new Map<string, string>();
  const transitions = new Set([...walk(parseSource(source).childNodes)]
    .filter(node => attr(node, "data-transition") !== undefined)
    .map(node => attr(node, "data-clip-id") ?? attr(node, "data-composition-id")));
  for (const clip of all) {
    if (!renamed.has(clip.id)) continue;
    if (clip.start === undefined) return fail(`o clip "${clip.id}" precisa de início resolvido`);
    const ref = clip.startExpr;
    const target = ref.kind === "reference" ? renamed.get(ref.refId) : undefined;
    if (transitions.has(clip.id) && target === undefined) return fail(`a transição de "${clip.id}" tem parceiro fora do grupo`);
    starts.set(clip.id, target !== undefined && ref.kind === "reference" ? copyTimeReference(target, ref.offset) : copyTime(clip.start + delta));
  }

  let next = source;
  const warnings: string[] = [];
  for (const clip of roots) {
    const copy = copyClipMarkup(next, { clipId: clip.id, at: clip.start! + delta, newId: request.newIds.get(clip.id)! }, { starts });
    next = copy.source;
    warnings.push(...copy.warnings);
  }
  next = applyPatches(next, ids.map(clipId => ({ clipId, attributes: { [LINK_GROUP_ATTR]: request.newGroupId } })));
  const copied = loadComposition(next);
  if (!copied.ok) return fail("a cópia deixaria o contrato inválido");
  const after = new Map(flatten(copied.clips).map(clip => [clip.id, clip]));
  const shifted = (before: number | undefined, after: number | undefined) =>
    before !== undefined && after !== undefined && Math.abs(after - (before + delta)) <= 1e-12 + Number.EPSILON * Math.abs(after) * 4;
  for (const clip of all) {
    const same = after.get(clip.id);
    if (!same || same.start !== clip.start || same.end !== clip.end) return fail(`a cópia alteraria o tempo de "${clip.id}"`);
    const id = renamed.get(clip.id);
    if (id === undefined) continue;
    const clone = after.get(id);
    if (!clone || !shifted(clip.start, clone.start) || !shifted(clip.end, clone.end)) {
      return fail(`não foi possível preservar o intervalo de "${clip.id}" na cópia`);
    }
  }
  return { source: next, warnings: [...new Set(warnings)] };
}

/** Atualiza os dois seletores gerados antes de copiar os painéis legados. */
function migrateLinkedPortraitPanels(source: string, members: string[]): string {
  if (PORTRAIT_PANELS.some(panel => !members.includes(panel.clipId))) return source;
  const nodes = [...walk(parseSource(source).childNodes)];
  const roots = nodes.filter(node => attr(node, "data-portrait-stack") !== undefined);
  const root = roots[0];
  if (roots.length !== 1 || !root || attr(root, "data-composition-id") !== "podcast-vertical") return source;
  const pair = PORTRAIT_PANELS.map(panel => ({
    ...panel, node: root.childNodes?.find(node => node.nodeName === "video" && attr(node, "data-clip-id") === panel.clipId),
  }));
  if (pair.some(panel => !panel.node || attr(panel.node, "id") !== panel.clipId || attr(panel.node, "data-portrait-panel") !== undefined)) return source;
  const styles = nodes.filter(node => node.nodeName === "style").flatMap(node => node.childNodes ?? []);
  if (nodes.some(node => node.nodeName === "script" || (node.nodeName === "link" && /\bstylesheet\b/i.test(attr(node, "rel") ?? ""))) ||
      styles.some(style => /@import|\\/i.test(style.value ?? ""))) return source;

  const edits: Replacement[] = [];
  for (const { clipId, position, top } of pair) {
    const selector = `#${clipId}`;
    const rule = `${selector}{top:${top}}`;
    const style = styles.find(node => node.value?.includes(rule));
    const location = style?.sourceCodeLocation;
    if (!location || source.split(selector).length !== 2) return source;
    const offset = source.slice(location.startOffset, location.endOffset).indexOf(rule);
    if (offset === -1) return source;
    const start = location.startOffset + offset;
    // :is mantém a especificidade anterior do seletor de ID.
    edits.push({ start, end: start + selector.length, text: `:is(${selector},[data-portrait-panel="${position}"])` });
  }
  const css = applyReplacements(source, edits);
  return applyPatches(css, pair.map(({ clipId, position }) => ({ clipId, attributes: { id: null, "data-portrait-panel": position } })));
}

/** Divide todos os membros de um grupo no mesmo instante absoluto. */
export function splitLinkedClips(source: string, request: { groupId: string; at: number; newGroupId: string; newIds: Record<string, string> }): string {
  const members = linkedClipMembers(source, request.groupId);
  const fail = (message: string): never => { throw new EditError("E_SPLIT_UNSUPPORTED", message); };
  if (members.length < 2) return fail("grupo precisa ter ao menos dois membros");
  if (!LINK_ID.test(request.newGroupId) || request.newGroupId === request.groupId || linkedClipMembers(source, request.newGroupId).length) return fail("novo grupo inválido ou já existente");
  if (!request.newIds || Object.keys(request.newIds).length !== members.length || members.some(id => !Object.hasOwn(request.newIds, id))) return fail("informe um novo ID para cada membro");
  const ids = members.map(id => request.newIds[id]!);
  if (ids.some(id => typeof id !== "string" || !LINK_ID.test(id)) || new Set(ids).size !== ids.length) return fail("novos IDs inválidos ou duplicados");
  source = migrateLinkedPortraitPanels(source, members);
  const composition = loadComposition(source);
  const all = flatten(composition.clips);
  if (ids.some(id => all.some(c => c.id === id) || explicitClipIds(source).has(id))) return fail("novo ID já existe");
  for (const id of members) {
    const clip = topLevelClip(composition, id, "E_SPLIT_UNSUPPORTED");
    const node = locateClip(source, id).node;
    if ((clip.tag !== "audio" && clip.tag !== "video") || clip.isSubComposition || clip.children.length || (node.childNodes ?? []).some(child => child.nodeName !== "#text" || (child.value ?? "").trim())) return fail(`clip "${id}" não é mídia simples`);
    if (attr(node, "id") !== undefined) return fail(`clip "${id}" usa atributo não comprovado`);
  }
  let result = source;
  for (const id of members) result = splitClip(result, { clipId: id, at: request.at, newId: request.newIds[id]! });
  result = applyPatches(result, ids.map(clipId => ({ clipId, attributes: { [LINK_GROUP_ATTR]: request.newGroupId } })));
  if (!loadComposition(result).ok) return fail("corte resultaria em composição inválida");
  return result;
}

/** Muda a direção de uma janela de mídia e de todos os seus membros sincronizados. */
export function setPlaybackDirection(source: string, clipId: string, reverse: boolean): string {
  const composition = loadComposition(source);
  const selected = topLevelClip(composition, clipId, "E_MEDIA_REVERSE_INVALID");
  const links = clipLinkGroups(source);
  const group = links.get(clipId);
  const members = group ? composition.clips.filter(clip => links.get(clip.id) === group) : [selected];
  for (const clip of members) {
    if (clip.videoPhase && Boolean(clip.reversePlayback) !== reverse) throw new EditError("E_MEDIA_REVERSE_INVALID", `"${clip.id}" possui fase visual preservada; alteração de direção ainda não é suportada`);
    if ((clip.tag !== "audio" && clip.tag !== "video") || clip.freezeFrame || clip.isSubComposition || !clip.mediaSrc ||
        clip.authoredDuration === undefined || clip.start === undefined || clip.end === undefined) {
      throw new EditError("E_MEDIA_REVERSE_INVALID", `"${clip.id}" precisa ser mídia com duração explícita e sem congelamento`);
    }
    if (Math.abs(clip.start - selected.start!) > 1e-6 || Math.abs(clip.end - selected.end!) > 1e-6) {
      throw new EditError("E_MEDIA_REVERSE_INVALID", `o vínculo de "${clip.id}" precisa usar o mesmo intervalo da timeline`);
    }
  }
  return applyPatches(source, members.filter(clip => Boolean(clip.reversePlayback) !== reverse).map(clip => ({
    clipId: clip.id, attributes: {
      "data-playback-reverse": reverse ? "true" : null,
      ...(!reverse && clip.fadeElapsed !== undefined && clip.offset < -clipSourceTimeAt(-clip.fadeElapsed, clip.playbackRate, clip.speedCurve) ?
        { "data-fade-source-padding": "true" } : {}),
    },
  })));
}

/** Muda a rampa no mesmo patch em todas as mídias do vínculo. */
export function setSpeedCurve(source: string, clipId: string, points: unknown): string {
  const code = "E_MEDIA_SPEED_CURVE_INVALID";
  const composition = loadComposition(source);
  const selected = topLevelClip(composition, clipId, code);
  const curve = points === null ? undefined : parseSpeedCurve({ points });
  if (points !== null && (curve === undefined || selected.authoredDuration === undefined ||
      Math.abs(curve.points.at(-1)!.time - selected.authoredDuration) > 1e-6)) {
    throw new EditError(code, "Defina a primeira velocidade no início, a última no fim e os pontos internos em ordem.");
  }
  const links = clipLinkGroups(source);
  const group = links.get(clipId);
  const members = group ? composition.clips.filter(clip => links.get(clip.id) === group) : [selected];
  const patches: ClipPatch[] = [];
  for (const clip of members) {
    if (clip.videoPhase) throw new EditError(code, `"${clip.id}" possui fase visual preservada; alteração da curva ainda não é suportada.`);
    if ((clip.tag !== "audio" && clip.tag !== "video") || clip.freezeFrame || clip.isSubComposition || !clip.mediaSrc ||
        clip.authoredDuration === undefined || clip.start === undefined || clip.end === undefined ||
        selected.start === undefined || selected.end === undefined ||
        Math.abs(clip.start - selected.start) > 1e-6 || Math.abs(clip.end - selected.end) > 1e-6) {
      throw new EditError(code, `"${clip.id}" precisa ser mídia com duração explícita, sem congelamento e sincronizada ao vínculo.`);
    }
    if (curve !== undefined && clip.frameInterpolation) throw new EditError(code, `Desative a interpolação de "${clip.id}" antes de aplicar a curva.`);
    const attributes: Record<string, string | null> = { "data-speed-curve": curve ? JSON.stringify(curve) : null };
    if (!clip.reversePlayback && clip.fadeElapsed !== undefined && clip.offset < -clipSourceTimeAt(-clip.fadeElapsed, clip.playbackRate, curve)) {
      attributes["data-fade-source-padding"] = "true";
    }
    patches.push({ clipId: clip.id, attributes, singleQuoted: ["data-speed-curve"] });
  }
  const next = applyPatches(source, patches);
  if (!loadComposition(next).ok) throw new EditError(code, "A curva deixaria a composição inválida.");
  return next;
}

/** Insere uma pausa no relógio de uma fonte e conserva o offset do trecho que retoma. */
export function insertFreezeFrame(source: string, clipId: string, frame: number, count: number, freshId: () => string,
  retimedHosts: ReadonlySet<string> = new Set(),
): { source: string; freezeId: string; resumeId: string } {
  const fail = (message: string): never => { throw new EditError("E_SPLIT_UNSUPPORTED", message); };
  const composition = loadComposition(source);
  if (!composition.ok || composition.duration.kind === "unresolved" ||
      !Number.isSafeInteger(frame) || frame < 0 || !Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(frame + count)) {
    return fail("informe quadro e duração válidos");
  }
  const frameSeconds = composition.fps.den / composition.fps.num;
  const at = frame * frameSeconds;
  const length = count * frameSeconds;
  // Divisão e atributos temporais arredondam para microssegundos.
  const epsilon = 2e-6;
  const selected = topLevelClip(composition, clipId, "E_SPLIT_UNSUPPORTED");
  if (selected.tag !== "video" || !selected.mediaSrc || selected.freezeFrame || selected.start === undefined ||
      selected.end === undefined || selected.end - at < frameSeconds - epsilon || at < selected.start - epsilon ||
      at >= composition.duration.seconds - epsilon || selected.children.length) {
    return fail("posicione o playhead dentro de um clip de vídeo editável");
  }
  const groups = clipLinkGroups(source);
  const priorIds = explicitClipIds(source);
  const group = groups.get(clipId);
  const members = group ? composition.clips.filter(clip => groups.get(clip.id) === group) : [selected];
  const atStart = Math.abs(at - selected.start) <= epsilon;
  for (const member of members) {
    if (member.start === undefined || member.end === undefined || (member.tag !== "audio" && member.tag !== "video") ||
        member.end - at < frameSeconds - epsilon || (atStart ? Math.abs(member.start - at) > epsilon : member.start >= at - epsilon)) {
      return fail("os clips vinculados precisam cobrir juntos o ponto da pausa");
    }
    if ([...walk([locateClip(source, member.id).node])].some(node => attr(node, "id") !== undefined || node.nodeName === "script")) {
      return fail(`o congelamento duplicaria identificador HTML ou script de "${member.id}"`);
    }
  }
  for (const clip of composition.clips) {
    if (clip.start === undefined || clip.end === undefined) return fail("resolva a duração de todos os clips antes de congelar");
    if (clip.startExpr.kind !== "reference" || !priorIds.has(clip.id) ||
        attr(locateClip(source, clip.id).node, "data-transition") === undefined) continue;
    const partnerId = clip.startExpr.refId;
    const partner = composition.clips.find(item => item.id === partnerId);
    if (partner?.end !== undefined && clip.start <= at + epsilon && partner.end > at + epsilon) {
      return fail(`o ponto da pausa está dentro da transição de "${clip.id}"`);
    }
  }
  let next = source;
  let resumeId = clipId;
  if (!atStart && group) {
    const newIds = Object.fromEntries(members.map(member => [member.id, freshId()]));
    resumeId = newIds[clipId]!;
    next = splitLinkedClips(source, { groupId: group, at, newGroupId: freshId(), newIds });
  } else if (!atStart) {
    resumeId = freshId();
    next = splitClip(source, { clipId, at, newId: resumeId });
  }
  const separated = loadComposition(next);
  const moved = (clip: ResolvedClip) => clip.start! >= at - epsilon;
  const extended = (clip: ResolvedClip) => !moved(clip) && retimedHosts.has(clip.id) && clip.end! > at + epsilon;
  const roots = new Map(separated.clips.map(clip => [clip.id, clip]));
  const explicit = explicitClipIds(next);
  const separatedGroups = clipLinkGroups(next);
  const movesByGroup = new Map<string, boolean>();
  for (const [id, linked] of separatedGroups) {
    const moves = moved(roots.get(id)!);
    if (movesByGroup.has(linked) && movesByGroup.get(linked) !== moves) return fail(`a pausa deslocaria apenas parte do vínculo de "${id}"`);
    movesByGroup.set(linked, moves);
  }
  const patches: ClipPatch[] = [];
  for (const clip of separated.clips) {
    const expr = clip.startExpr;
    const delta = moved(clip) ? length : 0;
    const attributes: Record<string, string> = {};
    if (extended(clip)) {
      if (!clip.isSubComposition || !explicit.has(clip.id)) return fail(`faixa de legendas "${clip.id}" inválida`);
      attributes["data-duration"] = seconds(clip.end! - clip.start! + length);
    }
    if (expr.kind === "absolute") {
      if (delta !== 0) {
        if (!explicit.has(clip.id)) return fail(`dê um ID explícito ao clip "${clip.id}" antes de deslocar`);
        attributes["data-start"] = seconds(clip.start! + delta);
      }
    } else {
      const partner = roots.get(expr.refId);
      const adjustment = delta - (partner && (moved(partner) || extended(partner)) ? length : 0);
      if (adjustment !== 0) {
        if (!partner || !explicit.has(clip.id)) return fail(`o clip "${clip.id}" depende de tempo de outro escopo`);
        if (attr(locateClip(next, clip.id).node, "data-transition") !== undefined) return fail(`a pausa alteraria a transição de "${clip.id}"`);
        attributes["data-start"] = `${expr.refId}${refSuffix(expr.offset + adjustment)}`;
      }
    }
    if (Object.keys(attributes).length) patches.push({ clipId: clip.id, attributes });
  }
  next = applyPatches(next, patches);
  const freezeId = freshId();
  const resume = roots.get(resumeId)!;
  const resumeDuration = resume.end! - resume.start!;
  const freezeCurve = visualSpeedCurve(resume);
  const freezeWindow = freezeCurve && curveFrameWindow(resumeDuration, resume.offset, freezeCurve, resume.reversePlayback === true, composition.fps);
  const holdOffset = freezeWindow ? seconds((resume.reversePlayback ? freezeWindow.last : freezeWindow.first) * frameSeconds) : resume.reversePlayback ?
    seconds((Math.round(resume.offset / frameSeconds) + Math.max(0, Math.ceil(resumeDuration * resume.playbackRate / frameSeconds - 1e-9) - 1)) * frameSeconds) : undefined;
  next = duplicateClip(next, { clipId: resumeId, at, newId: freezeId }).source;
  next = migrateVolumeKeyframes(next, freezeId, "separate");
  next = applyPatches(next, [{ clipId: freezeId, attributes: {
    "data-freeze-frame": "true", "data-duration": seconds(length), "data-has-audio": "false", "data-ff-link-group": null,
    ...(holdOffset === undefined ? {} : { "data-offset": holdOffset }),
    "data-playback-reverse": null, "data-speed-curve": null, "data-video-phase-elapsed": null, "data-video-phase-duration": null,
    "data-frame-interpolation": null, "data-video-stabilize": null, "data-audio-role": null,
    "data-fade-in": null, "data-fade-out": null, "data-fade-elapsed": null, "data-fade-duration": null,
    "data-fade-source-padding": null,
    "data-volume-keyframes": null, "data-volume-window-start": null, "data-volume-window-duration": null,
    "data-volume-elapsed": null, "data-volume-extension-keyframes": null,
    "data-ff-label": "Quadro congelado",
  } }]);
  const markers = readCompositionMarkers(source);
  const range = readCompositionFrameRange(source);
  const moveFrame = (index: number | null) => index !== null && index >= frame ? index + count : index;
  const properties: CompositionPatch = {
    ...(composition.duration.kind === "authored" ? { duration: composition.duration.seconds + length } : {}),
    ...(markers.length ? { markers: markers.map(time => time >= at - epsilon ? time + length : time) } : {}),
    ...(range ? { frameRange: { in: moveFrame(range.in), out: moveFrame(range.out) } } : {}),
  };
  if (Object.keys(properties).length) next = editComposition(next, properties);
  const after = loadComposition(next);
  const hold = after.clips.find(clip => clip.id === freezeId);
  if (!after.ok || !hold?.freezeFrame || hold.hasAudio || hold.offset !== (holdOffset === undefined ? resume.offset : Number(holdOffset))) {
    return fail("a pausa deixaria a composição inválida");
  }
  const afterGroups = clipLinkGroups(next);
  if (afterGroups.size !== separatedGroups.size || [...afterGroups].some(([id, key]) => separatedGroups.get(id) !== key)) {
    return fail("a pausa alteraria um vínculo de mídia");
  }
  for (const [id, clip] of roots) {
    const target = after.clips.find(item => item.id === id);
    const delta = moved(clip) ? length : 0;
    const children = flatten(clip.children);
    if (!target || target.start === undefined || target.end === undefined ||
        Math.abs(target.start - clip.start! - delta) > epsilon ||
        Math.abs(target.end - clip.end! - delta - (extended(clip) ? length : 0)) > epsilon ||
        target.offset !== clip.offset || target.playbackRate !== clip.playbackRate ||
        flatten(target.children).some((child, i) => child.start !== children[i]?.start)) {
      return fail(`a pausa alteraria a janela de origem de "${id}"`);
    }
  }
  return { source: next, freezeId, resumeId };
}

/** Remove um intervalo da timeline e fecha a lacuna em todas as faixas. */
export function removeTimelineInterval(source: string, start: number, end: number, freshId: () => string, retimedHosts: ReadonlySet<string> = new Set()): string {
  const fail = (message: string): never => { throw new EditError("E_SPLIT_UNSUPPORTED", message); };
  const before = loadComposition(source);
  const epsilon = 1e-9;
  if (!before.ok || before.duration.kind === "unresolved" || !Number.isFinite(start) || !Number.isFinite(end) ||
      start < 0 || end <= start || end > before.duration.seconds + epsilon || end - start >= before.duration.seconds - epsilon) {
    return fail("intervalo inválido para remover da timeline");
  }
  const explicit = explicitClipIds(source);
  const duration = end - start;
  const mapTime = (time: number) => time - Math.min(duration, Math.max(0, time - start));
  const intersects = (clip: ResolvedClip) => clip.start! < end - epsilon && clip.end! > start + epsilon;
  const crosses = (clip: ResolvedClip, at: number) => clip.start! < at - epsilon && clip.end! > at + epsilon;
  for (const clip of before.clips) {
    if (clip.start === undefined || clip.end === undefined) return fail("resolva os tempos dos clips antes de remover o intervalo");
    if (clip.end > start + epsilon && !explicit.has(clip.id)) return fail(`dê um ID explícito ao clip "${clip.id}" antes de remover o intervalo`);
    if (!intersects(clip)) continue;
    if ((clip.isSubComposition || clip.children.length > 0) && !retimedHosts.has(clip.id) && (crosses(clip, start) || crosses(clip, end))) {
      return fail(`o corte atravessa a subcomposição "${clip.id}"; abra sua timeline para ajustar o trecho`);
    }
    const location = locateClip(source, clip.id);
    if (!retimedHosts.has(clip.id) && (crosses(clip, start) || crosses(clip, end)) &&
        [...walk([location.node])].some(node => attr(node, "id") !== undefined || node.nodeName === "script")) {
      return fail(`o corte dividiria "${clip.id}" e duplicaria um identificador HTML ou script`);
    }
    const transition = attr(location.node, "data-transition");
    const expr = clip.startExpr;
    const partner = expr.kind === "reference" ? before.clips.find(item => item.id === expr.refId) : undefined;
    if (transition && (!partner || partner.end === undefined || partner.end > start + epsilon)) {
      return fail(`o corte atravessa a transição de "${clip.id}"`);
    }
  }
  const referenceStarts = new Map(flatten(before.clips).filter(clip => clip.start !== undefined).map(clip => [clip.id, clip.start!]));
  let result = source;
  for (const at of [end, start]) {
    const scan = loadComposition(result);
    const seenGroups = new Set<string>();
    const links = clipLinkGroups(result);
    for (const clip of scan.clips) {
      if (!crosses(clip, at) || retimedHosts.has(clip.id)) continue;
      const group = links.get(clip.id);
      if (!group) { result = splitClip(result, { clipId: clip.id, at, newId: freshId() }); continue; }
      if (seenGroups.has(group)) continue;
      seenGroups.add(group);
      const members = scan.clips.filter(member => links.get(member.id) === group);
      if (members.some(member => !crosses(member, at))) return fail(`o corte atravessa apenas parte do vínculo de "${clip.id}"`);
      const newIds = Object.fromEntries(members.map(member => [member.id, freshId()]));
      result = splitLinkedClips(result, { groupId: group, at, newGroupId: freshId(), newIds });
    }
  }
  const separated = loadComposition(result);
  const plans = new Map(separated.clips.map(clip => [clip.id, {
    start: mapTime(clip.start!), end: mapTime(clip.end!), offset: clip.offset, rate: clip.playbackRate,
  }]));
  const removed = new Set(separated.clips.filter(clip => intersects(clip) &&
    (!retimedHosts.has(clip.id) || clip.start! >= start - epsilon && clip.end! <= end + epsilon)).map(clip => clip.id));
  const separatedGroups = clipLinkGroups(result);
  for (const id of removed) {
    const group = separatedGroups.get(id);
    if (group && [...separatedGroups].some(([member, key]) => key === group && !removed.has(member))) {
      return fail(`o corte removeria apenas parte do vínculo de "${id}"`);
    }
    result = deleteClip(result, { clipId: id });
  }
  const remaining = loadComposition(result);
  const patches: ClipPatch[] = [];
  for (const clip of remaining.clips) {
    const target = plans.get(clip.id)!;
    if (retimedHosts.has(clip.id) && intersects(clip)) {
      patches.push({ clipId: clip.id, attributes: { "data-duration": copyTime(target.end - target.start) } });
    }
    const expr = clip.startExpr;
    if (expr.kind === "absolute") {
      if (Math.abs(target.start - clip.start!) > epsilon) patches.push({ clipId: clip.id, attributes: { "data-start": copyTime(target.start) } });
      continue;
    }
    const reference = plans.get(expr.refId);
    if (!reference) {
      if (Math.abs(target.start - clip.start!) > epsilon) return fail(`o clip "${clip.id}" depende de um tempo de outro escopo`);
      continue;
    }
    const offset = target.start - reference.end;
    if (Math.abs(offset - expr.offset) > epsilon) {
      patches.push({ clipId: clip.id, attributes: { "data-start": copyTimeReference(expr.refId, offset) } });
    }
  }
  result = applyPatches(result, patches);
  const markers = readCompositionMarkers(source);
  const range = readCompositionFrameRange(source);
  const frame = (index: number | null) => index === null ? null : Math.round(mapTime(index * before.fps.den / before.fps.num) * before.fps.num / before.fps.den);
  const properties: CompositionPatch = {
    ...(before.duration.kind === "authored" ? { duration: before.duration.seconds - duration } : {}),
    ...(markers.length ? { markers: [...new Set(markers.map(mapTime))] } : {}),
    ...(range ? { frameRange: { in: frame(range.in), out: frame(range.out) } } : {}),
  };
  if (Object.keys(properties).length) result = editComposition(result, properties);
  const after = loadComposition(result);
  if (!after.ok || after.clips.length !== separated.clips.length - removed.size) return fail("a remoção deixaria a composição inválida");
  for (const clip of after.clips) {
    const plan = plans.get(clip.id);
    if (!plan || clip.start === undefined || clip.end === undefined || Math.abs(clip.start - plan.start) > epsilon ||
        Math.abs(clip.end - plan.end) > epsilon || clip.offset !== plan.offset || clip.playbackRate !== plan.rate) {
      return fail(`a remoção alteraria a janela de origem de "${clip.id}"`);
    }
    if (flatten(clip.children).some(child => child.start !== referenceStarts.get(child.id))) {
      return fail(`a remoção alteraria o tempo interno de "${clip.id}"`);
    }
  }
  const afterGroups = clipLinkGroups(result);
  const survivors = [...separatedGroups].filter(([id]) => !removed.has(id));
  if (afterGroups.size !== survivors.length || survivors.some(([id, group]) => afterGroups.get(id) !== group)) return fail("a remoção quebraria um vínculo de mídia");
  return result;
}
