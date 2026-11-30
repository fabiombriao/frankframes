// FrankFrames — proprietário. Ver LICENSE na raiz.
import { defaultTreeAdapter, html } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { FONT_CATALOG } from "@frankframes/engine";

export const TEXT_FORMAT_ATTR = "data-ff-text-format";
export const HTML_NAMESPACE = html.NS.HTML;
const PROPS = ["family", "size", "color", "weight", "stroke", "shadow"] as const;
type Properties = typeof PROPS[number];
export interface TextStyle {
  family?: string;
  size?: number;
  color?: string;
  weight?: number;
  stroke?: { width: number; color: string };
  shadow?: { x: number; y: number; blur: number; color: string };
}
export type TextStyleChange = { [K in Properties]?: TextStyle[K] | null };
export interface TextRun { start: number; end: number; style: TextStyle }
export interface TextFormatEdit {
  index: number;
  original: string;
  start: number;
  end: number;
  style: TextStyleChange | null;
}

export class TextFormatError extends Error {
  readonly code = "E_TEXT_FORMAT";
  constructor(message: string) { super(message); }
}

const fail = (message: string): never => { throw new TextFormatError(message); };
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("Estilo de texto inválido.");
  return value as Record<string, unknown>;
}
const numeric = (value: unknown, min: number, max: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    return fail(`Informe um número de ${min} a ${max}.`);
  }
  return value;
};
const color = (value: unknown): string => {
  if (typeof value !== "string" || !/^#[a-f0-9]{6}(?:[a-f0-9]{2})?$/i.test(value)) {
    return fail("Informe uma cor hexadecimal com seis ou oito dígitos.");
  }
  return value.toLowerCase();
};
const validators: { [K in Properties]: (value: unknown) => NonNullable<TextStyle[K]> } = {
  family(value) {
    if (typeof value !== "string" || !FONT_CATALOG.some(item => item.name === value)) return fail("Escolha uma fonte do catálogo local.");
    return value;
  },
  size: value => numeric(value, 1, 2048),
  color,
  weight(value) {
    const result = numeric(value, 100, 900);
    if (result % 100 !== 0) return fail("O peso da fonte precisa ser múltiplo de 100.");
    return result;
  },
  stroke(value) {
    const props = record(value);
    return { width: numeric(props.width, 0, 64), color: color(props.color) };
  },
  shadow(value) {
    const props = record(value);
    return { x: numeric(props.x, -128, 128), y: numeric(props.y, -128, 128), blur: numeric(props.blur, 0, 128), color: color(props.color) };
  },
};

function parseStyle(value: unknown, patch: true): TextStyleChange;
function parseStyle(value: unknown, patch: false): TextStyle;
function parseStyle(value: unknown, patch: boolean): TextStyleChange {
  const input = record(value);
  if (Object.keys(input).some(key => !(PROPS as readonly string[]).includes(key))) return fail("Propriedade de texto desconhecida.");
  return Object.fromEntries(PROPS.filter(key => Object.hasOwn(input, key)).map(key =>
    [key, input[key] === null && patch ? null : validators[key](input[key])]));
}

export function parseTextFormatEdits(value: unknown): TextFormatEdit[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 128) return fail("Informe os trechos de texto a formatar.");
  return value.map(item => {
    const { index, original, start, end, style } = record(item);
    if (!Number.isSafeInteger(index) || (index as number) < 0 || typeof original !== "string" ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || (start as number) < 0 || (end as number) <= (start as number)) {
      return fail("Seleção de texto inválida.");
    }
    return { index: index as number, original, start: start as number, end: end as number, style: style === null ? null : parseStyle(style, true) };
  });
}

const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const boundaries = (text: string): number[] => [...Array.from(segmenter.segment(text), item => item.index), text.length];

export function readTextFormats(value: string | undefined): Map<number, TextRun[]> {
  if (value === undefined) return new Map();
  let raw: unknown;
  try { raw = JSON.parse(value); }
  catch { return fail("JSON de formatação de texto inválido."); }
  return new Map(Object.entries(record(raw)).map(([index, items]) => {
    if (!/^(?:0|[1-9]\d*)$/.test(index) || !Number.isSafeInteger(Number(index)) || !Array.isArray(items)) {
      return fail("Registro de formatação de texto inválido.");
    }
    let previous = 0;
    const runs = items.map(item => {
      const { start, end, style } = record(item);
      if (typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < previous || end <= start) return fail("Intervalos de estilo inválidos ou sobrepostos.");
      previous = end;
      return { start, end, style: parseStyle(style, false) };
    });
    return [Number(index), runs] as const;
  }));
}

export function validateTextRunBounds(text: string, runs: TextRun[]): void {
  if (!runs.length) return;
  const valid = new Set(boundaries(text));
  if (runs.some(run => run.start >= run.end || !valid.has(run.start) || !valid.has(run.end))) return fail("Selecione caracteres inteiros do trecho.");
}

function append(runs: TextRun[], start: number, end: number, style: TextStyle): void {
  if (start >= end || Object.keys(style).length === 0) return;
  const last = runs.at(-1);
  if (last?.end === start && JSON.stringify(last.style) === JSON.stringify(style)) last.end = end;
  else runs.push({ start, end, style });
}

