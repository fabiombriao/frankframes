// FrankFrames — proprietário. Ver LICENSE na raiz.
import { parse } from "parse5";
import { createHash } from "node:crypto";
import { DEFAULT_STAGGER, loadComposition, parseMotionValue, presetsOf, splitText, springMinSeconds } from "@frankframes/contract";
import type { Fps, PresetDef } from "@frankframes/contract";
import { FONT_CATALOG } from "@frankframes/engine";
import { EditError, editComposition } from "./edit.ts";

export interface CaptionWord {
  start: number;
  end: number;
  word: string;
}

export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
  /** Palavras com tempo: liga o modo karaokê. */
  words?: CaptionWord[];
}

export type CaptionStyle = "classic" | "box" | "karaoke" | "outline" | "glow";

/** Estilos originais; o CSS gerado permanece editável no arquivo. */
export const CAPTION_STYLES: Record<CaptionStyle, { background: string; shadow: string; stroke: string; highlight: string }> = {
  classic: { background: "transparent", shadow: "0 2px 5px #000, 0 0 2px #000", stroke: "1px #000", highlight: "#ffffff" },
  box: { background: "rgba(0, 0, 0, 0.82)", shadow: "none", stroke: "0 transparent", highlight: "#ffffff" },
  karaoke: { background: "rgba(0, 0, 0, 0.62)", shadow: "none", stroke: "0 transparent", highlight: "#ffd400" },
  outline: { background: "transparent", shadow: "0 2px 3px #000", stroke: "2px #000", highlight: "#ffffff" },
  glow: { background: "transparent", shadow: "0 0 8px #a5d8ff, 0 2px 4px #000", stroke: "1px #172033", highlight: "#ffffff" },
};

export interface CaptionOptions {
  /** Preserva espaços e quebras do texto de frases importadas. */
  preserveText?: boolean;
  /** Modelo visual opcional. */
  style?: CaptionStyle;
  width?: number;
  height?: number;
  fps?: number | Fps;
  font?: string;
  fontSize?: number;
  /** Safra: margem inferior em pixels. */
  bottom?: number;
  /** Caracteres por linha; padrão derivado da largura útil e do tamanho da fonte. */
  maxCharsPerLine?: number;
  /** Acima disso, a fonte encolhe em degraus. Padrão: 3. */
  maxLines?: number;
  /** Cor da palavra que está sendo falada no karaokê. Padrão: #ffd400. */
  highlight?: string;
  /** Karaokê: palavras por legenda, no máximo. Padrão: 4. A duração mínima da legenda vence: juntar pode passar disso. */
  maxWords?: number;
  /** Entrada (e saída) por palavra, via `data-split` (docs/contract.md §7b.8). */
  motion?: CaptionMotion;
}

/** Presets de motion das legendas: `"<preset> [chave=valor ...]"`, como em `data-enter`/`data-exit`. */
export interface CaptionMotion {
  enter: string;
  exit?: string;
}

interface CaptionPreset {
  name: string;
  def: PresetDef;
  params: Record<string, string>;
  /** Duração pedida pelo autor, ou a padrão do preset. */
  dur: number;
}

/** Lê `"<preset> [chave=valor ...]"` e falha alto se o preset não existir para aquele atributo. */
function captionPreset(kind: "enter" | "exit", raw: string): CaptionPreset {
  const parsed = parseMotionValue(raw);
  if (!parsed.ok) throw new Error(`legendas: motion ${kind} inválido (${parsed.message})`);
  const def = presetsOf(kind).find((preset) => preset.name === parsed.preset);
  if (def === undefined) {
    throw new Error(`legendas: preset ${JSON.stringify(parsed.preset)} não existe em data-${kind}; use um de: ${presetsOf(kind).map((preset) => preset.name).join(", ")}`);
  }
  const dur = parsed.params["dur"] === undefined ? def.dur : Number(parsed.params["dur"]);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error(`legendas: dur inválido em motion ${kind}: ${JSON.stringify(parsed.params["dur"])}`);
  return { name: parsed.preset, def, params: parsed.params, dur };
}

/** Trunca em 3 casas (nunca arredonda para cima: o movimento não pode passar do fim da fala). */
const floor3 = (value: number): number => Math.floor(value * 1000 + 1e-9) / 1000;

/** `preset chave=valor` com `dur` trocado. */
function presetText(preset: CaptionPreset, dur: number): string {
  const params = { ...preset.params, dur: String(dur) };
  return [preset.name, ...Object.entries(params).map(([key, value]) => `${key}=${value}`)].join(" ");
}

interface FittedMotion {
  split: string;
  enter: string;
  exit?: string;
  /** Início da entrada de cada palavra com tempo, em segundos do clip (modo explícito). */
  anchors: number[];
}

/**
 * Ajusta o motion à fala: a duração nunca passa da fala, as palavras com tempo entram no instante em
 * que são ditas (stagger 0 e `data-unit`) e, sem palavras, o stagger encolhe até a última entrada
 * terminar em D. O que ainda não couber (mola curta demais, saída sem espaço) o contrato recusa.
 */
function fitMotion(motion: CaptionMotion, duration: number, wordStarts: number[], unitCount: number, label: string): FittedMotion {
  const enter = captionPreset("enter", motion.enter);
  const exit = motion.exit === undefined ? undefined : captionPreset("exit", motion.exit);
  const enterDur = floor3(Math.min(enter.dur, duration));
  if (enterDur <= 0) throw new Error(`legendas: ${label} dura ${duration}s, curto demais para animar`);

  let anchors: number[] = [];
  let stagger = 0;
  let enterEnd: number;
  if (wordStarts.length > 0) {
    const latest = floor3(duration - enterDur);
    anchors = wordStarts.map((start) => floor3(Math.min(Math.max(0, start), latest)));
    enterEnd = Math.max(...anchors) + enterDur;
  } else {
    stagger = unitCount > 1 ? floor3(Math.min(DEFAULT_STAGGER.word, (duration - enterDur) / (unitCount - 1))) : 0;
    enterEnd = Math.max(0, unitCount - 1) * stagger + enterDur;
  }

  let exitText: string | undefined;
  if (exit !== undefined) {
    const exitDur = floor3(Math.min(exit.dur, duration - enterEnd));
    if (exitDur <= 0) throw new Error(`legendas: ${label} não tem espaço para a saída; use uma entrada mais curta ou tire o exit`);
    exitText = presetText(exit, exitDur);
  }
  return { split: `word stagger=${stagger}`, enter: presetText(enter, enterDur), ...(exitText !== undefined ? { exit: exitText } : {}), anchors };
}

/**
 * Quebra o texto em linhas equilibradas: menos linhas, sem palavra órfã.
 * Não parte palavra — se uma palavra sozinha estoura, ela fica na linha.
 */
export function wrapLines(text: string, maxChars: number): string[] {
  const words = text.trim().split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current === "" ? word : `${current} ${word}`;
    if (candidate.length <= maxChars || current === "") current = candidate;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== "") lines.push(current);
  return lines;
}

/** Fonte que cabe em até `maxLines` linhas sem passar da largura útil. */
export function fitFontSize(lines: string[], base: number, maxChars: number, maxLines = 3): number {
  const ratios = lines.map((line) => Math.min(1, maxChars / Math.max(1, line.length)));
  const widthPressure = ratios.length === 0 ? 1 : Math.min(...ratios);
  const heightPressure = lines.length <= maxLines ? 1 : maxLines / lines.length;
  return Math.round(base * Math.max(0.55, widthPressure * heightPressure));
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

/** Segmentos que viram clip: tempos finitos e duração positiva. */
const usableSegments = (segments: CaptionSegment[]): CaptionSegment[] =>
  segments.filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start);

/** Palavras que ligam o karaokê num segmento; sem nenhuma, ele sai por frase. */
const karaokeWords = (segment: CaptionSegment): CaptionWord[] =>
  (segment.words ?? []).filter((word) => Number.isFinite(word.start) && word.word.trim() !== "");

/** Quantas palavras a composição acende em karaokê; 0 = legenda inteira por frase. */
export function countKaraokeWords(segments: CaptionSegment[]): number {
  return usableSegments(segments).reduce((sum, segment) => sum + karaokeWords(segment).length, 0);
}

const DEFAULT_MAX_WORDS = 4;
/** Pausa entre duas palavras que, quando passada, abre legenda nova (segundos). */
const PAUSE_BREAK = 0.35;
const PUNCTUATION_BREAK = /[.,?!;:]$/;
/** Menos que isto na tela não dá para ler (segundos). */
const MIN_CUE = 0.4;

