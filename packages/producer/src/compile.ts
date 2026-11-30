// FrankFrames — proprietário. Ver LICENSE na raiz.
import { readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parse, serialize } from "parse5";
import { loadComposition, parseTimeExpr, videoOverlayStyle } from "@frankframes/contract";
import type { Composition, ResolvedClip, VideoOverlay } from "@frankframes/contract";
import { annotateMotion } from "./motion.ts";
import { applyTextFormats, collectTextFormats, TEXT_FORMAT_ATTR } from "./text-format.ts";
import { STUDIO_LAYER_ATTR } from "./edit.ts";
import { validateReservedVariableTargets } from "./variables.ts";
import { isolateBlockCssBundle } from "./isolated-css.ts";
import { expandCssImports } from "./css-imports.ts";

interface P5Node {
  nodeName: string;
  tagName?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: P5Node[];
  content?: P5Node & { childNodes: P5Node[] };
  parentNode?: P5Node;
  value?: string;
}

export const MAX_DEPTH = 20;
const MEDIA: Record<string, true> = { video: true, audio: true, img: true };

function attr(node: P5Node, name: string): string | undefined {
  for (const a of node.attrs ?? []) if (a.name === name) return a.value;
  return undefined;
}

function setAttr(node: P5Node, name: string, value: string): void {
  node.attrs ??= [];
  const existing = node.attrs.find((a) => a.name === name);
  if (existing) existing.value = value;
  else node.attrs.push({ name, value });
}

function removeAttr(node: P5Node, name: string): void {
  if (!node.attrs) return;
  node.attrs = node.attrs.filter((a) => a.name !== name);
}

function* walk(nodes: P5Node[] | undefined): Generator<P5Node> {
  for (const node of nodes ?? []) {
    yield node;
    yield* walk(node.content?.childNodes);
    yield* walk(node.childNodes);
  }
}

/**
 * Cópia profunda de um nó do parse5, com todos os campos. O serializador usa o `namespaceURI` para
 * reconhecer elemento vazio (sem ele sai `<br></br>`, que o navegador lê como dois `<br>`), o `data`
 * para o texto do comentário e o `parentNode`, religado à cópia, para não escapar `<style>`/`<script>`.
 */
function cloneNode(node: P5Node): P5Node {
  const copy: P5Node = { ...node };
  delete copy.parentNode;
  if (node.attrs) copy.attrs = node.attrs.map((a) => ({ ...a }));
  if (node.childNodes) copy.childNodes = node.childNodes.map((child) => Object.assign(cloneNode(child), { parentNode: copy }));
  if (node.content) copy.content = cloneNode(node.content) as NonNullable<P5Node["content"]>;
  return copy;
}