export function patchTextRuns(text: string, previous: TextRun[], edit: Pick<TextFormatEdit, "start" | "end" | "style">): TextRun[] {
  const { start, end, style } = edit;
  validateTextRunBounds(text, [{ start, end, style: {} }]);
  const nodes = [...new Set([0, start, end, text.length, ...previous.flatMap(run => [run.start, run.end])])].sort((a, b) => a - b);
  const runs: TextRun[] = [];
  let previousIndex = 0;
  for (let i = 0; i < nodes.length - 1; i++) {
    const from = nodes[i]!, to = nodes[i + 1]!;
    while (previous[previousIndex] && previous[previousIndex]!.end <= from) previousIndex++;
    const old = previous[previousIndex];
    const original = old !== undefined && old.start <= from ? old.style : {};
    const edited = from >= start && to <= end;
    const values = edited ? style === null ? {} : { ...original, ...style } : original;
    const next = Object.fromEntries(PROPS.flatMap(key => values[key] == null ? [] : [[key, values[key]]]));
    append(runs, from, to, next);
  }
  return runs;
}

/** Conserva os grafemas iguais nas pontas e herda o estilo local para a edição intermediária. */
export function rebaseTextRuns(before: string, after: string, runs: TextRun[]): TextRun[] {
  if (before === after || !runs.length) return runs;
  const from = boundaries(before), to = boundaries(after);
  const equal = (a: number, b: number) => before.slice(from[a], from[a + 1]) === after.slice(to[b], to[b + 1]);
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(from.length, to.length) - 1 && equal(prefix, prefix)) prefix++;
  while (suffix < Math.min(from.length, to.length) - 1 - prefix && equal(from.length - 2 - suffix, to.length - 2 - suffix)) suffix++;
  const start = from[prefix]!, oldEnd = from[from.length - 1 - suffix]!, newEnd = to[to.length - 1 - suffix]!;
  const delta = newEnd - oldEnd;
  const result: TextRun[] = [];
  for (const run of runs) append(result, run.start, Math.min(start, run.end), run.style);
  const anchor = runs.find(run => run.start <= start && start < run.end) ??
    runs.find(run => run.start < start && start === run.end);
  if (anchor) append(result, start, newEnd, anchor.style);
  for (const run of runs) append(result, Math.max(oldEnd, run.start) + delta, run.end + delta, run.style);
  return result;
}

type Node = DefaultTreeAdapterTypes.Node;
type Text = DefaultTreeAdapterTypes.TextNode;
type Parent = DefaultTreeAdapterTypes.ParentNode;

/** Mapeia nós originais antes de gerar as unidades cinéticas. */
export function collectTextFormats(root: Node): Map<Text, TextRun[]> {
  const result = new Map<Text, TextRun[]>();
  const visit = (node: Node): void => {
    if (defaultTreeAdapter.isElementNode(node)) {
      const raw = node.attrs.find(item => item.name === TEXT_FORMAT_ATTR)?.value;
      if (raw !== undefined) {
        if (node.namespaceURI !== HTML_NAMESPACE) return fail("A formatação por trecho exige texto HTML.");
        const direct = node.childNodes.filter(defaultTreeAdapter.isTextNode);
        for (const [index, runs] of readTextFormats(raw)) {
          if (!direct[index]) return fail("O trecho formatado não existe no HTML atual.");
          validateTextRunBounds(direct[index]!.value, runs);
          result.set(direct[index]!, runs);
        }
      }
      if (node.tagName === "template") visit((node as DefaultTreeAdapterTypes.Template).content);
    }
    if ("childNodes" in node) for (const child of node.childNodes) visit(child);
  };
  visit(root);
  return result;
}

function css(style: TextStyle): string {
  const { family, size, color, weight, stroke, shadow } = style;
  return [
    "all:unset", "display:inline", family && `font-family:"${family}"`, size !== undefined && `font-size:${size}px`,
    color && `color:${color}`, weight !== undefined && `font-weight:${weight}`,
    stroke && `-webkit-text-stroke:${stroke.width}px ${stroke.color}`,
    shadow && `text-shadow:${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.color}`,
  ].filter(Boolean).join(";");
}

export function insertFormattedText(parent: Parent, text: string, runs: readonly TextRun[], offset: number, before?: DefaultTreeAdapterTypes.ChildNode): void {
  const plain = (value: string): void => {
    if (value === "") return;
    if (before) defaultTreeAdapter.insertTextBefore(parent, value, before);
    else defaultTreeAdapter.insertText(parent, value);
  };
  let cursor = 0;
  for (const run of runs) {
    const start = Math.max(0, run.start - offset), end = Math.min(text.length, run.end - offset);
    if (end <= start) continue;
    plain(text.slice(cursor, start));
    const element = defaultTreeAdapter.createElement("span", HTML_NAMESPACE, [
      { name: "data-ff-rich-run", value: "" }, { name: "style", value: css(run.style) },
    ]);
    defaultTreeAdapter.insertText(element, text.slice(start, end));
    if (before) defaultTreeAdapter.insertBefore(parent, element, before);
    else defaultTreeAdapter.appendChild(parent, element);
    cursor = end;
  }
  plain(text.slice(cursor));
}

export function applyTextFormats(formats: Map<Text, TextRun[]>): void {
  for (const [text, runs] of formats) {
    if (text.parentNode === null || !runs.length) continue;
    insertFormattedText(text.parentNode, text.value, runs, 0, text);
    defaultTreeAdapter.detachNode(text);
  }
}