/** Duração mínima de uma legenda: a de leitura ou, se maior, o que as molas da entrada e da saída precisam. */
function minCueSeconds(motion: CaptionMotion | undefined): number {
  if (motion === undefined) return MIN_CUE;
  const need = (kind: "enter" | "exit", raw: string): number => {
    const preset = captionPreset(kind, raw);
    return springMinSeconds(preset.def, preset.params["curve"]);
  };
  const exit = motion.exit === undefined ? 0 : need("exit", motion.exit);
  return Math.max(MIN_CUE, need("enter", motion.enter) + exit);
}

const toMs = (seconds: number): number => Math.round(seconds * 1000);

/** Uma legenda na tela, que vira um clip. Sem `words`, é o segmento inteiro, por frase. */
interface Cue {
  start: number;
  end: number;
  text: string;
  words: CaptionWord[];
}

/**
 * Divide um segmento com palavras em legendas curtas, encadeadas: cada uma acaba onde a seguinte começa, na
 * primeira palavra dela; palavras no mesmo instante ficam juntas. Depois, legenda abaixo de `minSeconds` é
 * juntada à seguinte (a última, à anterior), mesmo passando de `maxWords`; isso também desfaz as que ficariam sem
 * duração (palavra que começa fora do segmento).
 */
function segmentCues(segment: CaptionSegment, maxWords: number, minSeconds: number): Cue[] {
  const words = karaokeWords(segment).sort((a, b) => a.start - b.start);
  if (words.length === 0) return [{ start: segment.start, end: segment.end, text: segment.text, words }];

  // Bordas em milissegundos inteiros: `data-start + data-duration` fecha exato no início da legenda seguinte.
  const endMs = toMs(segment.end);
  const groups = [{ startMs: toMs(segment.start), words: [words[0]!] }];
  for (let i = 1; i < words.length; i++) {
    const previous = words[i - 1]!;
    const word = words[i]!;
    const group = groups[groups.length - 1]!;
    const wanted =
      group.words.length >= maxWords ||
      PUNCTUATION_BREAK.test(previous.word.trim()) ||
      word.start - previous.end > PAUSE_BREAK + 1e-9;
    const cutMs = toMs(word.start);
    if (wanted && cutMs > group.startMs) groups.push({ startMs: cutMs, words: [word] });
    else group.words.push(word);
  }
  // Segmento inteiro abaixo do mínimo acaba como uma legenda só; o motion que não couber, o contrato recusa.
  const minMs = Math.ceil(minSeconds * 1000 - 1e-6);
  for (let i = 0; i < groups.length && groups.length > 1; ) {
    if ((groups[i + 1]?.startMs ?? endMs) - groups[i]!.startMs >= minMs) {
      i++;
      continue;
    }
    if (i === groups.length - 1) i--;
    groups[i]!.words.push(...groups[i + 1]!.words);
    groups.splice(i + 1, 1);
  }
  return groups.map((group, i) => ({
    start: group.startMs / 1000,
    end: (groups[i + 1]?.startMs ?? endMs) / 1000,
    text: group.words.map((word) => word.word.trim()).join(" "),
    words: group.words,
  }));
}

/** Nome da `<meta>` que guarda as opções de layout de um arquivo de legendas (docs/contract.md §7b.8). */
const CAPTIONS_META = "frankframes:captions";

/** Opções de layout já resolvidas: com elas uma legenda é redesenhada igual à da geração. */
export interface CaptionLayout {
  v: 1;
  preserveText?: boolean;
  width: number;
  height: number;
  /** Fonte base, antes do encolhimento por legenda. */
  fontSize: number;
  font?: string;
  maxChars: number;
  maxLines: number;
  bottom: number;
  align?: "left" | "center" | "right";
  textAlign?: "left" | "center" | "right";
  highlight: string;
  textColor?: string;
  shadow?: { color: string; opacity: number; blur: number };
  strokeColor?: string;
  strokeWidth?: number;
  backgroundColor?: string;
  backgroundOpacity?: number;
  maxWords: number;
  motion?: CaptionMotion;
}

/** Uma palavra do karaokê já com os tempos que vão para o arquivo. */
export interface TimedWord {
  word: string;
  /** Instante da fala a partir do início da legenda (s): âncora do motion. */
  at: number;
  /** Início e duração do destaque, em ms inteiros; o arquivo guarda o início e o fim, como dois `animation-delay`. */
  fromMs: number;
  forMs: number;
}

/** Uma legenda pronta para desenhar; `start` e `duration` são os textos de `data-start`/`data-duration`. */
export interface CueSource {
  id: string;
  start: string;
  duration: string;
  text: string;
  /** Vazio = legenda por frase. */
  words: TimedWord[];
}

const cssSeconds = (ms: number): string => `${(ms / 1000).toFixed(3)}s`;

/** O elemento de uma legenda, sem recuo. Geração e edição passam por aqui. */
export function renderCue(cue: CueSource, layout: Pick<CaptionLayout, "fontSize" | "maxChars" | "maxLines" | "motion" | "preserveText">): string {
  const lines = wrapLines(cue.text, layout.maxChars);
  const size = fitFontSize(lines, layout.fontSize, layout.maxChars, layout.maxLines);
  const { words } = cue;
  const fitted =
    layout.motion === undefined
      ? undefined
      : fitMotion(
          layout.motion,
          Number(cue.duration),
          words.map((word) => word.at),
          lines.reduce((sum, line) => sum + splitText(line, "word").filter((piece) => piece.unit).length, 0),
          `legenda ${cue.id}`,
        );
  const body =
    words.length > 0
      ? words
          .map((word, i) => {
            const unit = fitted === undefined ? "" : ` data-unit="${fitted.anchors[i]!.toFixed(3)}"`;
            // Início e fim (§7b.8): em palavras encadeadas, o fim de uma é o mesmo texto do início da seguinte.
            const timing = `animation-delay:${cssSeconds(word.fromMs)},${cssSeconds(word.fromMs + word.forMs)}`;
            return `<span class="w"${unit} style="${timing}">${escapeHtml(word.word)}</span>`;
          })
          .join(" ")
      : layout.preserveText ? cue.text.split("\n").map(escapeHtml).join("<br>") : lines.map((line) => escapeHtml(line)).join("<br>");
  const motionAttrs =
    fitted === undefined
      ? ""
      : ` data-split="${fitted.split}" data-enter="${escapeHtml(fitted.enter)}"${fitted.exit === undefined ? "" : ` data-exit="${escapeHtml(fitted.exit)}"`}`;
  return `<div class="caption" data-clip-id="${escapeHtml(cue.id)}" data-start="${cue.start}" data-duration="${cue.duration}"${motionAttrs} style="font-size:${size}px">${body}</div>`;
}

/**
 * Transforma segmentos de transcrição numa composição de legendas com `data-start`/`data-duration` exatos
 * e texto escapado: um clip por segmento ou, com tempo por palavra, legendas curtas (`segmentCues`).
 */
