// FrankFrames — proprietário. Ver LICENSE na raiz.
import { generate, lexer, parse, walk } from "css-tree";
import type { CssNode } from "css-tree";
import { createHash } from "node:crypto";
import { posix } from "node:path";

/** Ajusta URLs de uma folha local que será incorporada a outro HTML do projeto. */
export function relocateStylesheetUrls(css: string, stylesheetPath: string, htmlPath: string): string {
  const origin = new URL("https://frankframes.invalid/");
  const safeBase = (path: string): URL => {
    const url = new URL(path, origin);
    if (!path || path.startsWith("/") || path.includes("\\") || url.origin !== origin.origin || url.search || url.hash) throw new Error("origem de folha CSS inválida");
    return url;
  };
  const from = safeBase(stylesheetPath), to = safeBase(htmlPath);
  const ast = parse(css, { onParseError: () => { throw new Error("CSS inválido"); } });
  walk(ast, node => {
    if (node.type === "Raw") throw new Error("CSS contém sintaxe não analisada");
    if (node.type === "Atrule" && node.name.toLowerCase() === "import") throw new Error("@import ainda não suportado");
    if (node.type !== "Url" || !node.value || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(node.value)) return;
    const destination = new URL(node.value, from);
    if (destination.origin !== origin.origin) throw new Error("URL CSS inválida");
    const relativePath = posix.relative(posix.dirname(to.pathname), destination.pathname) || posix.basename(destination.pathname);
    node.value = relativePath + destination.search + destination.hash;
  });
  return generate(ast);
}