/** Prefixa URLs relativas com o diretório do arquivo que foi inlinado. */
function rewriteUrls(nodes: P5Node[] | undefined, prefix: string): void {
  if (prefix === "") return;
  const isExternal = (value: string): boolean => /^(?:[a-z]+:|\/|#|data:)/i.test(value);

  for (const node of walk(nodes)) {
    if (node.nodeName === "#text") continue;
    for (const name of ["src", "href", "poster", "data-src"]) {
      const value = attr(node, name);
      if (value !== undefined && !isExternal(value)) setAttr(node, name, prefix + value);
    }
    const style = attr(node, "style");
    if (style?.includes("url(")) {
      setAttr(node, "style", style.replace(/url\((['"]?)(?!data:|https?:|\/)([^'")]+)\1\)/g, `url($1${prefix}$2$1)`));
    }
  }
}

interface MergeContext {
  /** Conteúdo que vale no lugar do disco, por caminho resolvido (validar antes de gravar). */
  files: ReadonlyMap<string, string>;
  entryDir: string;
  depth: number;
  ancestors: string[];
  warnings: string[];
  annotateSource?: SourceAnnotation;
  readSource: (file: string) => Promise<string>;
  prepareSources: boolean;
  omitCaptions: boolean;
  cssScopes: { next: number };
}

export type SourceAnnotation = (html: string, file: string, host?: string) => string;

/** `<style>`, `<script>` e `<link>` do `<head>` do arquivo inlinado. */
function headAssets(document: P5Node): P5Node[] {
  const head = [...walk(document.childNodes)].find((node) => node.nodeName === "head");
  return (head?.childNodes ?? [])
    .filter((node) => ["style", "script", "link"].includes(node.nodeName))
    .map(cloneNode);
}

async function inlineNode(node: P5Node, ctx: MergeContext): Promise<void> {
  const source = attr(node, "data-composition-src");
  if (source === undefined) {
    await inlineAll(node.childNodes, ctx);
    return;
  }

  const absolute = resolve(ctx.entryDir, source);
  const relativePath = relative(ctx.entryDir, absolute);
  if (isAbsolute(source) || relativePath.startsWith("..")) {
    ctx.warnings.push(`data-composition-src fora do diretório da entrada ignorado: ${source}`);
    removeAttr(node, "data-composition-src");
    return;
  }
  if (ctx.ancestors.includes(absolute)) {
    ctx.warnings.push(`referência circular ignorada: ${source}`);
    removeAttr(node, "data-composition-src");
    return;
  }
  if (ctx.depth >= MAX_DEPTH) {
    ctx.warnings.push(`aninhamento acima de ${MAX_DEPTH} níveis ignorado em ${source}`);
    removeAttr(node, "data-composition-src");
    return;
  }

  const html = ctx.files.get(absolute) ?? (await ctx.readSource(absolute));
  const document = parse(ctx.prepareSources ? materializeSourceIds(ctx.annotateSource?.(html, absolute, attr(node, STUDIO_LAYER_ATTR)) ?? html, absolute) : (ctx.annotateSource?.(html, absolute, attr(node, STUDIO_LAYER_ATTR)) ?? html)) as unknown as P5Node;
  for (const sourceNode of walk(document.childNodes)) removeAttr(sourceNode, "data-ff-css-scope");
  const root = [...walk(document.childNodes)].find((candidate) => candidate.nodeName !== "#text" && attr(candidate, "data-composition-id") !== undefined);
  setAttr(node, "data-ff-subcomposition", "true");
  if (root && attr(root, "data-audio-mixer") !== undefined) setAttr(node, "data-audio-mixer", attr(root, "data-audio-mixer")!);
  const inlined = [...headAssets(document), ...(root?.childNodes ?? []).map(cloneNode)];
  // Legendas assinadas perdem a raiz #stage no achatamento. Transferir somente a fonte
  // evita aplicar essa regra ao #stage do projeto e mantém intacto o arquivo assinado.
  const metas = [...walk(document.childNodes)].filter((n) => n.nodeName === "meta");
  const signature = metas.filter((n) => attr(n, "name") === "frankframes:caption-css");
  const captionMeta = metas.filter((n) => attr(n, "name") === "frankframes:captions");
  const styles = inlined.filter((n) => n.nodeName === "style");
  const styleText = styles[0]?.childNodes?.[0];
  const css = styleText?.value;
  const family = css?.match(/^(      font-family: )("[^"\r\n]+", sans-serif;)$/m);
  if (root && attr(root, "id") === "stage" && signature.length === 1 && captionMeta.length === 1 && styles.length === 1 && css && family &&
      createHash("sha256").update(css).digest("hex") === attr(signature[0]!, "content")) {
    const hostStyle = attr(node, "style") ?? "";
    if (!/(?:^|;)\s*font(?:-family)?\s*:/i.test(hostStyle)) {
      setAttr(node, "style", `${hostStyle}${hostStyle.trim() && !hostStyle.trim().endsWith(";") ? ";" : ""}font-family:${family[2]}`);
    }
    styleText!.value = css.replace(family[0], "");
  }

  const innerDuration = root ? attr(root, "data-duration") : undefined;
  if (innerDuration !== undefined && attr(node, "data-duration") === undefined) setAttr(node, "data-duration", innerDuration);
  const innerStyle = root ? attr(root, "style") : undefined;
  if (innerStyle !== undefined && attr(node, "style") === undefined) setAttr(node, "style", innerStyle);

  if (attr(node, "data-ff-isolate-css") === "true") {
    const descendants = [...walk(inlined)];
    if (descendants.some(child => child.nodeName === "script" || attr(child, "data-composition-src") !== undefined)) throw new Error("isolamento CSS não suporta scripts ou subcomposições aninhadas");
    const origins = new Map<P5Node, string>();
    const readCss = async (file: string): Promise<string> => {
      const overridden = ctx.files.get(file);
      let content = overridden;
      if (content === undefined) {
        const realRoot = await realpath(ctx.entryDir);
        const realFile = await realpath(file);
        const actual = relative(realRoot, realFile);
        if (!actual || actual === ".." || actual.startsWith(`..${sep}`) || isAbsolute(actual)) throw new Error("folha CSS fora da composição");
        content = await ctx.readSource(file);
      }
      if (/<\/style/i.test(content)) throw new Error("folha CSS contém fechamento de estilo incompatível");
      return content;
    };
    for (const child of descendants.filter(item => item.nodeName === "link")) {
      const href = attr(child, "href");
      if (attr(child, "rel")?.toLowerCase() !== "stylesheet" || !href || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(href) || /[?#\\]/.test(href) || (child.attrs ?? []).some(a => !["rel", "href", "media", "type", "data-ff-origin-node"].includes(a.name)) || (attr(child, "type") && attr(child, "type") !== "text/css")) throw new Error("folha externa ou link CSS não suportado");
      const cssFile = resolve(dirname(absolute), href);
      const cssRelative = relative(ctx.entryDir, cssFile);
      if (!cssRelative || cssRelative === ".." || cssRelative.startsWith(`..${sep}`) || isAbsolute(cssRelative)) throw new Error("folha CSS fora da composição");
      const content = await expandCssImports(await readCss(cssFile), cssRelative.split(sep).join("/"), relativePath.split(sep).join("/"), path => readCss(resolve(ctx.entryDir, path)));
      child.nodeName = "style"; child.tagName = "style";
      child.attrs = (child.attrs ?? []).filter(a => a.name === "media" || a.name === "type");
      child.childNodes = [{ nodeName: "#text", value: content, parentNode: child }];
      origins.set(child, relativePath.split(sep).join("/"));
    }
    const prefix = relative(ctx.entryDir, dirname(absolute)).split(sep).join("/");
    rewriteUrls(inlined, prefix === "" ? "" : `${prefix}/`);
    const styleNodes = descendants.filter(child => child.nodeName === "style");
    const sheets = await Promise.all(styleNodes.map(async style => {
      const css = (style.childNodes ?? []).map(child => child.value ?? "").join("");
      return origins.has(style) ? css : expandCssImports(css, relativePath.split(sep).join("/"), relativePath.split(sep).join("/"), path => readCss(resolve(ctx.entryDir, path)));
    }));
    const styledNodes = [node, ...descendants].filter(child => attr(child, "style") !== undefined);
    const scopeId = `instance-${ctx.cssScopes.next++}`;
    const isolated = isolateBlockCssBundle(sheets, styledNodes.map(child => attr(child, "style")!), scopeId, styleNodes.map(style => origins.get(style) ?? relativePath.split(sep).join("/")));
    styleNodes.forEach((style, index) => { if (style.childNodes?.[0]) style.childNodes[0].value = isolated.sheets[index]; else style.childNodes = [{ nodeName: "#text", value: isolated.sheets[index], parentNode: style }]; });
    styledNodes.forEach((child, index) => setAttr(child, "style", isolated.inlineStyles[index]!));
    setAttr(node, "data-ff-css-scope", scopeId);
  } else {
    const prefix = relative(ctx.entryDir, dirname(absolute)).split(sep).join("/");
    rewriteUrls(inlined, prefix === "" ? "" : `${prefix}/`);
  }

  await inlineAll(inlined, { ...ctx, depth: ctx.depth + 1, ancestors: [...ctx.ancestors, absolute] });

  node.childNodes = [...(node.childNodes ?? []).filter((child) => child.nodeName !== "template"), ...inlined];
  removeAttr(node, "data-composition-src");
  if (ctx.omitCaptions && captionMeta.length > 0) {
    const style = attr(node, "style") ?? "";
    setAttr(node, "style", `${style}${style.trim() && !style.trimEnd().endsWith(";") ? ";" : ""}opacity:0!important`);
  }
}

async function inlineAll(nodes: P5Node[] | undefined, ctx: MergeContext): Promise<void> {
  if (!nodes) return;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    // `<template>` é inerte: o conteúdo vira nós reais do documento.
    if (node.nodeName === "template" && node.content) {
      const children = [...node.content.childNodes];
      await inlineAll(children, ctx);
      nodes.splice(i, 1, ...children);
      i += children.length - 1;
      continue;
    }
    await inlineNode(node, ctx);
  }
}

export interface MergeResult {
  html: string;
  warnings: string[];
}

/**
 * Junta sub-composições de arquivo (`data-composition-src`) e `<template>`
 * inline numa única página, reescrevendo caminhos relativos. Não resolve tempo:
 * isso é o passo de anotação, que precisa do contrato já resolvido.
 */
export async function mergeSubCompositions(
  entryHtml: string,
  entryDir: string,
  entryPath?: string,
  files: ReadonlyMap<string, string> = new Map(),
  annotateSource?: SourceAnnotation,
  readSource: (file: string) => Promise<string> = (file) => readFile(file, "utf8"),
  prepareSources = false,
  omitCaptions = false,
): Promise<MergeResult> {
  const entry = resolve(entryPath ?? resolve(entryDir, "index.html"));
  const document = parse(prepareSources ? materializeSourceIds(annotateSource?.(entryHtml, entry) ?? entryHtml, entry) : (annotateSource?.(entryHtml, entry) ?? entryHtml)) as unknown as P5Node;
  for (const sourceNode of walk(document.childNodes)) removeAttr(sourceNode, "data-ff-css-scope");
  const ctx: MergeContext = { files, readSource, prepareSources, omitCaptions, entryDir: resolve(entryDir), depth: 0, ancestors: [entry], warnings: [], cssScopes: { next: 0 },
    ...(annotateSource ? { annotateSource } : {}),
  };
  await inlineAll(document.childNodes, ctx);
  return { html: serialize(document as never), warnings: ctx.warnings };
}

/**
 * Escreve `data-clip-id` nos elementos que o contrato identifica por id gerado
 * (`<tag>#<n>`). Sem isso, o tempo anotado não teria a quem se ligar no DOM.
 */
function materializeSourceIds(html: string, source = ""): string {
  validateReservedVariableTargets(html);
  const document = parse(html) as unknown as P5Node;
  for (const node of walk(document.childNodes)) {
    removeAttr(node, "data-ff-instance-id");
    removeAttr(node, "data-ff-public-instance-id");
    removeAttr(node, "data-ff-public-local-id");
    removeAttr(node, "data-ff-start-ref");
    removeAttr(node, "data-ff-local-id");
    removeAttr(node, "data-ff-auto-id");
    removeAttr(node, "data-ff-subcomposition");
    removeAttr(node, "data-ff-template-root");
    removeAttr(node, "data-ff-origin-node");
    removeAttr(node, "data-ff-generated-id");
  }
  let originOrdinal = 0;
  for (const node of walk(document.childNodes)) if (node.tagName) setAttr(node, "data-ff-origin-node", createHash("sha256").update(JSON.stringify([source, originOrdinal++])).digest("hex"));
  const counter = { next: 0 };
  const root = [...walk(document.childNodes)].find(node => attr(node, "data-composition-id") !== undefined);

  const visit = (node: P5Node): void => {
    if (node.nodeName === "#text") return;
    if (node.nodeName === "template" && node.content) {
      const templateRoot = [...walk(node.content.childNodes)].find(child => attr(child, "data-composition-id") !== undefined);
      if (templateRoot) setAttr(templateRoot, "data-ff-template-root", "true");
    }
    if (attr(node, "data-ff-template-root") === "true") {
      for (const child of node.childNodes ?? []) visit(child);
      return;
    }
    const isCompositionRoot = node.nodeName !== "#document" && attr(node, "data-composition-id") !== undefined;
    const host = isCompositionRoot || attr(node, "data-composition-src") !== undefined;
    const timed =
      attr(node, "data-start") !== undefined ||
      (attr(node, "data-track") !== undefined && attr(node, "data-duration") !== undefined) ||
      MEDIA[node.nodeName] === true;

    if ((host || timed) && node !== root) {
      const ordinal = counter.next++;
      const raw = attr(node, "data-clip-id") ?? attr(node, "data-composition-id");
      const local = raw?.trim() || `${node.nodeName}#${ordinal}`;
      setAttr(node, "data-ff-auto-id", `${node.nodeName}#${ordinal}`);
      if (!isCompositionRoot && raw === undefined) { setAttr(node, "data-clip-id", local); setAttr(node, "data-ff-generated-id", local); }
      setAttr(node, "data-ff-local-id", local);
      setAttr(node, "data-ff-public-local-id", local);
      if (raw !== undefined && raw !== local) setAttr(node, "data-ff-instance-id", local);
    }
    if (host || !timed) {
      for (const child of node.content?.childNodes ?? []) visit(child);
      for (const child of node.childNodes ?? []) visit(child);
    }
  };

  for (const child of document.childNodes ?? []) visit(child);

  return serialize(document as never);
}

/** Detecta colisões autorais antes que os IDs privados de instância as ocultem. */
export function validateAuthoredIds(html: string, composition: Composition): void {
  const document = parse(html) as unknown as P5Node;
  const seen = new Map<string, Map<string, string>>();
  let nextScope = 0;
  const root = [...walk(document.childNodes)].find(node => attr(node, "data-composition-id") !== undefined);
  const visit = (nodes: P5Node[] | undefined, scope = "root"): void => { for (const node of nodes ?? []) {
    const transparent = attr(node, "data-ff-template-root") === "true";
    const host = !transparent && (attr(node, "data-composition-id") !== undefined || attr(node, "data-ff-subcomposition") === "true" || attr(node, "data-composition-src") !== undefined);
    const timed = !transparent && (attr(node, "data-start") !== undefined || (attr(node, "data-track") !== undefined && attr(node, "data-duration") !== undefined) || MEDIA[node.nodeName] === true);
    if (!host && !timed) { visit(node.childNodes, scope); continue; }
    const origin = attr(node, "data-ff-origin-node");
    const id = (attr(node, "data-clip-id") ?? attr(node, "data-composition-id"))?.trim();
    if (origin && id && id !== attr(node, "data-ff-generated-id")) {
      let local = seen.get(scope);
      if (!local) { local = new Map(); seen.set(scope, local); }
      const previous = local.get(id);
      if (previous && previous !== origin) {
        composition.diagnostics.push({ code: "E_DUPLICATE_ID", severity: "error", message: `id de clip duplicado: "${id}"`, clipId: id, hint: "use IDs distintos para elementos autorais diferentes" });
        composition.ok = false;
      } else local.set(id, origin);
    }
    if (host) visit(node.childNodes, attr(node, "data-ff-subcomposition") === "true" && attr(node, "data-ff-independent-scope") === "true" ? `copy-${nextScope++}` : scope);
  } };
  visit(root?.childNodes);
}

export function materializeClipIds(html: string, prepared = false): string {
  const document = parse(prepared ? html : materializeSourceIds(html)) as unknown as P5Node;
  for (const node of walk(document.childNodes)) {
    const automatic = attr(node, "data-ff-auto-id");
    if (automatic === undefined) continue;
    const raw = attr(node, "data-clip-id") ?? attr(node, "data-composition-id");
    const local = raw?.trim() || automatic;
    setAttr(node, "data-ff-local-id", local);
    removeAttr(node, "data-ff-instance-id");
    if (raw !== undefined && raw !== local) setAttr(node, "data-ff-instance-id", local);
    removeAttr(node, "data-ff-auto-id");
  }
  // Cada host expandido cria um namespace próprio sem alterar seletores CSS autorais.
  const scope = (parent: P5Node, path: string, inherited: Map<string, string>, publicPath: string[]): void => {
    const clips: P5Node[] = [];
    const gather = (nodes: P5Node[] | undefined): void => {
      for (const node of nodes ?? []) {
        const host = (attr(node, "data-composition-id") !== undefined || attr(node, "data-ff-subcomposition") === "true") && attr(node, "data-ff-template-root") !== "true";
        const timed = attr(node, "data-ff-template-root") !== "true" && (attr(node, "data-start") !== undefined || (attr(node, "data-track") !== undefined && attr(node, "data-duration") !== undefined) || MEDIA[node.nodeName] === true);
        if (host || timed) clips.push(node);
        else gather(node.childNodes);
      }
    };
    gather(parent.childNodes);
    const ids = new Map(inherited);
    for (const node of clips) {
      const authored = attr(node, "data-ff-local-id") ?? attr(node, "data-clip-id") ?? attr(node, "data-composition-id");
      if (authored === undefined) continue;
      setAttr(node, "data-ff-public-instance-id", [...publicPath, attr(node, "data-ff-public-local-id") ?? authored].map(encodeURIComponent).join("/"));
      if (path) {
        const id = "ff:" + createHash("sha256").update(JSON.stringify([path, authored])).digest("hex");
        setAttr(node, "data-ff-instance-id", id);
        ids.set(authored, id);
      } else ids.set(authored, authored);
    }
    // O contrato permite referenciar qualquer descendente do mesmo arquivo.
    const descendants = (nodes: P5Node[] | undefined, prefix: string): void => {
      for (const node of nodes ?? []) {
        const host = (attr(node, "data-composition-id") !== undefined || attr(node, "data-ff-subcomposition") === "true") && attr(node, "data-ff-template-root") !== "true";
        const timed = attr(node, "data-ff-template-root") !== "true" && (attr(node, "data-start") !== undefined || (attr(node, "data-track") !== undefined && attr(node, "data-duration") !== undefined) || MEDIA[node.nodeName] === true);
        if (host || timed) {
          const authored = attr(node, "data-ff-local-id") ?? attr(node, "data-clip-id") ?? attr(node, "data-composition-id");
          if (authored && prefix) ids.set(authored, "ff:" + createHash("sha256").update(JSON.stringify([prefix, authored])).digest("hex"));
          if (host && attr(node, "data-ff-subcomposition") !== "true") descendants(node.childNodes, prefix && authored ? ids.get(authored)! : "");
        } else descendants(node.childNodes, prefix);
      }
    };
    for (const node of clips) if (attr(node, "data-composition-id") !== undefined && attr(node, "data-ff-subcomposition") !== "true") {
      const authored = attr(node, "data-ff-local-id") ?? attr(node, "data-clip-id") ?? attr(node, "data-composition-id")!;
      descendants(node.childNodes, path ? ids.get(authored)! : "");
    }
    for (const node of clips) {
      const expression = parseTimeExpr(attr(node, "data-start"));
      if (path && expression?.kind === "reference") {
        const whole = expression.whole && ids.get(expression.whole);
        const target = whole || ids.get(expression.refId);
        if (target) setAttr(node, "data-ff-start-ref", whole || expression.offset === 0 ? target : `${target} ${expression.offset < 0 ? "-" : "+"} ${Math.abs(expression.offset)}`);
      }
      if (attr(node, "data-composition-id") !== undefined || attr(node, "data-ff-subcomposition") === "true") {
        const id = attr(node, "data-ff-instance-id") ?? attr(node, "data-ff-local-id") ?? attr(node, "data-clip-id") ?? attr(node, "data-composition-id")!;
        const nested = path || attr(node, "data-ff-subcomposition") === "true" ? id : "";
        const local = attr(node, "data-ff-local-id") ?? attr(node, "data-clip-id") ?? attr(node, "data-composition-id")!;
        scope(node, nested, ids, [...publicPath, attr(node, "data-ff-public-local-id") ?? local]);
      }
    }
  };
  const root = [...walk(document.childNodes)].find(node => attr(node, "data-composition-id") !== undefined);
  if (root) scope(root, "", new Map(), []);
  return serialize(document as never);
}

interface Timing {
  start: number;
  end?: number;
  compStart: number;
  videoOverlay?: VideoOverlay;
}

function collectTiming(clips: ResolvedClip[], compStart: number, into: Map<string, Timing>): void {
  for (const clip of clips) {
    const absoluteStart = compStart + (clip.start ?? 0);
    into.set(clip.id, {
      start: absoluteStart,
      end: clip.end === undefined ? undefined : compStart + clip.end,
      compStart,
      videoOverlay: clip.videoOverlay,
    });
    collectTiming(clip.children, absoluteStart, into);
  }
}

export interface AnnotateResult {
  html: string;
  annotations: number;
}

/**
 * Camada do clip visual (§4): `data-track` inteiro vira `z-index:<n>` no `style` do próprio clip.
 * Respeita o autor: se o `style` já declara `z-index`, nada muda. Não injeta `position`
 * (sem posicionamento o z-index não tem efeito, e o Studio avisa).
 */
function applyTrackLayer(node: P5Node): void {
  if (node.tagName === "audio") return;
  const track = attr(node, "data-track");
  if (track === undefined || !/^-?\d+$/.test(track.trim())) return;
  const style = attr(node, "style") ?? "";
  if (/(^|;)\s*z-index\s*:/i.test(style)) return;
  const base = style.trim().replace(/;+\s*$/, "");
  setAttr(node, "style", (base === "" ? "" : base + ";") + "z-index:" + Number(track.trim()));
}

function annotateDocument(document: P5Node, composition: Composition): number {
  const timings = new Map<string, Timing>();
  collectTiming(composition.clips, 0, timings);

  let annotations = 0;
  for (const node of walk(document.childNodes)) {
    if (node.nodeName === "#text") continue;
    if (attr(node, "data-ff-template-root") === "true") continue;
    const clipId = attr(node, "data-clip-id");
    const id = attr(node, "data-ff-instance-id") ?? clipId ?? attr(node, "data-composition-id");
    if (id === undefined) continue;
    const timing = timings.get(id);
    if (!timing) continue;
    if (clipId !== undefined) applyTrackLayer(node);
    if (timing.videoOverlay) {
      const base = (attr(node, "style") ?? "").trim().replace(/;+\s*$/, "");
      setAttr(node, "style", (base ? base + ";" : "") + videoOverlayStyle(timing.videoOverlay));
    }
    setAttr(node, "data-ff-start", String(Math.floor(timing.start * 1000)));
    if (timing.end !== undefined) setAttr(node, "data-ff-end", String(Math.ceil(timing.end * 1000)));
    setAttr(node, "data-ff-comp-start", String(Math.floor(timing.compStart * 1000)));
    annotations++;
  }
  return annotations;
}

/**
 * Escreve o tempo resolvido no DOM: `data-ff-start`/`data-ff-end` em ms e
 * `data-ff-comp-start` no host da sub-composição. O runtime só lê esses valores;
 * toda a decisão de tempo fica no compilador.
 *
 * Início arredonda para baixo e fim para cima: o clip nunca perde o primeiro ou
 * o último frame por causa do truncamento de milissegundo.
 */
export function annotateTiming(html: string, composition: Composition): AnnotateResult {
  const document = parse(html) as unknown as P5Node;
  const annotations = annotateDocument(document, composition);
  return { html: serialize(document as never), annotations };
}

export interface CompiledAnnotation extends AnnotateResult {
  /** Alvos que receberam `data-ff-motion`. */
  motion: number;
}

/** Tempo resolvido + motion, num parse só: o motion lê o `data-ff-comp-start` recém-escrito. */
export function annotateCompiled(html: string, composition: Composition): CompiledAnnotation {
  const parsed = parse(html);
  const document = parsed as unknown as P5Node;
  const annotations = annotateDocument(document, composition);
  const formats = html.includes(TEXT_FORMAT_ATTR) ? collectTextFormats(parsed) : undefined;
  const motion = annotateMotion(document, composition, formats);
  if (formats) applyTextFormats(formats);
  return { html: serialize(document as never), annotations, motion };
}

/** A mídia mantém a caixa CSS, mas o Chrome não pede a fonte original para capturar as camadas. */
export function layeredPage(html: string): { html: string; scripted: boolean; hasEmbeddedMedia: boolean } {
  const document = parse(html) as unknown as P5Node;
  const embeddedMediaTags = new Set(["video", "iframe", "object", "embed"]);
  let scripted = false;
  let hasEmbeddedMedia = false;
  for (const node of walk(document.childNodes)) {
    if (node.tagName !== undefined && embeddedMediaTags.has(node.tagName)) hasEmbeddedMedia = true;
    if (node.tagName === "video") {
      removeAttr(node, "src");
      removeAttr(node, "poster");
      for (const source of node.childNodes ?? []) if (source.tagName === "source") removeAttr(source, "src");
    }
    if (node.tagName === "script" || node.attrs?.some(({ name }) => name.startsWith("on"))) scripted = true;
  }
  return { html: serialize(document as never), scripted, hasEmbeddedMedia };
}

/** Conveniência do producer: merge + ids + contrato + anotação numa chamada. */
export async function compileComposition(options: {
  entryHtml: string;
  entryDir: string;
  entryPath?: string;
  mediaDurations?: Record<string, number>;
  /** Sub-composições ainda não gravadas, por caminho resolvido: valem no lugar do disco. */
  files?: ReadonlyMap<string, string>;
}): Promise<{ html: string; composition: Composition; warnings: string[]; annotations: number }> {
  const merged = await mergeSubCompositions(options.entryHtml, options.entryDir, options.entryPath, options.files, undefined, undefined, true);
  const materialized = materializeClipIds(merged.html, true);
  const composition = loadComposition(materialized, { mediaDurations: options.mediaDurations ?? {}, trustedCompiled: true });
  validateAuthoredIds(materialized, composition);
  if (!composition.ok) {
    return { html: materialized, composition, warnings: merged.warnings, annotations: 0 };
  }
  const annotated = annotateCompiled(materialized, composition);
  return { html: annotated.html, composition, warnings: merged.warnings, annotations: annotated.annotations };
}
