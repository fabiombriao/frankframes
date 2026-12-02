// FrankFrames — proprietário. Ver LICENSE na raiz.
import { parse } from "parse5";
import type { Diagnostic, MotionSource, MotionSplit, RawClip, RawComposition } from "./types.ts";
import { CODES, diag } from "./errors.ts";
import { parseFps, parseTimeExpr } from "./timing.ts";
import { clipSourceTimeAt, parseSpeedCurve } from "./speed.ts";
import type { SpeedCurve } from "./speed.ts";
import { parseVideoGrade } from "./video-grade.ts";
import { parseVideoOverlay } from "./video-overlay.ts";
import { MEDIA_TAGS, hasMotion, hasSplit, isHost, isTimed, motionAttrsOf, motionElements, nestedStartElements } from "./motion/targets.ts";
import type { DomNode } from "./motion/targets.ts";
import { parseKeyframes } from "./motion/keyframes.ts";
import { buildSplit, orphanUnits } from "./motion/split.ts";

type P5Node = DomNode;

const MEDIA = MEDIA_TAGS;
const MAX_DEPTH = 20;

export const ATTRS = {
  id: "data-composition-id",
  root: "data-root",
  start: "data-start",
  duration: "data-duration",
  offset: "data-offset",
  rate: "data-playback-rate",
  volume: "data-volume",
  track: "data-track",
  clipId: "data-clip-id",
  src: "data-composition-src",
  width: "data-width",
  height: "data-height",
  fps: "data-fps",
} as const;

function attr(node: P5Node, name: string): string | undefined {
  for (const a of node.attrs ?? []) if (a.name === name) return a.value;
  return undefined;
}

function has(node: P5Node, name: string): boolean {
  return (node.attrs ?? []).some((a) => a.name === name);
}