/** Transforma conjuntamente folhas e atributos style de uma instância, sem alterar os originais. */
export function isolateBlockCssBundle(sheets: string[], inlineStyles: string[], scopeId: string, sourcePath?: string | string[]): { sheets: string[]; inlineStyles: string[] } {
  if (!/^[a-z0-9-]+$/.test(scopeId)) throw new Error("identificador CSS inválido");
  const parseError = () => { throw new Error("CSS inválido"); };
  const stylesheets = sheets.map(css => parse(css, { onParseError: parseError }));
  const inline = inlineStyles.map(css => parse(css, { context: "declarationList", onParseError: parseError }));
  if (sourcePath !== undefined) {
    const paths = Array.isArray(sourcePath) ? sourcePath : sheets.map(() => sourcePath);
    if (paths.length !== sheets.length) throw new Error("origens CSS incompletas");
    const origin = new URL("https://frankframes.invalid/");
    stylesheets.forEach((ast, index) => {
      const path = paths[index]!;
      const base = new URL(path, origin);
      if (base.origin !== origin.origin || path.startsWith("/") || path.includes("\\")) throw new Error("caminho de origem CSS inválido");
      walk(ast, node => {
      if (node.type !== "Url" || !node.value || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(node.value)) return;
      const resolved = new URL(node.value, base);
      if (resolved.origin !== origin.origin) throw new Error("URL CSS inválida");
      node.value = resolved.pathname.slice(1) + resolved.search + resolved.hash;
      });
    });
  }
  const animations = new Map<string, string>();
  const fonts = new Map<string, string>();
  const reserved = new Set(["none", "initial", "inherit", "unset", "revert", "revert-layer", "linear", "ease", "ease-in", "ease-out", "ease-in-out", "infinite", "normal", "reverse", "alternate", "alternate-reverse", "forwards", "backwards", "both", "running", "paused", "step-start", "step-end"]);
  for (const ast of stylesheets) walk(ast, node => {
    if (node.type === "Raw") throw new Error("CSS contém sintaxe não analisada");
    if (node.type !== "Atrule") return;
    const name = node.name.toLowerCase();
    if (name === "keyframes" || name === "-webkit-keyframes") {
      if (node.prelude?.type !== "AtrulePrelude" || node.prelude.children.size !== 1 || node.prelude.children.first?.type !== "Identifier") throw new Error("nome de animação não suportado");
      const original = node.prelude.children.first.name;
      if (reserved.has(original.toLowerCase())) throw new Error("nome de animação ambíguo");
      animations.set(original, `ff-${scopeId}-${original}`);
    } else if (name === "font-face") {
      if (node.prelude || !node.block) throw new Error("fonte inválida");
      const families = node.block.children.toArray().filter(child => child.type === "Declaration" && child.property.toLowerCase() === "font-family");
      const declaration = families[0];
      if (families.length !== 1 || declaration?.type !== "Declaration" || declaration.value.type !== "Value") throw new Error("nome de fonte não suportado");
      const parts = declaration.value.children.toArray();
      const value = parts.length === 1 && parts[0]?.type === "String" ? parts[0].value : parts.every(part => part.type === "Identifier") ? parts.map(part => part.type === "Identifier" ? part.name : "").join(" ") : "";
      const key = value.toLowerCase();
      if (!key || ["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "initial", "inherit", "unset", "revert"].includes(key)) throw new Error("nome de fonte ambíguo");
      fonts.set(key, `ff-${scopeId}-font-${createHash("sha256").update(key).digest("hex").slice(0, 16)}`);
    } else if (name !== "media" && name !== "supports" && name !== "layer") throw new Error(`regra @${name} ainda não suportada`);
  });
  for (const ast of stylesheets) {
    let layerDepth = 0;
    walk(ast, {
      enter(node: CssNode) {
        if (node.type === "Atrule" && node.name.toLowerCase() === "layer") {
          layerDepth++;
        }
        const layer = node as unknown as { type: string; name: string };
        // Apenas a camada externa recebe prefixo; nomes internos continuam relativos
        // a ela, inclusive quando outra regra usa a forma pontuada `externa.interna`.
        if (layer.type === "Layer" && layerDepth === 1) layer.name = `ff-${scopeId}-${layer.name}`;
      },
      leave(node: CssNode) { if (node.type === "Atrule" && node.name.toLowerCase() === "layer") layerDepth--; },
    });
  }
  for (const ast of [...stylesheets, ...inline]) walk(ast, node => {
    if (node.type === "Raw") throw new Error("CSS contém sintaxe não analisada");
    if (node.type === "Atrule" && ["keyframes", "-webkit-keyframes"].includes(node.name.toLowerCase()) && node.prelude?.type === "AtrulePrelude") {
      const name = node.prelude.children.first;
      if (name?.type === "Identifier") name.name = animations.get(name.name)!;
    }
    if (node.type === "Declaration" && /^(?:-webkit-)?animation(?:-name)?$/i.test(node.property)) {
      walk(node.value, child => {
        if (child.type === "Function" && ["var", "env"].includes(child.name.toLowerCase())) throw new Error("nome de animação dinâmico não suportado");
        if (child.type === "String") throw new Error("nome de animação entre aspas não suportado");
        if (child.type === "Identifier" && animations.has(child.name)) child.name = animations.get(child.name)!;
      });
    }
    if (node.type === "Declaration" && node.property.toLowerCase() === "font-family" && fonts.size) {
      if (node.value.type !== "Value") throw new Error("família de fonte não suportada");
      const groups: CssNode[][] = [[]];
      for (const item of node.value.children.toArray()) {
        if (item.type === "Operator" && item.value === ",") groups.push([]);
        else groups[groups.length - 1]!.push(item);
      }
      for (const group of groups) {
        if (group.some(item => item.type === "Function")) throw new Error("família de fonte dinâmica não suportada");
        const value = group.map(item => item.type === "Identifier" ? item.name : item.type === "String" ? item.value : "").join(" ");
        const replacement = fonts.get(value.toLowerCase());
        if (!replacement) continue;
        const member = group[0]!;
        if (member.type === "Identifier") member.name = replacement;
        else if (member.type === "String") member.value = replacement;
        const rest = new Set(group.slice(1));
        node.value.children.forEach((child, item, list) => { if (rest.has(child)) list.remove(item); });
      }
    }
    if (node.type === "Declaration" && node.property.toLowerCase() === "font" && fonts.size) {
      if (node.value.type !== "Value") throw new Error("abreviação font não suportada");
      const matched = lexer.matchProperty("font", node.value) as ReturnType<typeof lexer.matchProperty> & { getTrace(node: CssNode): Array<{ type: string; name: string }> | null };
      if (matched.error) throw new Error("abreviação font dinâmica ou inválida não suportada");
      const groups: CssNode[][] = [[]];
      for (const child of node.value.children.toArray()) {
        if (child.type === "Operator" && child.value === ",") { groups.push([]); continue; }
        if ((child.type === "Identifier" || child.type === "String") && matched.getTrace(child)?.some(part => part.type === "Type" && part.name === "family-name")) groups[groups.length - 1]!.push(child);
      }
      for (const group of groups) {
        const family = group.map(item => item.type === "Identifier" ? item.name : item.type === "String" ? item.value : "").join(" ");
        const replacement = fonts.get(family.toLowerCase());
        if (!replacement) continue;
        const member = group[0]!;
        if (member.type === "Identifier") member.name = replacement;
        else if (member.type === "String") member.value = replacement;
        const rest = new Set(group.slice(1));
        node.value.children.forEach((child, item, list) => { if (rest.has(child)) list.remove(item); });
      }
    }
    if (node.type === "TypeSelector" && /^(?:html|body)$/i.test(node.name)) throw new Error("seletor global html/body não suportado");
    if (node.type === "PseudoClassSelector" && node.name.toLowerCase() === "root") throw new Error("seletor global :root não suportado");
  });
  return {
    sheets: stylesheets.map(ast => `@scope ([data-ff-css-scope="${scopeId}"]) {${generate(ast)}}`),
    inlineStyles: inline.map(ast => generate(ast)),
  };
}

/** Gera CSS por instância. Não altera o HTML nem libera automaticamente casos não suportados. */
export function isolateBlockCss(css: string, scopeId: string): string {
  return isolateBlockCssBundle([css], [], scopeId).sheets[0]!;
}
