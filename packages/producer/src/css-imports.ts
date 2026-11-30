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
      if (!url || (url.type !== "String" && url.type !== "Url") || components.length > 2 || (components[1] && components[1].type !== "MediaQueryList")) throw new Error("opções de @import não suportadas");
      const href = url.value;
      if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(href) || /[?#\\]/.test(href)) throw new Error("@import deve apontar para folha local");
      const resolved = posix.normalize(posix.join(posix.dirname(file), href));
      if (!resolved || resolved === ".." || resolved.startsWith("../") || resolved.startsWith("/")) throw new Error("@import fora da composição");
      if (stack.includes(resolved)) throw new Error("ciclo de @import");
      output += relocateStylesheetUrls(text.slice(cursor, item.loc.start.offset), file, target);
      const imported = await expand(await read(resolved), resolved, [...stack, resolved]);
      output += components[1] ? `@media ${generate(components[1])}{${imported}}` : imported;
      cursor = item.loc.end.offset;
    }
    return output + relocateStylesheetUrls(text.slice(cursor), file, target);
  };
  return expand(css, source, [source]);
}