function num(raw: string | undefined): number | undefined {
  const v = (raw ?? "").trim();
  if (v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function* elements(nodes: P5Node[] | undefined): Generator<P5Node> {
  for (const n of nodes ?? []) {
    yield n;
    yield* elements(n.childNodes);
  }
}

function* includingTemplates(nodes: P5Node[] | undefined): Generator<P5Node> {
  for (const n of nodes ?? []) {
    yield n;
    yield* includingTemplates(n.content?.childNodes);
    yield* includingTemplates(n.childNodes);
  }
}

function hasNestedAudio(nodes: P5Node[] | undefined, inSubComposition = false): boolean {
  for (const node of nodes ?? []) {
    const nested = inSubComposition || isHost(node) || has(node, "data-ff-subcomposition");
    if (nested && (node.nodeName === "audio" ||
        (node.nodeName === "video" && attr(node, "data-has-audio") !== "false" && attr(node, "data-freeze-frame") !== "true"))) return true;
    if (hasNestedAudio(node.content?.childNodes, nested) || hasNestedAudio(node.childNodes, nested)) return true;
  }
  return false;
}

/** Raiz: `[data-composition-id][data-root="true"]`, senão o primeiro em ordem de documento. */
export function findRoot(doc: P5Node): P5Node | undefined {
  let first: P5Node | undefined;
  for (const node of elements(doc.childNodes)) {
    if (!has(node, ATTRS.id)) continue;
    if (attr(node, ATTRS.root) === "true") return node;
    first ??= node;
  }
  return first;
}

function templateRoot(template: P5Node): P5Node {
  for (const node of includingTemplates(template.content?.childNodes)) {
    if (node.nodeName !== "#text" && has(node, ATTRS.id)) return node;
  }
  return { nodeName: "#fragment", childNodes: template.content?.childNodes ?? [] };
}

/** Estado compartilhado da varredura: contador de ids gerados e elementos com motion. */
export interface ParseState {
  next: number;
  motion: MotionSource[];
  trustedCompiled?: boolean;
}

function buildClip(
  node: P5Node,
  depth: number,
  ordinal: number,
  diagnostics: Diagnostic[],
  counter: ParseState,
): RawClip | undefined {
  const tag = node.nodeName;
  const rawId = (counter.trustedCompiled ? attr(node, "data-ff-instance-id") : undefined) ?? attr(node, ATTRS.clipId) ?? attr(node, ATTRS.id);
  const id = rawId && rawId.trim() !== "" ? rawId.trim() : `${tag}#${ordinal}`;

  const startExpr = parseTimeExpr((counter.trustedCompiled ? attr(node, "data-ff-start-ref") : undefined) ?? attr(node, ATTRS.start), 0);
  if (!startExpr) {
    diagnostics.push(
      diag(CODES.START_INVALID, "error", `data-start inválido em "${id}": ${JSON.stringify(attr(node, ATTRS.start))}`, {
        clipId: id,
        hint: 'use um número de segundos, um id de clip, ou "id + 1" / "id - 0.5"',
      }),
    );
    return undefined;
  }

  const duration = num(attr(node, ATTRS.duration));
  if (duration !== undefined && duration < 0) {
    diagnostics.push(
      diag(CODES.DURATION_INVALID, "error", `data-duration negativo em "${id}"`, {
        clipId: id,
        hint: "duração é segundos >= 0; remova o atributo para derivar do conteúdo",
      }),
    );
    return undefined;
  }

  for (const [name, raw] of [
    [ATTRS.offset, attr(node, ATTRS.offset)],
    [ATTRS.rate, attr(node, ATTRS.rate)],
    [ATTRS.volume, attr(node, ATTRS.volume)],
    ["data-fade-in", attr(node, "data-fade-in")],
    ["data-fade-out", attr(node, "data-fade-out")],
  ] as const) {
    if (raw !== undefined && raw.trim() !== "" && !Number.isFinite(Number(raw.trim()))) {
      diagnostics.push(
        diag(CODES.NUMBER_INVALID, "error", `${name} não numérico em "${id}": ${JSON.stringify(raw)}`, {
          clipId: id,
          hint: "use segundos decimais (1.5) — vírgula e sufixo como \"x\" não são aceitos",
        }),
      );
    }
  }

  const offset = num(attr(node, ATTRS.offset)) ?? 0;
  if (offset < 0) {
    diagnostics.push(
      diag(CODES.OFFSET_INVALID, "error", `data-offset negativo em "${id}"`, {
        clipId: id,
        hint: "data-offset é o instante dentro da fonte; não pode ser negativo",
      }),
    );
  }

  let rate = num(attr(node, ATTRS.rate)) ?? 1;
  if (rate < 0.1 || rate > 10) {
    diagnostics.push(
      diag(CODES.RATE_CLAMPED, "warning", `data-playback-rate ${rate} fora de [0.1, 10] em "${id}"; ajustado`, {
        clipId: id,
      }),
    );
    rate = Math.min(10, Math.max(0.1, rate));
  }

  const curveRaw = attr(node, "data-speed-curve");
  let speedCurve: SpeedCurve | undefined;
  if (curveRaw !== undefined) {
    try { speedCurve = parseSpeedCurve(JSON.parse(curveRaw)); } catch { /* ignora-erro: JSON inválido é diagnosticado logo abaixo */ }
    const span = duration !== undefined ? clipSourceTimeAt(duration, rate, speedCurve) : 0;
    if (speedCurve === undefined || !(span > 0 && Number.isFinite(span)) || (tag !== "video" && tag !== "audio") || !attr(node, "src")?.trim() ||
        attr(node, "data-freeze-frame") !== undefined || attr(node, "data-frame-interpolation") !== undefined) {
      diagnostics.push(diag(CODES.MEDIA_SPEED_CURVE_INVALID, "error", `curva de velocidade inválida em "${id}"`, {
        clipId: id, hint: "use áudio ou vídeo com duração explícita, 2 a 32 pontos crescentes desde 0, velocidade de 0.1 a 10 e sem pausa ou interpolação",
      }));
      speedCurve = undefined;
    }
  }

  const volume = num(attr(node, ATTRS.volume));
  if (volume !== undefined && volume < 0) {
    diagnostics.push(
      diag(CODES.VOLUME_INVALID, "error", `data-volume negativo em "${id}"`, { clipId: id, hint: "ganho linear: 0 = silêncio, 1 = 0 dB" }),
    );
  } else if (volume !== undefined && volume > 4) {
    diagnostics.push(
      diag(CODES.VOLUME_HIGH, "warning", `data-volume ${volume} em "${id}" amplifica +12 dB ou mais`, { clipId: id }),
    );
  }

  // `data-keyframes` do próprio clip: volume (áudio) e propriedades visuais (§7b.7).
  const rawKeyframes = attr(node, "data-keyframes");
  const ownKeyframes =
    rawKeyframes !== undefined && rawKeyframes.trim() !== ""
      ? parseKeyframes(rawKeyframes, { clipId: id, own: true, tag, diagnostics })
      : undefined;
  const rawVolumeKeyframes = attr(node, "data-volume-keyframes");
  const separateVolume = rawVolumeKeyframes !== undefined && rawVolumeKeyframes.trim() !== ""
    ? parseKeyframes(rawVolumeKeyframes, { clipId: id, own: true, tag, diagnostics }) : undefined;
  if (rawVolumeKeyframes !== undefined) {
    let valid = false;
    try {
      const points: unknown = JSON.parse(rawVolumeKeyframes);
      valid = Array.isArray(points) && points.every((point: unknown) => typeof point === "object" && point !== null && !Array.isArray(point) && Object.keys(point).every(key => key === "time" || key === "volume") && "volume" in point);
    } catch { /* ignora-erro: JSON inválido é diagnosticado logo abaixo */ }
    if (!valid || (ownKeyframes?.volume.length ?? 0) > 0) diagnostics.push(diag(CODES.KEYFRAME_INVALID, "error", `data-volume-keyframes inválido ou conflitante em "${id}"`, { clipId: id, hint: "use somente time e volume e remova volume de data-keyframes" }));
  }
  const volumePoints = separateVolume?.volume ?? ownKeyframes?.volume ?? [];
  const keyframes = volumePoints.length > 0 ? volumePoints : undefined;

  const role = attr(node, "data-audio-role");
  if (role !== undefined && !["voice", "music", "sfx"].includes(role)) {
    diagnostics.push(
      diag(CODES.NUMBER_INVALID, "error", `data-audio-role inválido em "${id}": ${JSON.stringify(role)}`, {
        clipId: id,
        hint: "use voice, music ou sfx",
      }),
    );
  }

  const fadeIn = num(attr(node, "data-fade-in"));
  const fadeOut = num(attr(node, "data-fade-out"));
  for (const [name, value] of [["data-fade-in", fadeIn], ["data-fade-out", fadeOut]] as const) {
    if (value !== undefined && value < 0) {
      diagnostics.push(
        diag(CODES.FADE_INVALID, "error", `${name} negativo em "${id}"`, {
          clipId: id,
          hint: "fade é segundos >= 0",
        }),
      );
    }
  }

  const fadeElapsedRaw = attr(node, "data-fade-elapsed"), fadeDurationRaw = attr(node, "data-fade-duration");
  const reversedWindow = attr(node, "data-playback-reverse") === "true";
  const fadePadding = attr(node, "data-fade-source-padding");
  let fadeElapsed: number | undefined, fadeDuration: number | undefined;
  if (fadeElapsedRaw !== undefined || fadeDurationRaw !== undefined) {
    const elapsed = num(fadeElapsedRaw), duration = num(fadeDurationRaw);
    const authored = num(attr(node, "data-duration"));
    const offset = num(attr(node, "data-offset")) ?? 0;
    const offsetTolerance = (1 + Math.abs(rate)) * 0.00000051 + 1e-9;
    const sourceBefore = elapsed === undefined ? 0 : -clipSourceTimeAt(-elapsed, rate, speedCurve);
    if (elapsed === undefined || elapsed < 0 || duration === undefined || duration <= 0 || authored === undefined || elapsed + authored > duration + 1e-9 ||
        (!reversedWindow && fadePadding !== "true" && offset + offsetTolerance < sourceBefore)) {
      diagnostics.push(diag(CODES.NUMBER_INVALID, "error", `âncora de fade inválida em "${id}"`, { clipId: id, hint: "informe janela original válida e offset suficiente para a velocidade" }));
    } else { fadeElapsed = elapsed; fadeDuration = duration; }
  }
  if (fadePadding !== undefined && (fadePadding !== "true" || fadeDuration === undefined || (tag !== "video" && tag !== "audio"))) {
    diagnostics.push(diag(CODES.NUMBER_INVALID, "error", `data-fade-source-padding inválido em "${id}"`, { clipId: id }));
  }

  const rawTrack = attr(node, ATTRS.track);
  let track = 0;
  if (rawTrack !== undefined) {
    const parsed = Number(rawTrack.trim());
    if (Number.isInteger(parsed)) track = parsed;
    else diagnostics.push(diag(CODES.TRACK_INVALID, "warning", `data-track não inteiro em "${id}"; assumido 0`, { clipId: id }));
  }

  const isSubComposition = has(node, ATTRS.src) || has(node, ATTRS.id) || (counter.trustedCompiled === true && attr(node, "data-ff-subcomposition") === "true");

  // Host de sub-composição é uma fronteira de escopo: o conteúdo dele (dentro de
  // `<template>` ou como filhos diretos) é outra composição, com tempo local.
  const children: RawClip[] = [];
  let nestedDuration: number | undefined;
  if (isSubComposition) {
    const template = [...elements(node.childNodes)].find((n) => n.nodeName === "template");
    if (template) {
      const root = templateRoot(template);
      if (root !== node) {
        nestedDuration = num(attr(root, ATTRS.duration));
        children.push(...collectClips(root, root, depth + 1, diagnostics, counter));
      }
    } else {
      children.push(...collectClips(node, node, depth + 1, diagnostics, counter));
    }
  }

  // Num clip comum o parser não desce: `data-start` num descendente não vira clip e o motion dele
  // conta a partir do clip dono (§7b.2). Avisar em vez de ignorar em silêncio.
  if (!isSubComposition) {
    for (const nested of nestedStartElements(node)) {
      const value = attr(nested, ATTRS.start) ?? "";
      const nestedId = attr(nested, ATTRS.clipId);
      const label = nestedId ? `<${nested.nodeName} data-clip-id="${nestedId}">` : `<${nested.nodeName}>`;
      diagnostics.push(
        diag(
          CODES.NESTED_START_IGNORED,
          "warning",
          `data-start="${value}" em ${label} dentro do clip "${id}" é ignorado: ele não vira clip e o motion dele usa o início do clip dono`,
          {
            clipId: id,
            hint: "tire o data-start e use at= (ou o time de data-keyframes) relativo ao clip, ou mova o elemento para o topo da composição ou para um host de sub-composição",
          },
        ),
      );
    }
  }

  const clip: RawClip = {
    id,
    tag,
    startExpr,
    offset,
    playbackRate: rate,
    ...(speedCurve === undefined ? {} : { speedCurve }),
    track,
    isMedia: MEDIA[tag] === true,
    isSubComposition,
    depth,
    children,
  };
  const audioEq = attr(node, "data-audio-eq");
  if (audioEq !== undefined) {
    let values: unknown;
    try { values = JSON.parse(audioEq); } catch { values = undefined; }
    if ((tag === "video" || tag === "audio") && attr(node, "src")?.trim() && Array.isArray(values) && values.length === 3 && values.every(value => typeof value === "number" && Number.isFinite(value) && value >= -12 && value <= 12)) {
      clip.audioEq = [values[0], values[1], values[2]];
    } else {
      diagnostics.push(diag(CODES.NUMBER_INVALID, "error", `EQ de áudio inválido em "${id}"`, { clipId: id, hint: "use três ganhos em dB entre -12 e 12 em áudio ou vídeo com src" }));
    }
  }
  const interpolation = attr(node, "data-frame-interpolation");
  if (interpolation !== undefined) {
    if (tag === "video" && attr(node, "src")?.trim() && rate >= 0.25 && rate < 1 && (interpolation === "fast" || interpolation === "medium" || interpolation === "slow")) {
      clip.frameInterpolation = interpolation;
    } else {
      diagnostics.push(diag(CODES.FRAME_INTERPOLATION_INVALID, "error", 'interpolação exige um vídeo com src, velocidade de 0.25x a menos de 1x e qualidade fast, medium ou slow', { clipId: id }));
    }
  }
  const denoise = attr(node, "data-video-denoise");
  if (denoise !== undefined) {
    const strength = num(denoise);
    if (tag === "video" && attr(node, "src")?.trim() && strength !== undefined && strength >= 0 && strength <= 10) {
      if (strength > 0) clip.videoDenoise = strength;
    } else {
      diagnostics.push(diag(CODES.VIDEO_DENOISE_INVALID, "error", "redução de ruído exige vídeo com src e intensidade de 0 a 10", { clipId: id }));
    }
  }
  const stabilize = attr(node, "data-video-stabilize");
  if (stabilize !== undefined) {
    const strength = num(stabilize);
    if (tag === "video" && attr(node, "src")?.trim() && strength !== undefined && strength >= 0 && strength <= 100) {
      if (strength > 0) clip.videoStabilize = strength;
    } else {
      diagnostics.push(diag(CODES.VIDEO_STABILIZE_INVALID, "error", "estabilização exige vídeo com src e intensidade de 0 a 100", { clipId: id }));
    }
  }
  const matte = attr(node, "data-video-matte");
  if (matte !== undefined) {
    const strength = num(matte);
    if (tag === "video" && attr(node, "src")?.trim() && strength !== undefined && strength >= 0 && strength <= 100) {
      if (strength > 0) clip.videoMatte = strength;
    } else {
      diagnostics.push(diag(CODES.VIDEO_MATTE_INVALID, "error", "remoção de fundo exige vídeo com src e intensidade de 0 a 100", { clipId: id }));
    }
  }
  const grade = attr(node, "data-video-grade");
  if (grade !== undefined) {
    try { if (tag === "video" && attr(node, "src")?.trim()) clip.videoGrade = parseVideoGrade(JSON.parse(grade)); }
    catch { /* ignora-erro: JSON inválido é diagnosticado logo abaixo */ }
    if (clip.videoGrade === undefined) diagnostics.push(diag(CODES.VIDEO_GRADE_INVALID, "error", `ajuste de cor inválido em "${id}"`, {
      clipId: id, hint: "declare um objeto de ajustes em vídeo com src e use uma LUT .cube dentro do projeto",
    }));
  }
  const overlay = attr(node, "data-video-overlay");
  if (overlay !== undefined) {
    try { if (tag === "video" && attr(node, "src")?.trim()) clip.videoOverlay = parseVideoOverlay(JSON.parse(overlay)); }
    catch { /* ignora-erro: JSON inválido é diagnosticado logo abaixo */ }
    if (clip.videoOverlay === undefined) diagnostics.push(diag(CODES.VIDEO_OVERLAY_INVALID, "error", `sobreposição de vídeo inválida em "${id}"`, {
      clipId: id, hint: "declare posição, tamanho, opacidade e máscara normalizados em vídeo com src",
    }));
  }
  const authored = duration ?? nestedDuration;
  if (authored !== undefined) clip.authoredDuration = authored;
  const elapsedRaw = attr(node, "data-animation-elapsed");
  const originalRaw = attr(node, "data-animation-duration");
  const elapsed = num(elapsedRaw);
  const original = num(originalRaw);
  if ((elapsedRaw !== undefined && (elapsed === undefined || elapsed < 0)) ||
      (originalRaw !== undefined && (original === undefined || original < 0)) ||
      (elapsed !== undefined && elapsed > 0 && original === undefined) ||
      (original !== undefined && ((elapsed ?? 0) > original ||
        (authored !== undefined && (elapsed ?? 0) + authored > original + 1e-9)))) {
    diagnostics.push(diag(CODES.ANIMATION_ANCHOR_INVALID, "error", `âncora de animação inválida em "${id}"`, {
      clipId: id, hint: "use segundos finitos >= 0; informe a duração original e mantenha o intervalo visível dentro dela",
    }));
  }
  if (elapsed !== undefined) clip.animationElapsed = elapsed;
  if (original !== undefined) clip.animationDuration = original;
  const volumeElapsedRaw = attr(node, "data-volume-elapsed");
  const volumeElapsed = num(volumeElapsedRaw);
  if (volumeElapsedRaw !== undefined && (volumeElapsed === undefined || volumeElapsed < 0)) {
    diagnostics.push(diag(CODES.NUMBER_INVALID, "error", `data-volume-elapsed inválido em "${id}"`, { clipId: id, hint: "use segundos finitos >= 0" }));
  }
  if (volumeElapsed !== undefined) clip.volumeElapsed = volumeElapsed;
  const windowStartRaw = attr(node, "data-volume-window-start");
  const windowDurationRaw = attr(node, "data-volume-window-duration");
  const windowStart = num(windowStartRaw), windowDuration = num(windowDurationRaw);
  if ((windowStartRaw !== undefined || windowDurationRaw !== undefined) &&
      (windowStart === undefined || windowStart < 0 || windowDuration === undefined || windowDuration <= 0)) {
    diagnostics.push(diag(CODES.NUMBER_INVALID, "error", `janela de volume inválida em "${id}"`, { clipId: id, hint: "declare início finito >= 0 e duração finita > 0" }));
  } else if (windowStart !== undefined && windowDuration !== undefined) {
    clip.volumeWindowStart = windowStart;
    clip.volumeWindowDuration = windowDuration;
  }

  const rawExtension = attr(node, "data-volume-extension-keyframes");
  if (rawExtension !== undefined) {
    let points: Array<{ time: number; volume: number }> | undefined;
    try {
      const value: unknown = JSON.parse(rawExtension);
      if (Array.isArray(value) && value.length <= 32 && value.every((item: unknown) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
        const p = item as Record<string, unknown>;
        return Object.keys(p).length === 2 && typeof p.time === "number" && Number.isFinite(p.time) && p.time >= 0 &&
          typeof p.volume === "number" && Number.isFinite(p.volume) && p.volume >= 0;
      })) points = value;
    } catch { /* ignora-erro: JSON inválido é diagnosticado logo abaixo */ }
    if (points === undefined || windowStart === undefined || windowDuration === undefined || windowStart < 0 || windowDuration <= 0 ||
        keyframes === undefined || new Set(points.map(p => p.time)).size !== points.length ||
        points.some(p => (p.time >= windowStart && p.time <= windowStart + windowDuration) || keyframes.some(original => original.time === p.time))) {
      diagnostics.push(diag(CODES.KEYFRAME_INVALID, "error", `data-volume-extension-keyframes inválido ou conflitante em "${id}"`, { clipId: id, hint: "use até 32 pontos numéricos únicos fora da janela" }));
    } else clip.volumeExtensionKeyframes = points;
  }

  const transitionDurationRaw = attr(node, "data-transition-duration");
  const transitionElapsedRaw = attr(node, "data-transition-elapsed");
  if (transitionDurationRaw !== undefined || transitionElapsedRaw !== undefined) {
    const transitionDuration = num(transitionDurationRaw);
    const transitionElapsed = num(transitionElapsedRaw);
    if (attr(node, "data-transition") === undefined || transitionDuration === undefined || transitionDuration <= 0 ||
        transitionElapsed === undefined || transitionElapsed < 0 || transitionElapsed >= transitionDuration) {
      diagnostics.push(diag(CODES.ANIMATION_ANCHOR_INVALID, "error", `janela original de transição inválida em "${id}"`, {
        clipId: id, hint: "use data-transition com duração original positiva e tempo decorrido não negativo menor que ela",
      }));
    } else {
      clip.transitionDuration = transitionDuration;
      clip.transitionElapsed = transitionElapsed;
    }
  }
  const partnerTrimRaw = attr(node, "data-transition-partner-trim-offset");
  if (partnerTrimRaw !== undefined) {
    const partnerTrimOffset = num(partnerTrimRaw);
    if (clip.transitionDuration === undefined || partnerTrimOffset === undefined || partnerTrimOffset < 0) {
      diagnostics.push(diag(CODES.ANIMATION_ANCHOR_INVALID, "error", `âncora de aparo da transição inválida em "${id}"`, {
        clipId: id, hint: "declare a janela original e uma distância de aparo não negativa",
      }));
    } else clip.transitionPartnerTrimOffset = partnerTrimOffset;
  }
  if (volume !== undefined) clip.volume = volume;
  if (keyframes !== undefined) clip.keyframes = keyframes;
  if (role === "voice" || role === "music" || role === "sfx") clip.audioRole = role;
  if (fadeIn !== undefined && fadeIn > 0) clip.fadeIn = fadeIn;
  if (fadeOut !== undefined && fadeOut > 0) clip.fadeOut = fadeOut;
  if (fadeDuration !== undefined) { clip.fadeElapsed = fadeElapsed; clip.fadeDuration = fadeDuration; }
  if (fadePadding === "true" && fadeDuration !== undefined) clip.fadeSourcePadding = true;
  const src = attr(node, ATTRS.src);
  if (src) clip.src = src;
  const mediaSrc = attr(node, "src");
  if (mediaSrc) clip.mediaSrc = mediaSrc;
  const ownStyle = attr(node, "style");
  if (ownStyle !== undefined && !motionElements(node).includes(node)) {
    // Sem motion próprio, mas pode virar parceiro A de uma transição (§7b.10): o `style` serve à checagem de posse.
    counter.motion.push({ clipId: id, ordinal: 0, tag, own: true, attrs: {}, style: ownStyle });
  }
  for (const [position, element] of motionElements(node).entries()) {
    const own = element === node;
    const rawElementKeyframes = own ? undefined : attr(element, "data-keyframes");
    const parsedKeyframes = own
      ? ownKeyframes
      : rawElementKeyframes !== undefined && rawElementKeyframes.trim() !== ""
        ? parseKeyframes(rawElementKeyframes, { clipId: id, own: false, tag: element.nodeName, diagnostics })
        : undefined;
    const attrs = motionAttrsOf(element);
    const visual = parsedKeyframes?.visual ?? [];
    // `data-split` (§7b.8): validado aqui, onde há DOM para contar as unidades.
    const rawSplit = attr(element, "data-split");
    let split: MotionSplit | undefined;
    if (rawSplit !== undefined) {
      const built = buildSplit(element, rawSplit, `"${id}" (${element.nodeName}${own ? "" : ", descendente"})`);
      if (!built.ok) {
        for (const problem of built.problems) {
          diagnostics.push(diag(problem.code, "error", problem.message, { clipId: id, hint: problem.hint }));
        }
        continue;
      }
      split = built.split;
    }
    // Elemento só com volume (ou com keyframes inválidos) não é alvo de motion; o ordinal já foi contado.
    if (Object.keys(attrs).length === 0 && visual.length === 0) continue;
    const source: MotionSource = { clipId: id, ordinal: position, tag: element.nodeName, own, attrs };
    const style = attr(element, "style");
    if (style !== undefined) source.style = style;
    if (visual.length > 0) source.keyframes = visual;
    if (split !== undefined) source.split = split;
    counter.motion.push(source);
  }
  for (const orphan of orphanUnits(node, isSubComposition)) {
    diagnostics.push(
      diag(CODES.MOTION_TARGET, "error", `data-unit em <${orphan.nodeName}> fora de data-split em "${id}"`, {
        clipId: id,
        hint: 'data-unit só vale dentro de um elemento com data-split (por exemplo data-split="word")',
      }),
    );
  }
  if (MEDIA[tag] === true) clip.hasAudio = tag === "audio" || (tag === "video" && attr(node, "data-has-audio") !== "false");
  const freeze = attr(node, "data-freeze-frame");
  if (freeze !== undefined) {
    if (freeze !== "true" || tag !== "video" || clip.authoredDuration === undefined || clip.frameInterpolation !== undefined) {
      diagnostics.push(diag(CODES.VIDEO_FREEZE_INVALID, "error", `data-freeze-frame inválido em "${id}"`, {
        clipId: id, hint: 'use "true" em um vídeo com duração explícita e interpolação desligada',
      }));
    } else {
      clip.freezeFrame = true;
      clip.hasAudio = false;
    }
  }
  const preservePitch = attr(node, "data-preserve-pitch");
  const reverse = attr(node, "data-playback-reverse");
  if (reverse !== undefined) {
    if (reverse !== "true" || (tag !== "audio" && tag !== "video") || clip.freezeFrame || clip.authoredDuration === undefined) {
      diagnostics.push(diag(CODES.MEDIA_REVERSE_INVALID, "error", `data-playback-reverse inválido em "${id}"`, {
        clipId: id, hint: 'use "true" em um áudio ou vídeo com duração explícita e sem quadro congelado',
      }));
    } else {
      clip.reversePlayback = true;
    }
  }
  const videoPhaseElapsed = attr(node, "data-video-phase-elapsed"), videoPhaseDuration = attr(node, "data-video-phase-duration");
  if (videoPhaseElapsed !== undefined || videoPhaseDuration !== undefined) {
    const elapsed = num(videoPhaseElapsed), duration = num(videoPhaseDuration);
    if (tag !== "video" || clip.freezeFrame || clip.speedCurve || clip.frameInterpolation || clip.authoredDuration === undefined ||
        elapsed === undefined || (elapsed < 0 && clip.reversePlayback) || duration === undefined || duration <= 0 || elapsed + clip.authoredDuration > duration + 1e-9) {
      diagnostics.push(diag(CODES.NUMBER_INVALID, "error", `fase visual inválida em "${id}"`, { clipId: id, hint: "use uma janela visual válida em vídeo sem congelamento, curva ou interpolação" }));
    } else clip.videoPhase = { elapsed, duration };
  }
  if (preservePitch !== undefined) {
    if ((tag !== "audio" && tag !== "video") || (preservePitch !== "true" && preservePitch !== "false")) {
      diagnostics.push(diag(CODES.AUDIO_PITCH_INVALID, "error", `data-preserve-pitch inválido em "${id}"`, {
        clipId: id, hint: 'use "true" ou "false" em um clip de áudio ou vídeo',
      }));
    } else {
      clip.preservePitch = preservePitch === "true";
    }
  }
  return clip;
}

/** Uma linha de timeline por clip; hosts e clips temporizados não são atravessados. */
export function collectClips(
  parent: P5Node,
  root: P5Node,
  depth: number,
  diagnostics: Diagnostic[],
  counter: ParseState = { next: 0, motion: [] },
): RawClip[] {
  const clips: RawClip[] = [];

  const visit = (node: P5Node): void => {
    if (depth > MAX_DEPTH) {
      diagnostics.push(
        diag(CODES.REF_CYCLE, "error", `aninhamento acima de ${MAX_DEPTH} níveis`, {
          hint: "una sub-composições por arquivo em vez de aninhar em profundidade",
        }),
      );
      return;
    }
    const transparent = counter.trustedCompiled && attr(node, "data-ff-template-root") === "true";
    const timed = !transparent && isTimed(node);
    const host = !transparent && node !== root && (isHost(node) || (counter.trustedCompiled === true && attr(node, "data-ff-subcomposition") === "true"));
    if (!timed && node !== root && !host) {
      for (const child of node.childNodes ?? []) visit(child);
      return;
    }
    if (node === root) {
      for (const child of node.childNodes ?? []) visit(child);
      return;
    }
    const clip = buildClip(node, depth, counter.next++, diagnostics, counter);
    if (clip) clips.push(clip);
  };

  for (const child of parent.childNodes ?? []) visit(child);
  return clips;
}

/**
 * Motion na raiz ou fora de qualquer clip não tem a quem se ligar (§7b.2). Não desce
 * em clips nem hosts: o que há dentro deles pertence ao clip dono.
 */
function checkMotionOutsideClips(root: P5Node, diagnostics: Diagnostic[]): void {
  const visit = (node: P5Node, isRoot: boolean): void => {
    if (node.nodeName === "#text" || node.nodeName === "#comment") return;
    if (!isRoot && (isTimed(node) || isHost(node))) return;
    if (hasMotion(node) || hasSplit(node)) {
      const names = [...Object.keys(motionAttrsOf(node)).map((kind) => `data-${kind}`), ...(hasSplit(node) ? ["data-split"] : [])].join(", ");
      diagnostics.push(
        diag(CODES.MOTION_TARGET, "error", `${names} em <${node.nodeName}> fora de qualquer clip${isRoot ? " (é a raiz)" : ""}`, {
          hint: "coloque o atributo num elemento temporizado (data-start) ou dentro dele",
        }),
      );
    }
    for (const child of node.childNodes ?? []) visit(child, false);
  };
  visit(root, true);
}

export function parseComposition(html: string, options: { trustedCompiled?: boolean } = {}): RawComposition {
  const doc = parse(html) as unknown as P5Node;
  const diagnostics: Diagnostic[] = [];
  const root = findRoot(doc);
  if (!root) {
    diagnostics.push(
      diag(CODES.NO_ROOT, "error", "nenhum elemento com data-composition-id", {
        hint: "envolva a composição em um elemento com data-composition-id",
      }),
    );
    return { id: "", fps: { num: 30, den: 1 }, clips: [], motion: [], diagnostics };
  }

  const id = (attr(root, ATTRS.id) ?? "").trim();
  if (id === "") diagnostics.push(diag(CODES.NO_ROOT, "error", "data-composition-id vazio", { hint: "use um identificador estável" }));

  let fps = parseFps(attr(root, ATTRS.fps), { num: 30, den: 1 });
  if (!fps) {
    diagnostics.push(
      diag(CODES.FPS_INVALID, "error", `data-fps inválido: ${JSON.stringify(attr(root, ATTRS.fps))}`, {
        hint: 'use inteiro ("30") ou racional exato ("30000/1001")',
      }),
    );
    fps = { num: 30, den: 1 };
  }

  let width = num(attr(root, ATTRS.width));
  let height = num(attr(root, ATTRS.height));
  for (const [name, value] of [["width", width], ["height", height]] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      diagnostics.push(diag(CODES.SIZE_INVALID, "error", `data-${name} inválido`, { hint: "pixels inteiros > 0" }));
      if (name === "width") width = undefined;
      else height = undefined;
    }
  }

  const authoredDuration = num(attr(root, ATTRS.duration));
  if (authoredDuration !== undefined && authoredDuration <= 0) {
    diagnostics.push(
      diag(CODES.DURATION_INVALID, "error", "data-duration da raiz deve ser > 0", { hint: "remova para derivar dos clips" }),
    );
  }

  if (has(root, ATTRS.start) && (parseTimeExpr(attr(root, ATTRS.start), 0)?.kind !== "absolute" || num(attr(root, ATTRS.start)) !== 0)) {
    diagnostics.push(
      diag(CODES.ROOT_START_IGNORED, "warning", "data-start na raiz é ignorado; a raiz sempre começa em 0", { hint: "remova o atributo da raiz" }),
    );
  }

  const state: ParseState = { next: 0, motion: [], trustedCompiled: options.trustedCompiled };
  const clips = collectClips(root, root, 1, diagnostics, state);
  checkMotionOutsideClips(root, diagnostics);

  const seen = new Set<string>();
  const checkDuplicates = (list: RawClip[]): void => {
    for (const clip of list) {
      if (seen.has(clip.id)) {
        diagnostics.push(
          diag(CODES.DUPLICATE_ID, "error", `id de clip duplicado: "${clip.id}"`, {
            clipId: clip.id,
            hint: "ids são o alvo de data-start; precisam ser únicos",
          }),
        );
      }
      seen.add(clip.id);
      checkDuplicates(clip.children);
    }
  };
  checkDuplicates(clips);

  const composition: RawComposition = { id, fps, clips, motion: state.motion, diagnostics };
  const normalization = attr(root, "data-audio-normalization");
  if (normalization !== undefined) {
    if (normalization === "true" || normalization === "false") composition.audioNormalization = normalization === "true";
    else diagnostics.push(diag(CODES.AUDIO_MIXER_INVALID, "error", "data-audio-normalization deve ser true ou false", { hint: "use true ou false na raiz" }));
  }
  const mixer = attr(root, "data-audio-mixer");
  const descendants = [...includingTemplates(root.childNodes)];
  if (descendants.some((node) => has(node, "data-audio-mixer")) ||
      (mixer !== undefined && hasNestedAudio(root.childNodes))) {
    diagnostics.push(diag(CODES.AUDIO_MIXER_INVALID, "error", "mixer só aceita áudio nas faixas da composição principal", {
      hint: "mova o áudio para a composição principal e retire o mixer dos arquivos internos",
    }));
  }
  if (mixer !== undefined) {
    try {
      const value: unknown = JSON.parse(mixer);
      if (!Array.isArray(value)) throw new Error("esperado array");
      const seenTracks = new Set<string>();
      for (const item of value) {
        if (item === null || typeof item !== "object" || Array.isArray(item) ||
            Object.keys(item).some((key) => !["group", "track", "gain", "mute", "solo"].includes(key)) ||
            (item.group !== "audio" && item.group !== "visual") || !Number.isSafeInteger(item.track) || typeof item.gain !== "number" ||
            !Number.isFinite(item.gain) || item.gain < 0 || typeof item.mute !== "boolean" || (item.solo !== undefined && typeof item.solo !== "boolean") || seenTracks.has(`${item.group}:${item.track}`)) {
          throw new Error("faixa inválida ou duplicada");
        }
        seenTracks.add(`${item.group}:${item.track}`);
      }
      composition.audioMixer = value;
    } catch (error) {
      diagnostics.push(diag(CODES.AUDIO_MIXER_INVALID, "error", `data-audio-mixer inválido: ${(error as Error).message}`, {
        hint: 'use JSON como [{"group":"audio","track":0,"gain":1,"mute":false}], com faixas inteiras únicas e ganho finito >= 0',
      }));
    }
  }
  if (width !== undefined) composition.width = width;
  if (height !== undefined) composition.height = height;
  if (authoredDuration !== undefined && authoredDuration > 0) composition.authoredDuration = authoredDuration;
  if (attr(root, "data-ff-empty-preview") === "true") composition.emptyPreview = true;
  return composition;
}