export function buildCaptionComposition(segments: CaptionSegment[], options: CaptionOptions = {}): string {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const fpsOption = options.fps ?? 30;
  if (typeof fpsOption !== "number" && (!Number.isSafeInteger(fpsOption.num) || fpsOption.num <= 0 || !Number.isSafeInteger(fpsOption.den) || fpsOption.den <= 0)) {
    throw new Error("FPS racional inválido para legendas");
  }
  const fps = typeof fpsOption === "number" ? fpsOption : `${fpsOption.num}/${fpsOption.den}`;
  const font = options.font ?? "Inter";
  // Proporcional à altura (16:9) e à largura (vertical): 1920×1080 → 59 px, 1080×1920 → 70 px.
  const baseFontSize = options.fontSize ?? Math.round(Math.min(height * 0.055, width * 0.065));
  const maxChars = options.maxCharsPerLine ?? Math.max(12, Math.round((width * 0.84) / (baseFontSize * 0.55)));
  if (options.style !== undefined && !Object.hasOwn(CAPTION_STYLES, options.style)) throw new Error(`E_CAPTIONS: estilo desconhecido ${JSON.stringify(options.style)}`);
  const style = options.style === undefined ? undefined : CAPTION_STYLES[options.style];
  const bottom = options.bottom ?? Math.round(height * (style === undefined ? 0.08 : width < height ? 0.18 : 0.12));

  const maxWords = options.maxWords ?? DEFAULT_MAX_WORDS;
  if (!Number.isInteger(maxWords) || maxWords < 1) {
    throw new Error(`legendas: maxWords precisa ser um inteiro maior ou igual a 1 (veio ${maxWords})`);
  }

  const usable = usableSegments(segments).sort((a, b) => a.start - b.start);

  if (usable.length === 0) throw new Error("nenhum segmento válido para gerar legendas");

  const duration = Math.max(...usable.map((segment) => segment.end));
  const highlight = options.highlight ?? style?.highlight ?? "#ffd400";
  const minSeconds = minCueSeconds(options.motion);
  const layout: CaptionLayout = {
    v: 1,
    ...(options.preserveText ? { preserveText: true } : {}),
    width,
    height,
    fontSize: baseFontSize,
    maxChars,
    maxLines: options.maxLines ?? 3,
    bottom,
    highlight,
    backgroundColor: "#000000",
    backgroundOpacity: style?.background === "transparent" ? 0 : style?.background === "rgba(0, 0, 0, 0.82)" ? 82 : 62,
    maxWords,
    ...(options.motion === undefined ? {} : { motion: options.motion }),
  };
  const clips = usable
    .flatMap((segment) => segmentCues(segment, maxWords, minSeconds))
    .map((cue, index) => {
      // Karaokê: cada palavra fica acesa do seu início até o da palavra seguinte (a última, até o fim
      // da legenda). Como a animação CSS roda no tempo do documento, o atraso é o `word.start` absoluto.
      const words = cue.words.map((word, i): TimedWord => {
        const fromMs = toMs(Math.max(0, word.start));
        const untilMs = toMs(cue.words[i + 1]?.start ?? cue.end);
        return { word: word.word.trim(), at: word.start - cue.start, fromMs, forMs: Math.max(0, untilMs - fromMs) };
      });
      const source = { id: `cap-${index}`, start: cue.start.toFixed(3), duration: (cue.end - cue.start).toFixed(3), text: cue.text, words };
      return `    ${renderCue(source, layout)}`;
    })
    .join("\n");

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="${CAPTIONS_META}" content='${escapeHtml(JSON.stringify(layout))}'>
  <title>legendas</title>
  <style>
    html, body { margin: 0; background: transparent; }
    #stage {
      position: relative;
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
      font-family: "${font}", sans-serif;
    }
    .caption {
      position: absolute;
      /* Centraliza sem transform e sem left:50% (que limitaria a caixa a 50% do quadro) nem
         encolher: left/right 0 dão a largura disponível toda, e a caixa cresce até o max-width. */
      left: 0;
      right: 0;
      margin-inline: auto;
      bottom: ${bottom}px;
      box-sizing: border-box;
      width: fit-content;
      max-width: 84%;
      padding: ${Math.round(baseFontSize * 0.28)}px ${Math.round(baseFontSize * 0.5)}px;
      background: ${style?.background ?? "rgba(0, 0, 0, 0.62)"};
      text-shadow: ${style?.shadow ?? "none"};
      -webkit-text-stroke: ${style?.stroke ?? "0 transparent"};
      paint-order: stroke fill;
      color: #ffffff;
      font-size: ${baseFontSize}px;
      font-weight: 600;
      white-space: ${options.preserveText ? "pre-wrap" : "normal"};
      line-height: 1.18;
      text-align: center;
      border-radius: ${Math.round(baseFontSize * 0.16)}px;
    }
    /* Destaque só durante a fala, em dois instantes sem duração: hl-on acende no 1º animation-delay do span e
       hl-off apaga no 2º (a última da lista vence); antes do 1º não há fill, e a palavra é branca. O fim de uma
       palavra é o mesmo texto do início da seguinte: o Chrome faz a mesma comparação e as duas trocam juntas.
       Não volte a animation-duration: a conta do progresso parava em 0,999… no instante da troca e acendia duas.
       Não troque forwards por none: a animação terminada sai de document.getAnimations(), o relógio deixa de
       movê-la e um seek para trás não reacende a palavra. */
    .w {
      color: #fff;
      animation-name: hl-on, hl-off;
      animation-duration: 0s;
      animation-fill-mode: forwards;
      white-space: pre;
    }
    @keyframes hl-on {
      to { color: ${highlight}; }
    }
    @keyframes hl-off {
      to { color: #fff; }
    }
  </style>
</head>
<body>
  <div id="stage" data-composition-id="legendas" data-root="true"
       data-width="${width}" data-height="${height}" data-fps="${fps}" data-duration="${duration.toFixed(3)}">
${clips}
  </div>
</body>
</html>
`;

  // Com motion, o contrato confere o que foi gerado: legenda que não passa no lint não sai daqui.
  if (options.motion !== undefined) {
    const errors = loadComposition(html).diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    if (errors.length > 0) {
      throw new Error(`legendas com motion inválidas: ${errors.map((e) => `${e.code}: ${e.message}${e.hint === undefined ? "" : ` (${e.hint})`}`).join("; ")}`);
    }
  }
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
  return html.replace('  <title>legendas</title>', `  <meta name="frankframes:caption-css" content="${cssHash(css)}">\n  <title>legendas</title>`);
}

const cssHash = (css: string): string => createHash("sha256").update(css).digest("hex");

/** Troca somente regras visuais reconhecidas, preservando os elementos de legenda integralmente. */
export function changeCaptionPreset(html: string, preset: CaptionStyle): string {
  if (!Object.hasOwn(CAPTION_STYLES, preset)) throw new EditError("E_ATTRIBUTE_INVALID", `estilo desconhecido: ${String(preset)}`, "escolha um preset de legendas válido");
  return changeCaptionVisual(html, preset);
}

export function changeCaptionAlignment(html: string, align: string): string {
  if (!["left", "center", "right"].includes(align)) throw new EditError("E_ATTRIBUTE_INVALID", "Alinhamento inválido", "escolha left, center ou right");
  return changeCaptionVisual(html, undefined, undefined, undefined, undefined, undefined, undefined, align as "left" | "center" | "right");
}

export function changeCaptionTextAlignment(html: string, align: string): string {
  if (!["left", "center", "right"].includes(align)) throw new EditError("E_ATTRIBUTE_INVALID", "Alinhamento inválido", "escolha left, center ou right");
  return changeCaptionVisual(html, undefined, undefined, undefined, undefined, undefined, undefined, undefined, align as "left" | "center" | "right");
}

export function changeCaptionPosition(html: string, bottom: number): string {
  return changeCaptionVisual(html, undefined, bottom);
}

/** Ajusta a fonte base sem reescrever o conteúdo das legendas. */
export function changeCaptionFontSize(html: string, fontSize: number): string {
  const { options, cues } = parseCaptions(html);
  if (!Number.isInteger(fontSize) || fontSize < 1 || fontSize > Math.min(options.width, options.height))
    throw new EditError("E_ATTRIBUTE_INVALID", "Tamanho de fonte fora do quadro", "informe pixels inteiros entre 1 e a menor dimensão do quadro");
  // Reutiliza a verificação de assinatura, CSS extra e estilos inline reconhecidos.
  changeCaptionVisual(html, undefined, options.bottom);
  const replacements: Array<{ start: number; end: number; value: string }> = [];
  for (const cue of cues) {
    const fragment = html.slice(cue.startOffset, cue.endOffset);
    const expected = fitFontSize(wrapLines(cue.text, options.maxChars), options.fontSize, options.maxChars, options.maxLines);
    const size = fitFontSize(wrapLines(cue.text, options.maxChars), fontSize, options.maxChars, options.maxLines);
    const tagEnd = fragment.indexOf(">");
    const tag = fragment.slice(0, tagEnd + 1);
    const pattern = /style="font-size:(\d+)px"/;
    const match = pattern.exec(tag);
    if (!match || Number(match[1]) !== expected) throw unreadable(`legenda ${cue.id}: tamanho personalizado ou incompatível`);
    replacements.push({ start: cue.startOffset, end: cue.startOffset + tag.length, value: tag.replace(pattern, `style="font-size:${size}px"`) });
  }
  const document = parse(html, { sourceCodeLocationInfo: true }) as unknown as HtmlNode;
  const loc = captionsMetaOf(document)?.sourceCodeLocation;
  if (!loc) throw unreadable("metadados sem posição");
  replacements.push({ start: loc.startOffset, end: loc.endOffset, value: `<meta name="${CAPTIONS_META}" content='${escapeHtml(JSON.stringify({ ...options, fontSize }))}'>` });
  for (const item of replacements.sort((a, b) => b.start - a.start)) html = html.slice(0, item.start) + item.value + html.slice(item.end);
  return html;
}

export function changeCaptionTextColor(html: string, color: string): string {
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) throw new EditError("E_ATTRIBUTE_INVALID", "Cor inválida", "informe uma cor no formato #RRGGBB");
  return changeCaptionVisual(html, undefined, undefined, color.toLowerCase());
}

export function changeCaptionShadow(html: string, color: string, opacity: number, blur: number): string {
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color) || !Number.isInteger(opacity) || opacity < 0 || opacity > 100 || !Number.isInteger(blur) || blur < 0 || blur > 50)
    throw new EditError("E_ATTRIBUTE_INVALID", "Sombra inválida", "informe cor #RRGGBB, opacidade inteira de 0 a 100 e desfoque inteiro de 0 a 50");
  return changeCaptionVisual(html, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { color: color.toLowerCase(), opacity, blur });
}

export function changeCaptionStroke(html: string, color: string, width: number): string {
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color) || !Number.isInteger(width) || width < 0 || width > 100)
    throw new EditError("E_ATTRIBUTE_INVALID", "Contorno inválido", "informe cor #RRGGBB e espessura inteira entre 0 e 100 px");
  return changeCaptionVisual(html, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { color: color.toLowerCase(), width });
}

export function changeCaptionBackground(html: string, color: string, opacity: number): string {
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color) || !Number.isInteger(opacity) || opacity < 0 || opacity > 100)
    throw new EditError("E_ATTRIBUTE_INVALID", "Fundo inválido", "informe cor #RRGGBB e opacidade inteira entre 0 e 100");
  return changeCaptionVisual(html, undefined, undefined, undefined, undefined, undefined, { color: color.toLowerCase(), opacity });
}

export function changeCaptionHighlightColor(html: string, color: string): string {
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) throw new EditError("E_ATTRIBUTE_INVALID", "Cor inválida", "informe uma cor no formato #RRGGBB");
  return changeCaptionVisual(html, undefined, undefined, undefined, color.toLowerCase());
}

const allowedCaptionFont = (name: string): boolean => FONT_CATALOG.some((family) => family.name === name);

export function changeCaptionFont(html: string, font: string, allowed: readonly string[]): string {
  if (!allowedCaptionFont(font) || !allowed.includes(font)) throw new EditError("E_ATTRIBUTE_INVALID", "Fonte indisponível", "escolha uma fonte instalada pelo FrankFrames");
  return changeCaptionVisual(html, undefined, undefined, undefined, undefined, font);
}

function changeCaptionVisual(html: string, preset?: CaptionStyle, bottom?: number, color?: string, highlight?: string, font?: string, background?: { color: string; opacity: number }, align?: "left" | "center" | "right", textAlign?: "left" | "center" | "right", stroke?: { color: string; width: number }, shadow?: { color: string; opacity: number; blur: number }): string {
  const { options } = parseCaptions(html);
  if (bottom !== undefined && (!Number.isInteger(bottom) || bottom < 0 || bottom >= options.height)) throw new EditError("E_ATTRIBUTE_INVALID", "Posição fora do quadro", "informe pixels inteiros entre zero e a altura menos um");
  const document = parse(html, { sourceCodeLocationInfo: true }) as unknown as HtmlNode;
  const nodes = [...elementsOf(document)];
  const signatures = nodes.filter((node) => node.nodeName === "meta" && attributeOf(node, "name") === "frankframes:caption-css");
  const styles = nodes.filter((node) => node.nodeName === "style");
  if (signatures.length !== 1 || styles.length !== 1 || nodes.some((node) => node.nodeName === "link" || (attributeOf(node, "style") !== undefined && !(node.nodeName === "div" && attributeOf(node, "class") === "caption" && /^font-size:\d+px$/.test(attributeOf(node, "style")!)) && !(node.nodeName === "span" && attributeOf(node, "class") === "w" && /^animation-delay:\d+\.\d{3}s,\d+\.\d{3}s$/.test(attributeOf(node, "style")!))))) throw unreadable("CSS adicional ou identificação de CSS ausente");
  const style = styles[0]!;
  const loc = style.sourceCodeLocation;
  if (!loc) throw unreadable("bloco de CSS sem posição");
  const block = html.slice(loc.startOffset, loc.endOffset);
  const match = /^<style>([\s\S]*?)<\/style>$/.exec(block);
  if (!match || cssHash(match[1]!) !== attributeOf(signatures[0]!, "content")) throw unreadable("CSS gerado foi alterado manualmente");
  const target = preset === undefined ? undefined : CAPTION_STYLES[preset];
  let css = match[1]!;
  const shadowPattern = /^(      text-shadow: )([^;]+);$/m;
  const currentShadow = shadowPattern.exec(css);
  const shadowCss = (value: { color: string; opacity: number; blur: number }) => {
    const rgb = [1, 3, 5].map(i => parseInt(value.color.slice(i, i + 2), 16));
    return `0 2px ${value.blur}px rgba(${rgb.join(", ")}, ${value.opacity / 100})`;
  };
  if (!currentShadow || (options.shadow ? currentShadow[2] !== shadowCss(options.shadow) : !Object.values(CAPTION_STYLES).some(item => item.shadow === currentShadow[2]))) throw unreadable("sombra personalizada ou incompatível");
  if (shadow) css = css.replace(shadowPattern, (_whole, prefix) => `${prefix}${shadowCss(shadow)};`);
  if (align !== undefined) {
    const margins = { left: "0 auto", center: "auto", right: "auto 0" };
    const pattern = /^(      margin-inline: )(auto|0 auto|auto 0);$/m;
    const found = pattern.exec(css);
    if (!found || found[2] !== margins[options.align ?? "center"]) throw unreadable("alinhamento incompatível");
    css = css.replace(pattern, (_whole, prefix) => prefix + margins[align] + ";");
  }
  if (textAlign !== undefined) {
    const pattern = /^(      text-align: )(left|center|right);$/m;
    const found = pattern.exec(css);
    if (!found || found[2] !== (options.textAlign ?? "center")) throw unreadable("alinhamento de texto incompatível");
    css = css.replace(pattern, (_whole, prefix) => prefix + textAlign + ";");
  }
  if (font !== undefined) {
    const pattern = /^(      font-family: ")([^"\r\n]+)(", sans-serif;)$/m;
    const found = pattern.exec(css);
    if (!found || !allowedCaptionFont(found[2]!)) throw unreadable("fonte personalizada ou incompatível");
    css = css.replace(pattern, (_whole, prefix, _old, suffix) => prefix + font + suffix);
  }
  if (bottom !== undefined) {
    const pattern = /^(      bottom: )(\d+)px;$/m;
    const found = pattern.exec(css);
    if (!found || Number(found[2]) !== options.bottom) throw unreadable("posição de legenda incompatível");
    css = css.replace(pattern, `$1${bottom}px;`);
  }
  if (target || color !== undefined) {
    const base = color ?? "#ffffff";
    const basePattern = /^(      color: )#[0-9a-fA-F]{3,6};$/gm;
    const offPattern = /(@keyframes hl-off \{\s*to \{ color: )#[0-9a-fA-F]{3,6}(; \})/;
    if ([...css.matchAll(basePattern)].length !== 2 || !offPattern.test(css)) throw unreadable("regras de cor incompatíveis");
    css = css.replace(basePattern, (_whole, prefix) => prefix + base + ";");
    css = css.replace(offPattern, (_whole, prefix, suffix) => prefix + base + suffix);
  }
  if (highlight !== undefined) {
    const pattern = /(@keyframes hl-on \{\s*to \{ color: )[^;]+(; \})/;
    if (!pattern.test(css)) throw unreadable("regra de destaque incompatível");
    css = css.replace(pattern, (_whole, prefix, suffix) => prefix + highlight + suffix);
  }
  if (background) {
    const pattern = /^(      background: )[^;]+;$/m;
    if (!pattern.test(css)) throw unreadable("regra de fundo incompatível");
    const rgb = [1, 3, 5].map(i => parseInt(background.color.slice(i, i + 2), 16));
    css = css.replace(pattern, (_whole, prefix) => `${prefix}rgba(${rgb.join(", ")}, ${background.opacity / 100});`);
  }
  if (stroke) {
    const pattern = /^(      -webkit-text-stroke: )(?:0 transparent|\d+px #[0-9a-fA-F]{3,6});$/m;
    if (!pattern.test(css)) throw unreadable("regra de contorno incompatível");
    css = css.replace(pattern, (_whole, prefix) => `${prefix}${stroke.width}px ${stroke.color};`);
  }
  if (target) for (const [pattern, replacement] of [
    [/^(      background: ).*;$/m, `$1${target.background};`],
    [/^(      text-shadow: ).*;$/m, `$1${target.shadow};`],
    [/^(      -webkit-text-stroke: ).*;$/m, `$1${target.stroke};`],
    [/^(      to \{ color: ).*(; \})$/m, `$1${target.highlight}$2`],
  ] as Array<[RegExp, string]>) {
    if (!pattern.test(css)) throw unreadable("regras de modelo incompatíveis");
    css = css.replace(pattern, replacement);
  }
  const meta = captionsMetaOf(document)!;
  const metaLoc = meta.sourceCodeLocation;
  const sigLoc = signatures[0]!.sourceCodeLocation;
  if (!metaLoc || !sigLoc) throw unreadable("metadados sem posição");
  const replacements = [
    { start: loc.startOffset, end: loc.endOffset, value: `<style>${css}</style>` },
    { start: metaLoc.startOffset, end: metaLoc.endOffset, value: `<meta name="${CAPTIONS_META}" content='${escapeHtml(JSON.stringify({ ...options, ...(target ? { shadow: undefined } : {}), ...(shadow ? { shadow } : {}), ...(target ? { highlight: target.highlight, textColor: "#ffffff", backgroundColor: "#000000", backgroundOpacity: target.background === "transparent" ? 0 : Math.round(Number(/, ([\d.]+)\)/.exec(target.background)![1]) * 100) } : {}), ...(target ? { strokeColor: target.stroke.includes("transparent") ? "#000000" : target.stroke.split(" ")[1]!.replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, "#$1$1$2$2$3$3"), strokeWidth: parseInt(target.stroke) } : {}), ...(stroke ? { strokeColor: stroke.color, strokeWidth: stroke.width } : {}), ...(background ? { backgroundColor: background.color, backgroundOpacity: background.opacity } : {}), ...(color !== undefined ? { textColor: color } : {}), ...(highlight !== undefined ? { highlight } : {}), ...(bottom !== undefined ? { bottom } : {}), ...(align !== undefined ? { align } : {}), ...(textAlign !== undefined ? { textAlign } : {}), ...(font !== undefined ? { font } : {}) }))}'>` },
    { start: sigLoc.startOffset, end: sigLoc.endOffset, value: `<meta name="frankframes:caption-css" content="${cssHash(css)}">` },
  ].sort((a, b) => b.start - a.start);
  for (const item of replacements) html = html.slice(0, item.start) + item.value + html.slice(item.end);
  return html;
}

interface HtmlNode {
  nodeName: string;
  value?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: HtmlNode[];
  content?: HtmlNode;
  sourceCodeLocation?: { startOffset: number; endOffset: number; endTag?: unknown } | null;
}

const attributeOf = (node: HtmlNode, name: string): string | undefined => node.attrs?.find((item) => item.name === name)?.value;

function* elementsOf(node: HtmlNode): Generator<HtmlNode> {
  for (const child of node.childNodes ?? []) {
    yield child;
    yield* elementsOf(child);
  }
  if (node.content !== undefined) yield* elementsOf(node.content);
}

const textOf = (node: HtmlNode): string => (node.nodeName === "#text" ? (node.value ?? "") : (node.childNodes ?? []).map(textOf).join(""));

const unreadable = (message: string): EditError => new EditError("E_CAPTIONS_LEGACY", message, "gere de novo com frankframes captions");

const captionsMetaOf = (document: HtmlNode): HtmlNode | undefined => {
  for (const node of elementsOf(document)) if (node.nodeName === "meta" && attributeOf(node, "name") === CAPTIONS_META) return node;
  return undefined;
};

/** Diz se o HTML é um arquivo de legendas (tem a meta), sem conferir o conteúdo. */
export function hasCaptionMeta(html: string): boolean {
  return captionsMetaOf(parse(html) as unknown as HtmlNode) !== undefined;
}

function readLayout(raw: string): CaptionLayout {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw unreadable(`a meta ${CAPTIONS_META} não é um JSON válido: ${(error as Error).message}`);
  }
  const layout = (typeof value === "object" && value !== null ? value : {}) as Partial<CaptionLayout>;
  const positive = (item: unknown): boolean => typeof item === "number" && Number.isFinite(item) && item > 0;
  const motion = layout.motion as Partial<CaptionMotion> | undefined;
  if (
    layout.v !== 1 ||
    (layout.preserveText !== undefined && typeof layout.preserveText !== "boolean") ||
    ![layout.width, layout.height, layout.fontSize, layout.maxChars, layout.maxLines, layout.maxWords].every(positive) ||
    !Number.isFinite(layout.bottom) ||
    (layout.align !== undefined && !["left", "center", "right"].includes(layout.align)) ||
    (layout.textAlign !== undefined && !["left", "center", "right"].includes(layout.textAlign)) ||
    typeof layout.highlight !== "string" ||
    (layout.font !== undefined && typeof layout.font !== "string") ||
    (layout.textColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(layout.textColor)) ||
    (layout.shadow !== undefined && (typeof layout.shadow !== "object" || layout.shadow === null || !/^#[0-9a-fA-F]{6}$/.test(layout.shadow.color) || !Number.isInteger(layout.shadow.opacity) || layout.shadow.opacity < 0 || layout.shadow.opacity > 100 || !Number.isInteger(layout.shadow.blur) || layout.shadow.blur < 0 || layout.shadow.blur > 50)) ||
    (layout.strokeColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(layout.strokeColor)) ||
    (layout.strokeWidth !== undefined && (!Number.isInteger(layout.strokeWidth) || layout.strokeWidth < 0 || layout.strokeWidth > 100)) ||
    (layout.backgroundColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(layout.backgroundColor)) ||
    (layout.backgroundOpacity !== undefined && (!Number.isInteger(layout.backgroundOpacity) || layout.backgroundOpacity < 0 || layout.backgroundOpacity > 100)) ||
    (motion !== undefined && (typeof motion?.enter !== "string" || (motion.exit !== undefined && typeof motion.exit !== "string")))
  ) {
    throw unreadable(`a meta ${CAPTIONS_META} não está no formato v: 1`);
  }
  return layout as CaptionLayout;
}

/** Palavra como está no arquivo; `unit` é o `data-unit` gravado (com motion). */
type StoredWord = Omit<TimedWord, "at"> & { unit?: number };

interface StoredCue {
  id: string;
  start: string;
  duration: string;
  text: string;
  /** `null` = legenda por frase. */
  words: StoredWord[] | null;
  /** Posição do elemento inteiro no arquivo. */
  startOffset: number;
  endOffset: number;
}

const SECONDS = /^\d+(\.\d+)?$/;

/** `animation-delay:<início>s,<fim>s`. O formato antigo (um delay mais `animation-duration`) não é lido. */
const WORD_TIMING = /(?:^|;)\s*animation-delay:\s*(\d+(?:\.\d+)?)s\s*,\s*(\d+(?:\.\d+)?)s\s*(?:;|$)/;

function readTiming(style: string, id: string): { fromMs: number; forMs: number } {
  const found = WORD_TIMING.exec(style);
  if (found === null) throw unreadable(`legenda ${id}: palavra sem o início e o fim em animation-delay (formato antigo ou mexido)`);
  const fromMs = toMs(Number(found[1]));
  const forMs = toMs(Number(found[2])) - fromMs;
  if (forMs < 0) throw unreadable(`legenda ${id}: o fim de uma palavra vem antes do início dela`);
  return { fromMs, forMs };
}

function readCue(node: HtmlNode, id: string, preserveText = false): StoredCue {
  const start = attributeOf(node, "data-start") ?? "";
  const duration = attributeOf(node, "data-duration") ?? "";
  if (!SECONDS.test(start) || !SECONDS.test(duration)) throw unreadable(`legenda ${id}: data-start e data-duration precisam ser números`);
  const location = node.sourceCodeLocation;
  if (!location || !location.endTag) throw unreadable(`legenda ${id}: elemento sem tag de fechamento`);
  const spans: HtmlNode[] = [];
  let text = "";
  for (const child of node.childNodes ?? []) {
    if (child.nodeName === "#text") text += child.value ?? "";
    else if (child.nodeName === "br") text += preserveText ? "\n" : " ";
    else if (child.nodeName === "span" && attributeOf(child, "class") === "w") {
      spans.push(child);
      text += textOf(child);
    } else throw unreadable(`legenda ${id}: elemento <${child.nodeName}> fora do formato gerado`);
  }
  const words =
    spans.length === 0
      ? null
      : spans.map((span) => {
          const style = attributeOf(span, "style") ?? "";
          const unit = attributeOf(span, "data-unit");
          if (unit !== undefined && !SECONDS.test(unit)) throw unreadable(`legenda ${id}: data-unit precisa ser um número`);
          return {
            word: textOf(span),
            ...readTiming(style, id),
            ...(unit === undefined ? {} : { unit: Number(unit) }),
          };
        });
  return {
    id,
    start,
    duration,
    text: preserveText && words === null ? text : (words === null ? text : words.map((word) => word.word).join(" ")).replace(/\s+/g, " ").trim(),
    words,
    startOffset: location.startOffset,
    endOffset: location.endOffset,
  };
}

function parseCaptions(html: string): { options: CaptionLayout; cues: StoredCue[] } {
  const document = parse(html, { sourceCodeLocationInfo: true }) as unknown as HtmlNode;
  const meta = captionsMetaOf(document);
  if (meta === undefined) throw unreadable(`arquivo sem a meta ${CAPTIONS_META}: não são legendas editáveis (versão antiga ou outro arquivo)`);
  const options = readLayout(attributeOf(meta, "content") ?? "");
  const cues: StoredCue[] = [];
  const seen = new Set<string>();
  for (const node of elementsOf(document)) {
    if (node.nodeName !== "div" || !(attributeOf(node, "class") ?? "").split(/\s+/).includes("caption")) continue;
    const id = attributeOf(node, "data-clip-id");
    if (id === undefined || seen.has(id)) throw unreadable(id === undefined ? "legenda sem data-clip-id" : `data-clip-id repetido nas legendas: ${id}`);
    seen.add(id);
    cues.push(readCue(node, id, options.preserveText));
  }
  return { options, cues };
}

/** Legenda lida de um arquivo; tempos em segundos da própria sub-composição. */
export interface CaptionCue {
  id: string;
  start: number;
  end: number;
  text: string;
  /** `null` = legenda por frase. */
  words: CaptionWord[] | null;
}

export function readCaptionFile(html: string): { options: CaptionLayout; cues: CaptionCue[] } {
  const { options, cues } = parseCaptions(html);
  if (options.strokeWidth === undefined || options.strokeColor === undefined) {
    const match = /^      -webkit-text-stroke: (0|\d+px) (transparent|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6});$/m.exec(html);
    if (match) { options.strokeWidth = parseInt(match[1]!); options.strokeColor = match[2] === "transparent" ? "#000000" : match[2]!.replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, "#$1$1$2$2$3$3").toLowerCase(); }
  }
  if (options.backgroundOpacity === undefined) {
    const match = /^      background: (transparent|rgba\(0, 0, 0, ([\d.]+)\));$/m.exec(html);
    if (match) { options.backgroundColor = "#000000"; options.backgroundOpacity = match[1] === "transparent" ? 0 : Math.round(Number(match[2]) * 100); }
  }
  return {
    options,
    cues: cues.map((cue) => ({
      id: cue.id,
      start: Number(cue.start),
      end: (toMs(Number(cue.start)) + toMs(Number(cue.duration))) / 1000,
      text: cue.text,
      words: cue.words?.map((word) => ({ start: word.fromMs / 1000, end: (word.fromMs + word.forMs) / 1000, word: word.word })) ?? null,
    })),
  };
}

/**
 * Reparte `[fromMs, endMs]` entre as palavras pelo número de caracteres: milissegundos inteiros, encadeados,
 * cada palavra com pelo menos 1 ms.
 */
function spreadWords(tokens: string[], fromMs: number, endMs: number): StoredWord[] {
  const total = endMs - fromMs;
  if (total < tokens.length) {
    throw new EditError("E_ATTRIBUTE_INVALID", `o trecho trocado não tem tempo para ${tokens.length} palavras (${Math.max(0, total)} ms)`, "use menos palavras no trecho trocado");
  }
  const sizes = tokens.map((token) => [...token].length);
  const characters = sizes.reduce((sum, size) => sum + size, 0);
  const edges = [fromMs];
  let before = 0;
  for (let i = 1; i < tokens.length; i++) {
    before += sizes[i - 1]!;
    const wanted = fromMs + Math.round((total * before) / characters);
    edges.push(Math.min(Math.max(wanted, edges[i - 1]! + 1), endMs - (tokens.length - i)));
  }
  edges.push(endMs);
  return tokens.map((word, i) => ({ word, fromMs: edges[i]!, forMs: edges[i + 1]! - edges[i]! }));
}

/**
 * Tempos do texto novo. Mesma quantidade de palavras: cada uma fica com os seus. Outra quantidade: as iguais no
 * começo e no fim mantêm os tempos e o miolo novo reparte o intervalo do miolo antigo. Com um dos miolos vazio
 * (só inserção ou só remoção), a vizinha anterior entra nos dois; sem anterior, a seguinte.
 */
function retimeWords(old: StoredWord[], tokens: string[]): StoredWord[] {
  if (tokens.length === old.length) return old.map((word, i) => ({ ...word, word: tokens[i]! }));
  const shorter = Math.min(old.length, tokens.length);
  let head = 0;
  while (head < shorter && old[head]!.word === tokens[head]) head++;
  let tail = 0;
  while (tail < shorter - head && old[old.length - 1 - tail]!.word === tokens[tokens.length - 1 - tail]) tail++;
  if (head + tail === shorter) {
    if (head > 0) head--;
    else tail--;
  }
  const replaced = old.slice(head, old.length - tail);
  const first = replaced[0]!;
  const last = replaced.at(-1)!;
  const spread = spreadWords(tokens.slice(head, tokens.length - tail), first.fromMs, last.fromMs + last.forMs).map(
    // A âncora gravada continua valendo para o instante que não mudou: o início do trecho.
    (word, i): StoredWord => (i === 0 && first.unit !== undefined ? { ...word, unit: first.unit } : word),
  );
  return [...old.slice(0, head), ...spread, ...old.slice(old.length - tail)];
}

/**
 * Troca o texto de uma legenda e devolve o arquivo com só aquele elemento redesenhado (por posição; o resto fica
 * byte a byte). Os tempos das palavras são os de `retimeWords`.
 */
export function editCaptionText(html: string, cueId: string, text: string): string {
  const { options, cues } = parseCaptions(html);
  const cue = cues.find((item) => item.id === cueId);
  if (cue === undefined) {
    throw new EditError("E_CAPTIONS_CUE_NOT_FOUND", `legenda não encontrada: ${cueId}`, "recarregue a lista de legendas: o arquivo pode ter sido gerado de novo");
  }
  const tokens = text.trim().split(/\s+/).filter((token) => token !== "");
  if (tokens.length === 0) throw new EditError("E_ATTRIBUTE_INVALID", `a legenda ${cueId} não pode ficar vazia`, "escreva o texto da legenda");
  // A âncora gravada vale: a geração a calculou com a fala sem arredondar, e refazê-la dos ms erraria por 1 ms.
  const words: TimedWord[] =
    cue.words === null
      ? []
      : retimeWords(cue.words, tokens).map(({ word, fromMs, forMs, unit }) => ({ word, fromMs, forMs, at: unit ?? fromMs / 1000 - Number(cue.start) }));
  const source: CueSource = { id: cue.id, start: cue.start, duration: cue.duration, text: options.preserveText && cue.words === null ? text : tokens.join(" "), words };
  let element: string;
  try {
    element = renderCue(source, options);
  } catch (error) {
    // O que `renderCue` recusa é motion que não cabe na legenda com este texto.
    throw new EditError("E_ATTRIBUTE_INVALID", (error as Error).message, "use um texto que caiba no tempo da legenda ou gere de novo com outro motion");
  }
  return html.slice(0, cue.startOffset) + element + html.slice(cue.endOffset);
}

/** Desloca cues e atrasos de palavras reconhecidos, sem reserializar texto nem estilo. */
export function shiftCaptions(html: string, delta: number, lower: number, upper: number): string {
  if (![delta, lower, upper].every(Number.isFinite) || Math.abs(delta * 1000 - Math.round(delta * 1000)) > 1e-7 || lower < 0 || upper < lower)
    throw new EditError("E_ATTRIBUTE_INVALID", "Deslocamento inválido", "informe segundos com até três casas decimais e um host válido");
  const { options, cues } = parseCaptions(html);
  if (options.motion)
    throw new EditError("E_ATTRIBUTE_INVALID", "Deslocamento em lote não suporta motion", "remova o motion antes de deslocar");
  const nodes = [...elementsOf(parse(html) as unknown as HtmlNode)];
  if (nodes.some(node => node.nodeName === "script" || ["data-enter", "data-exit", "data-emphasis", "data-camera", "data-transition", "data-keyframes", "data-split", "data-unit"].some(name => attributeOf(node, name) !== undefined)))
    throw new EditError("E_ATTRIBUTE_INVALID", "Deslocamento em lote não suporta motion", "remova o motion ou use legendas simples");
  changeCaptionVisual(html);
  let result = html;
  for (const cue of [...cues].reverse()) {
    const element = html.slice(cue.startOffset, cue.endOffset);
    const tagEnd = element.indexOf(">");
    const tag = element.slice(0, tagEnd + 1);
    if (tagEnd < 0 || /\bdata-(?:motion|unit|end|offset|duration-[\w-]+|start-[\w-]+)\s*=/i.test(element) || /\b(?:animation|transition)\s*:/i.test(element))
      throw new EditError("E_ATTRIBUTE_INVALID", "Legenda com motion ou temporização adicional não suportada", "use legendas simples sem motion");
    if ([cue.start, cue.duration].some(value => Math.abs(Number(value) * 1000 - Math.round(Number(value) * 1000)) > 1e-7))
      throw new EditError("E_ATTRIBUTE_INVALID", "Legenda tem precisão superior a milissegundos", "use legendas com tempos em milissegundos");
    const startMs = Math.round(Number(cue.start) * 1000) + Math.round(delta * 1000);
    const endMs = startMs + Math.round(Number(cue.duration) * 1000);
    if (startMs < lower * 1000 - 1e-7 || endMs > upper * 1000 + 1e-7)
      throw new EditError("E_ATTRIBUTE_INVALID", "Deslocamento deixa legenda fora do host", "ajuste o deslocamento para manter todas as legendas dentro do host");
    const pattern = /(\sdata-start\s*=\s*)(["'])([^"']*)\2/gi;
    if ([...tag.matchAll(pattern)].length !== 1) throw unreadable("atributo data-start não suportado");
    const wordPattern = /animation-delay:(\d+\.\d{3})s,(\d+\.\d{3})s/g;
    const matches = [...element.matchAll(wordPattern)];
    if (matches.length !== (cue.words?.length ?? 0) || cue.words?.some((word, i) => word.fromMs !== Math.round(Number(matches[i]?.[1]) * 1000) || word.fromMs + word.forMs !== Math.round(Number(matches[i]?.[2]) * 1000) || word.fromMs < Math.round(Number(cue.start) * 1000) || word.fromMs + word.forMs > Math.round((Number(cue.start) + Number(cue.duration)) * 1000)))
      throw unreadable(`legenda ${cue.id}: tempos de palavras ambíguos ou fora da legenda`);
    const shiftedElement = element.replace(wordPattern, (_all, from: string, end: string) => `animation-delay:${cssSeconds(Math.round(Number(from) * 1000) + Math.round(delta * 1000))},${cssSeconds(Math.round(Number(end) * 1000) + Math.round(delta * 1000))}`);
    const updated = delta === 0 ? element : tag.replace(pattern, (_all, prefix: string, quote: string) => `${prefix}${quote}${startMs / 1000}${quote}`) + shiftedElement.slice(tagEnd + 1);
    result = result.slice(0, cue.startOffset) + updated + result.slice(cue.endOffset);
  }
  return result;
}

/** Edita limites em milissegundos preservando os instantes absolutos das palavras. */
export function editCaptionTiming(html: string, cueId: string, start: number, end: number): string {
  if (![start, end].every(Number.isFinite) || start < 0 || end <= start || Math.abs(start * 1000 - Math.round(start * 1000)) > 1e-7 || Math.abs(end * 1000 - Math.round(end * 1000)) > 1e-7)
    throw new EditError("E_ATTRIBUTE_INVALID", "Intervalo inválido ou com precisão maior que milissegundos", "informe início e fim em segundos com até três casas decimais");
  const { cues } = parseCaptions(html);
  const cue = cues.find((item) => item.id === cueId);
  if (!cue) throw new EditError("E_CAPTIONS_CUE_NOT_FOUND", `legenda não encontrada: ${cueId}`, "recarregue as legendas");
  if (cue.words?.some((word) => word.fromMs < Math.round(start * 1000) || word.fromMs + word.forMs > Math.round(end * 1000)))
    throw new EditError("E_CAPTION_WORD_OUTSIDE", "O intervalo deixa uma palavra fora da legenda", "inclua os tempos de todas as palavras");
  const duration = (Math.round(end * 1000) - Math.round(start * 1000)) / 1000;
  let element = html.slice(cue.startOffset, cue.endOffset);
  // Só altera atributos inequívocos da tag de abertura; animações exigem validação própria.
  const tagEnd = element.indexOf(">");
  const tag = element.slice(0, tagEnd + 1);
  if (tagEnd < 0) throw unreadable(`legenda ${cueId}: tag incompleta`);
  const replaceTime = (source: string, name: string, value: string): string => {
    const pattern = new RegExp(`(\\s${name}\\s*=\\s*)(["'])([^"']*)\\2`, "gi");
    const matches = [...source.matchAll(pattern)];
    if (matches.length !== 1) throw unreadable(`atributo ${name} não suportado`);
    return source.replace(pattern, (_all, prefix: string, quote: string) => `${prefix}${quote}${value}${quote}`);
  };
  const updated = replaceTime(replaceTime(tag, "data-start", String(start)), "data-duration", String(duration));
  element = updated + element.slice(tagEnd + 1);
  if (/\bdata-unit\s*=/i.test(element)) {
    if (!cue.words || cue.words.some((word) => word.unit === undefined))
      throw new EditError("E_CAPTIONS_LEGACY", "Âncoras de motion incompatíveis com as palavras", "use unidades numéricas em todas as palavras");
    const deltaMs = Math.round(Number(cue.start) * 1000) - Math.round(start * 1000);
    let index = 0;
    element = element.replace(/(\sdata-unit\s*=\s*)(["'])([^"']*)\2/gi, (_all, prefix: string, quote: string) => {
      const word = cue.words![index++];
      if (!word || word.unit === undefined) throw unreadable(`legenda ${cueId}: unidades incompatíveis`);
      const value = Math.round(word.unit * 1000) + deltaMs;
      if (value < 0) throw new EditError("E_ATTRIBUTE_INVALID", "A entrada de uma palavra ficaria antes da legenda", "antecipe o início da legenda");
      return `${prefix}${quote}${(value / 1000).toFixed(3)}${quote}`;
    });
    if (index !== cue.words.length) throw unreadable(`legenda ${cueId}: unidades incompatíveis`);
  }
  const result = html.slice(0, cue.startOffset) + element + html.slice(cue.endOffset);
  const errors = loadComposition(result).diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (errors.length) throw new EditError("E_ATTRIBUTE_INVALID", `Intervalo incompatível: ${errors.map((d) => `${d.code}: ${d.message}`).join("; ")}`, errors[0]!.hint ?? "ajuste o intervalo ou o motion");
  return result;
}

/** Divide ou une somente elementos gerados intactos, sem motion que mudaria de aparência. */
function structuralCue(html: string, cue: StoredCue, options: CaptionLayout): CueSource {
  changeCaptionPreset(html, Object.keys(CAPTION_STYLES)[0] as CaptionStyle);
  if (options.motion) throw new EditError("E_ATTRIBUTE_INVALID", "Motion não pode ser preservado nesta operação", "remova o motion antes de dividir ou unir");
  const source: CueSource = { id: cue.id, start: cue.start, duration: cue.duration, text: cue.text, words: cue.words?.map(w => ({ ...w, at: w.fromMs / 1000 - Number(cue.start) })) ?? [] };
  if (html.slice(cue.startOffset, cue.endOffset) !== renderCue(source, options)) throw unreadable(`legenda ${cue.id}: elemento alterado não pode ser preservado`);
  return source;
}

/** Divide depois de `wordCount` palavras; para frases exige `time` em segundos. */
export function splitCaption(html: string, cueId: string, wordCount: number, time?: number): string {
  const { options, cues } = parseCaptions(html);
  const cue = cues.find(c => c.id === cueId);
  if (!cue) throw new EditError("E_CAPTIONS_CUE_NOT_FOUND", `legenda não encontrada: ${cueId}`, "recarregue as legendas");
  const source = structuralCue(html, cue, options);
  const tokens = source.text.split(" ");
  if (!Number.isInteger(wordCount) || wordCount < 1 || wordCount >= tokens.length) throw new EditError("E_ATTRIBUTE_INVALID", "Divisão deve ficar entre palavras", "escolha uma posição entre palavras");
  const start = toMs(Number(cue.start)), end = start + toMs(Number(cue.duration));
  let boundary: number;
  if (cue.words) {
    if (time !== undefined) throw new EditError("E_ATTRIBUTE_INVALID", "Karaokê usa o intervalo entre palavras", "omita o tempo explícito");
    const left = cue.words[wordCount - 1]!, right = cue.words[wordCount]!;
    boundary = right.fromMs;
    if (left.fromMs + left.forMs > boundary) throw new EditError("E_ATTRIBUTE_INVALID", "Palavras sobrepostas não podem ser divididas", "ajuste os tempos das palavras");
  } else {
    if (time === undefined || !Number.isFinite(time) || Math.abs(time * 1000 - Math.round(time * 1000)) > 1e-7) throw new EditError("E_ATTRIBUTE_INVALID", "Informe o tempo de divisão em milissegundos", "informe tempo em segundos com até três casas decimais");
    boundary = Math.round(time * 1000);
  }
  if (boundary <= start || boundary >= end || cue.words?.some((w, i) => i < wordCount ? w.fromMs < start || w.fromMs + w.forMs > boundary : w.fromMs < boundary || w.fromMs + w.forMs > end)) throw new EditError("E_ATTRIBUTE_INVALID", "Divisão incompatível com os tempos", "escolha um ponto dentro da legenda e entre palavras");
  let id = `${cue.id}-2`, n = 2;
  while (cues.some(c => c.id === id)) id = `${cue.id}-${++n}`;
  const make = (id: string, a: number, b: number, first: number, last: number): string => renderCue({ id, start: String(a / 1000), duration: String((b-a)/1000), text: tokens.slice(first,last).join(" "), words: source.words.slice(first,last).map(w => ({ ...w, at: w.fromMs / 1000 - a / 1000 })) }, options);
  return html.slice(0, cue.startOffset) + make(cue.id,start,boundary,0,wordCount) + "\n    " + make(id,boundary,end,wordCount,tokens.length) + html.slice(cue.endOffset);
}

/** Une legendas consecutivas e contíguas, preservando os tempos absolutos das palavras. */
export function mergeCaptions(html: string, firstId: string, secondId: string): string {
  const { options, cues } = parseCaptions(html);
  const i = cues.findIndex(c => c.id === firstId);
  if (i < 0 || cues[i + 1]?.id !== secondId) throw new EditError("E_ATTRIBUTE_INVALID", "Legendas devem ser consecutivas", "escolha legendas vizinhas na ordem");
  const a = cues[i]!, b = cues[i+1]!;
  const left = structuralCue(html,a,options), right = structuralCue(html,b,options);
  const start = toMs(Number(a.start)), boundary = start + toMs(Number(a.duration)), end = toMs(Number(b.start)) + toMs(Number(b.duration));
  if (boundary !== toMs(Number(b.start)) || end <= boundary || (a.words === null) !== (b.words === null) || (a.words ?? []).some(w => w.fromMs < start || w.fromMs + w.forMs > boundary) || (b.words ?? []).some(w => w.fromMs < boundary || w.fromMs + w.forMs > end)) throw new EditError("E_ATTRIBUTE_INVALID", "Legendas incompatíveis para união", "use legendas contíguas do mesmo tipo com palavras dentro do intervalo");
  if (!/^\s*$/.test(html.slice(a.endOffset,b.startOffset))) throw unreadable("conteúdo entre legendas não pode ser preservado");
  const element = renderCue({ id:a.id, start:a.start, duration:String((end-start)/1000), text:`${a.text} ${b.text}`, words:[...left.words,...right.words].map(w => ({ ...w, at: w.fromMs / 1000 - start / 1000 })) },options);
  return html.slice(0,a.startOffset) + element + html.slice(b.endOffset);
}

/** Retira o intervalo das legendas geradas, com texto autoral preservado nas legendas por frase. */
export function removeCaptionInterval(html: string, start: number, end: number): string {
  const first = toMs(start);
  const last = toMs(end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || last <= first) throw unreadable("intervalo de corte inválido");
  const { options, cues } = parseCaptions(html);
  const composition = loadComposition(html);
  if (!composition.ok || composition.duration.kind === "unresolved" || composition.clips.length !== cues.length) {
    throw unreadable("a faixa de legendas contém elementos que o corte não consegue preservar");
  }
  const mapTime = (time: number) => time - Math.min(last - first, Math.max(0, time - first));
  changeCaptionVisual(html);
  let result = html;
  for (const cue of cues.toReversed()) {
    const from = toMs(Number(cue.start));
    const to = from + toMs(Number(cue.duration));
    if (to <= first) continue;
    const newFrom = mapTime(from);
    const newTo = mapTime(to);
    const previous = html.slice(cue.startOffset, cue.endOffset);
    const inputWords = (cue.words ?? []).map(word => ({ ...word, at: (word.fromMs - from) / 1000 }));
    if (previous !== renderCue({ id: cue.id, start: cue.start, duration: cue.duration, text: cue.text, words: inputWords }, options)) {
      throw unreadable(`legenda ${cue.id} tem edição manual incompatível com o corte`);
    }
    if (options.motion && from < last && newTo > newFrom) throw unreadable(`o corte atravessa a animação da legenda ${cue.id}`);
    const words = inputWords.flatMap(word => {
      if (word.fromMs >= first && word.fromMs < last) return [];
      const fromMs = mapTime(word.fromMs);
      return [{ ...word, fromMs, forMs: mapTime(word.fromMs + word.forMs) - fromMs, at: (fromMs - newFrom) / 1000 }];
    });
    const element = newTo <= newFrom || (inputWords.length && !words.length) ? "" : renderCue({
      id: cue.id, start: String(newFrom / 1000), duration: String((newTo - newFrom) / 1000),
      text: cue.words ? words.map(word => word.word).join(" ") : cue.text, words,
    }, options);
    result = result.slice(0, cue.startOffset) + element + result.slice(cue.endOffset);
  }
  if (composition.duration.kind === "authored") {
    const next = mapTime(toMs(composition.duration.seconds)) / 1000;
    result = editComposition(result, { duration: next > 0 ? next : Math.max(0.001, composition.fps.den / composition.fps.num) });
  }
  return result;
}

/** Atrasa as falas posteriores e segura o destaque corrente durante uma pausa da fonte. */
export function insertCaptionPause(html: string, at: number, length: number): string {
  const point = toMs(at);
  const pause = toMs(at + length) - point;
  if (!Number.isFinite(at) || !Number.isFinite(length) || at < 0 || pause <= 0) throw unreadable("pausa de legenda inválida");
  const { options, cues } = parseCaptions(html);
  const composition = loadComposition(html);
  if (!composition.ok || composition.duration.kind === "unresolved" || composition.clips.length !== cues.length) {
    throw unreadable("a faixa contém elementos que a pausa não consegue preservar");
  }
  changeCaptionVisual(html);
  const later = (time: number) => time >= point ? time + pause : time;
  let result = html;
  for (const cue of cues.toReversed()) {
    const from = toMs(Number(cue.start));
    const to = from + toMs(Number(cue.duration));
    if (to <= point) continue;
    const previous = html.slice(cue.startOffset, cue.endOffset);
    const input = (cue.words ?? []).map(word => ({ ...word, at: (word.fromMs - from) / 1000 }));
    if (previous !== renderCue({ id: cue.id, start: cue.start, duration: cue.duration, text: cue.text, words: input }, options)) {
      throw unreadable(`legenda ${cue.id} tem edição manual incompatível com a pausa`);
    }
    if (options.motion && from < point) throw unreadable(`a pausa atravessa a animação da legenda ${cue.id}`);
    const newFrom = later(from);
    const words = input.map(word => {
      const fromMs = later(word.fromMs);
      const until = word.fromMs + word.forMs;
      const last = until > point || word.fromMs >= point ? until + pause : until;
      return { ...word, fromMs, forMs: last - fromMs, at: (fromMs - newFrom) / 1000 };
    });
    const element = renderCue({ id: cue.id, start: String(newFrom / 1000), duration: String((later(to) - newFrom) / 1000), text: cue.text, words }, options);
    result = result.slice(0, cue.startOffset) + element + result.slice(cue.endOffset);
  }
  if (composition.duration.kind === "authored" && composition.duration.seconds > at) {
    result = editComposition(result, { duration: later(toMs(composition.duration.seconds)) / 1000 });
  }
  return result;
}
