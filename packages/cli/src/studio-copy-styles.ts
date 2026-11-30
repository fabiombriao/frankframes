// FrankFrames — proprietário. Ver LICENSE na raiz.
import { parse } from "parse5";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { expandCssImports } from "@frankframes/producer";

interface Node {
  nodeName: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: Node[];
  content?: Node;
  value?: string;
  sourceCodeLocation?: { startOffset: number; endOffset: number; startTag?: { endOffset: number }; endTag?: { startOffset: number } };
}
function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of node.childNodes ?? []) yield* walk(child);
  if (node.content) yield* walk(node.content);
}
function attribute(node: Node, name: string): string | undefined { return node.attrs?.find(item => item.name === name)?.value; }
function escapeAttribute(value: string): string { return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;"); }

/** Torna folhas locais independentes no HTML copiado, sem escrever nos arquivos. */
export async function inlineCopyStyles(project: string, blockPath: string, html: string, read: (file: string) => Promise<string>): Promise<{ html: string; sources: Map<string, string> }> {
  const root = resolve(project), block = resolve(blockPath);
  const blockRelative = relative(root, block);
  if (!blockRelative || blockRelative === ".." || blockRelative.startsWith(`..${sep}`) || isAbsolute(blockRelative)) throw new Error("bloco fora da composição");
  const document = parse(html, { sourceCodeLocationInfo: true }) as unknown as Node;
  const changes: Array<{ start: number; end: number; replacement: string }> = [];
  const sources = new Map<string, string>();
  const load = async (filePath: string): Promise<string> => {
    const content = await read(filePath);
    if (/<\/style/i.test(content)) throw new Error("folha CSS contém fechamento de estilo incompatível");
    if (sources.has(filePath) && sources.get(filePath) !== content) throw new Error("folha CSS mudou durante a cópia");
    sources.set(filePath, content);
    return content;
  };
  for (const node of walk(document)) {
    if (node.nodeName === "base" || node.nodeName === "script" || attribute(node, "data-composition-src") !== undefined) throw new Error("scripts, base ou subcomposições aninhadas ainda não são suportados");
    if (node.nodeName === "style") {
      const css = (node.childNodes ?? []).map(child => child.value ?? "").join("");
      if (/@import\b/i.test(css)) {
        const start = node.sourceCodeLocation?.startTag?.endOffset, end = node.sourceCodeLocation?.endTag?.startOffset;
        if (start === undefined || end === undefined) throw new Error("estilo CSS incompleto");
        const source = blockRelative.split(sep).join("/");
        const replacement = await expandCssImports(css, source, source, next => load(resolve(root, next)));
        changes.push({ start, end, replacement });
      }
    }
    if (node.nodeName !== "link") continue;
    const href = attribute(node, "href");
    if (attribute(node, "rel")?.toLowerCase() !== "stylesheet" || !href || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(href) || /[?#\\]/.test(href) || (node.attrs ?? []).some(a => !["rel", "href", "media", "type"].includes(a.name)) || (attribute(node, "type") && attribute(node, "type") !== "text/css") || !node.sourceCodeLocation) throw new Error("link CSS não suportado");
    const file = resolve(dirname(block), href), path = relative(root, file);
    if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error("folha CSS fora da composição");
    const css = await load(file);
    const relocated = await expandCssImports(css, path.split(sep).join("/"), blockRelative.split(sep).join("/"), next => load(resolve(root, next)));
    const media = attribute(node, "media");
    const type = attribute(node, "type");
    const attrs = `${media === undefined ? "" : ` media="${escapeAttribute(media)}"`}${type === undefined ? "" : ` type="${escapeAttribute(type)}"`}`;
    changes.push({ start: node.sourceCodeLocation.startOffset, end: node.sourceCodeLocation.endOffset, replacement: `<style${attrs}>${relocated}</style>` });
  }
  let result = html;
  for (const change of changes.sort((a, b) => b.start - a.start)) result = result.slice(0, change.start) + change.replacement + result.slice(change.end);
  return { html: result, sources };
}
