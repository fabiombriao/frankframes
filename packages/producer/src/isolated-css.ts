// FrankFrames — proprietário. Ver LICENSE na raiz.
import { generate, parse, walk } from "css-tree";
import type { CssNode } from "css-tree";
import { createHash } from "node:crypto";

/** Transforma conjuntamente folhas e atributos style de uma instância, sem alterar os originais. */
export function isolateBlockCssBundle(sheets: string[], inlineStyles: string[], scopeId: string): { sheets: string[]; inlineStyles: string[] } {
  if (!/^[a-z0-9-]+$/.test(scopeId)) throw new Error("identificador CSS inválido");
  const parseError = () => { throw new Error("CSS inválido"); };
  const stylesheets = sheets.map(css => parse(css, { onParseError: parseError }));
  const inline = inlineStyles.map(css => parse(css, { context: "declarationList", onParseError: parseError }));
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
      if (families.length !== 1 || declaration?.type !== "Declaration" || declaration.value.type !== "Value" || declaration.value.children.size !== 1) throw new Error("nome de fonte não suportado");
      const family = declaration.value.children.first;
      const value = family?.type === "Identifier" ? family.name : family?.type === "String" ? family.value : "";
      const key = value.toLowerCase();
      if (!key || ["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "initial", "inherit", "unset", "revert"].includes(key)) throw new Error("nome de fonte ambíguo");
      fonts.set(key, `ff-${scopeId}-font-${createHash("sha256").update(key).digest("hex").slice(0, 16)}`);
    } else if (name !== "media" && name !== "supports") throw new Error(`regra @${name} ainda não suportada`);
  });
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
        if (group.length !== 1) throw new Error("nome de fonte com múltiplos identificadores não suportado");
        const member = group[0]!;
        if (member.type === "Identifier") member.name = replacement;
        else if (member.type === "String") member.value = replacement;
      }
    }
    if (node.type === "Declaration" && node.property.toLowerCase() === "font" && fonts.size) {
      let unsafe = false;
      walk(node.value, child => {
        if (child.type === "Function" && ["var", "env"].includes(child.name.toLowerCase())) unsafe = true;
        if (child.type === "Identifier" && fonts.has(child.name.toLowerCase())) unsafe = true;
        if (child.type === "String" && fonts.has(child.value.toLowerCase())) unsafe = true;
      });
      if (unsafe) throw new Error("abreviação font com fonte isolada não suportada");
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
