// FrankFrames — proprietário. Ver LICENSE na raiz.
import { generate, parse, walk } from "css-tree";
import { posix } from "node:path";
import { relocateStylesheetUrls } from "./isolated-css.ts";

/** Expande importações locais em ordem e mantém URLs relativas ao HTML de destino. */
export async function expandCssImports(css: string, source: string, target: string, read: (path: string) => Promise<string>): Promise<string> {
  let bytes = 0;
  const expand = async (text: string, file: string, stack: string[]): Promise<string> => {
    bytes += Buffer.byteLength(text);
    if (stack.length > 16 || bytes > 8 * 1024 * 1024) throw new Error("importações CSS excedem o limite");
    const ast = parse(text, { positions: true, onParseError: () => { throw new Error("CSS inválido"); } });
    if (ast.type !== "StyleSheet") throw new Error("folha CSS inválida");
    const top = ast.children.toArray();
    const imports = top.filter(node => node.type === "Atrule" && node.name.toLowerCase() === "import");
    let sawRule = false;
    for (const item of top) {
      if (item.type === "Atrule" && item.name.toLowerCase() === "import") {
        if (sawRule) throw new Error("@import fora da ordem suportada");
      } else sawRule = true;
    }
    walk(ast, node => {
      if (node.type === "Raw") throw new Error("CSS contém sintaxe não analisada");
      if (node.type === "Atrule" && node.name.toLowerCase() === "import" && !imports.includes(node)) throw new Error("@import aninhado inválido");
    });
    let output = "", cursor = 0;
    for (const item of imports) {
      if (item.type !== "Atrule" || !item.loc || item.block || item.prelude?.type !== "AtrulePrelude") throw new Error("@import inválido");
      const components = item.prelude.children.toArray();
      const url = components[0];
      const options = components.slice(1);
      const layer = options.find(part => (part.type === "Function" || part.type === "Identifier") && part.name.toLowerCase() === "layer");
      const support = options.find(part => part.type === "Function" && part.name.toLowerCase() === "supports");
      const media = options.find(part => part.type === "MediaQueryList");
      if (!url || (url.type !== "String" && url.type !== "Url") || options.length > 3 || options.some(part => part !== layer && part !== support && part !== media) || (layer && options.indexOf(layer) !== 0) || (support && options.indexOf(support) !== (layer ? 1 : 0)) || (media && options.indexOf(media) !== options.length - 1)) throw new Error("opções de @import não suportadas");
      let layerName: string | undefined;
      if (layer?.type === "Function") {
        const parts = layer.children.toArray();
        if (parts.length !== 1 || (parts[0] as unknown as { type: string })?.type !== "Layer") throw new Error("camada de @import inválida");
        layerName = generate(parts[0]!);
      }
      let condition: string | undefined;
      if (support?.type === "Function") {
        const parts = support.children.toArray();
        if (parts.length !== 1 || !["Declaration", "Condition", "Function"].includes(parts[0]!.type)) throw new Error("condição supports não suportada");
        condition = parts[0]!.type === "Declaration" ? `(${generate(parts[0]!)})` : generate(parts[0]!);
      }
      const href = url.value;
      if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(href) || /[?#\\]/.test(href)) throw new Error("@import deve apontar para folha local");
      const resolved = posix.normalize(posix.join(posix.dirname(file), href));
      if (!resolved || resolved === ".." || resolved.startsWith("../") || resolved.startsWith("/")) throw new Error("@import fora da composição");
      if (stack.includes(resolved)) throw new Error("ciclo de @import");
      output += relocateStylesheetUrls(text.slice(cursor, item.loc.start.offset), file, target);
      let imported = await expand(await read(resolved), resolved, [...stack, resolved]);
      if (layer) imported = `@layer${layerName ? ` ${layerName}` : ""}{${imported}}`;
      if (media) imported = `@media ${generate(media)}{${imported}}`;
      if (condition) imported = `@supports ${condition}{${imported}}`;
      output += imported;
      cursor = item.loc.end.offset;
    }
    return output + relocateStylesheetUrls(text.slice(cursor), file, target);
  };
  return expand(css, source, [source]);
}
