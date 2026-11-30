// FrankFrames — proprietário. Ver LICENSE na raiz.
import { generate, parse, walk } from "css-tree";

/** Gera CSS por instância. Não altera o HTML nem libera automaticamente casos não suportados. */
export function isolateBlockCss(css: string, scopeId: string): string {
  if (!/^[a-z0-9-]+$/.test(scopeId)) throw new Error("identificador CSS inválido");
  const ast = parse(css, { onParseError: () => { throw new Error("CSS inválido"); } });
  const animations = new Map<string, string>();
  const reserved = new Set(["none", "initial", "inherit", "unset", "revert", "revert-layer", "linear", "ease", "ease-in", "ease-out", "ease-in-out", "infinite", "normal", "reverse", "alternate", "alternate-reverse", "forwards", "backwards", "both", "running", "paused", "step-start", "step-end"]);
  walk(ast, node => {
    if (node.type === "Raw") throw new Error("CSS contém sintaxe não analisada");
    if (node.type !== "Atrule") return;
    const name = node.name.toLowerCase();
    if (name === "keyframes" || name === "-webkit-keyframes") {
      if (node.prelude?.type !== "AtrulePrelude" || node.prelude.children.size !== 1 || node.prelude.children.first?.type !== "Identifier") throw new Error("nome de animação não suportado");
      const original = node.prelude.children.first.name;
      if (reserved.has(original.toLowerCase())) throw new Error("nome de animação ambíguo");
      animations.set(original, `ff-${scopeId}-${original}`);
    } else if (name !== "media" && name !== "supports") throw new Error(`regra @${name} ainda não suportada`);
  });
  walk(ast, node => {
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
    if (node.type === "TypeSelector" && /^(?:html|body)$/i.test(node.name)) throw new Error("seletor global html/body não suportado");
    if (node.type === "PseudoClassSelector" && node.name.toLowerCase() === "root") throw new Error("seletor global :root não suportado");
  });
  return `@scope ([data-ff-css-scope="${scopeId}"]) {${generate(ast)}}`;
}
