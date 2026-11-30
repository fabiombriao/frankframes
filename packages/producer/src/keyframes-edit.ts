// FrankFrames — proprietário. Ver LICENSE na raiz.
// Edição de `data-keyframes` do próprio clip (docs/contract.md §9d, "Keyframes"). Puro: texto entra, texto sai.
import { CSS_PROP_OF, loadComposition, sampleTracks } from "@frankframes/contract";
import type { MotionProp, MotionValue, VisualKeyframe } from "@frankframes/contract";
import { applyPatches, EditError, locateClip, topLevelClip } from "./edit.ts";

/** Propriedade editável: as visuais do contrato, `scale` (uniforme) e o volume do áudio. */
export type KeyframeProp = MotionProp | "scale" | "volume";

export type KeyframeRequest =
  | { clipId: string; op: "add"; time: number; prop: KeyframeProp; value?: MotionValue; curve?: string }
  | { clipId: string; op: "move"; time: number; to: number; track?: "visual" | "volume" }
  | { clipId: string; op: "remove"; time: number; prop?: KeyframeProp; track?: "visual" | "volume" }
  | { clipId: string; op: "edit"; time: number; prop?: KeyframeProp; value?: MotionValue; curve?: string | null };

/** Ponto como o Studio o mostra: `time` local ao clip (segundos), as propriedades e a curva dos trechos que partem dele. */
export interface KeyframePoint {
  time: number;
  curve?: string;
  [prop: string]: MotionValue | undefined;
}

/** Dois tempos a menos disto (segundos) são o mesmo ponto. */
const SAME_TIME = 0.0005;

/** Ordem canônica das chaves do ponto no JSON; as desconhecidas vêm depois, na ordem em que estavam. */
const KEY_ORDER = ["time", "volume", "opacity", "x", "y", "scale", "scaleX", "scaleY", "rotate", "blur", "clip", "zoom", "focusX", "focusY", "curve"];
const VISUAL_KEYS = KEY_ORDER.filter((key) => key !== "time" && key !== "volume" && key !== "curve");
const CAMERA_KEYS = ["zoom", "focusX", "focusY"];
const SCALE_KEYS = ["scale", "scaleX", "scaleY"];

/** Valor neutro de cada propriedade, para o primeiro ponto onde nada anima a propriedade. */
const NEUTRAL: Record<string, MotionValue> = {
  opacity: 1,
  x: 0,
  y: 0,
  scale: 1,
  scaleX: 1,
  scaleY: 1,
  rotate: 0,
  blur: 0,
  clip: "inset(0% 0% 0% 0%)",
  zoom: 1,
  focusX: 0.5,
  focusY: 0.5,
};

type RawPoint = Record<string, unknown>;

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

function roundTime(value: number, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new EditError("E_KEYFRAME_OUT_OF_RANGE", `${what} precisa ser um número em segundos`);
  }
  return round3(value);
}

function attributeOf(node: { attrs?: Array<{ name: string; value: string }> }, name: string): string | undefined {
  for (const item of node.attrs ?? []) if (item.name === name) return item.value;
  return undefined;
}

/** Lê o JSON cru em pontos, juntando os que caem no mesmo tempo (o Studio trabalha com um ponto por tempo). */
function readRaw(raw: string | undefined, clipId: string): RawPoint[] {
  if (raw === undefined || raw.trim() === "") return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    list = undefined;
  }
  if (!Array.isArray(list) || list.some((item) => typeof item !== "object" || item === null || Array.isArray(item))) {
    throw new EditError("E_ATTRIBUTE_INVALID", `data-keyframes de "${clipId}" não é um array de pontos JSON; corrija no arquivo antes de editar`);
  }
  const points: RawPoint[] = [];
  for (const item of list as RawPoint[]) {
    const time = Number(item["time"]);
    if (!Number.isFinite(time)) {
      throw new EditError("E_ATTRIBUTE_INVALID", `data-keyframes de "${clipId}" tem ponto sem time numérico; corrija no arquivo antes de editar`);
    }
    const same = points.find((point) => Math.abs((point["time"] as number) - time) <= SAME_TIME);
    if (same === undefined) {
      points.push({ ...item, time });
      continue;
    }
    for (const [key, value] of Object.entries(item)) if (key !== "time" && same[key] === undefined) same[key] = value;
  }
  return points;
}

/** JSON canônico: pontos por `time`, chaves em ordem fixa, sem espaços. `null` quando não sobra ponto. */
function write(points: RawPoint[]): string | null {
  if (points.length === 0) return null;
  const sorted = [...points].sort((a, b) => (a["time"] as number) - (b["time"] as number));
  const ordered = sorted.map((point) => {
    const out: RawPoint = {};
    for (const key of KEY_ORDER) if (point[key] !== undefined) out[key] = point[key];
    for (const key of Object.keys(point)) if (!KEY_ORDER.includes(key) && point[key] !== undefined) out[key] = point[key];
    return out;
  });
  return JSON.stringify(ordered);
}

function findAt(points: RawPoint[], time: number): RawPoint | undefined {
  return points.find((point) => Math.abs((point["time"] as number) - time) <= SAME_TIME);
}

function hasVisual(point: RawPoint): boolean {
  return VISUAL_KEYS.some((key) => point[key] !== undefined);
}

function checkProp(prop: unknown): KeyframeProp {
  if (prop === "volume" || (typeof prop === "string" && VISUAL_KEYS.includes(prop))) return prop as KeyframeProp;
  throw new EditError("E_KEYFRAME_PROP", `propriedade de keyframe desconhecida: ${JSON.stringify(prop)}`);
}

function checkValue(value: unknown): MotionValue {
  if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "string") return value;
  throw new EditError("E_ATTRIBUTE_INVALID", '"value" do keyframe precisa ser número ou texto');
}

function checkCurve(curve: unknown): string {
  if (typeof curve === "string") return curve;
  throw new EditError("E_ATTRIBUTE_INVALID", '"curve" do keyframe precisa ser texto (ou null para remover)');
}

/** Valor do volume em `time`: os pontos de volume interpolados linearmente, parados nas pontas; sem pontos, `data-volume`. */
function volumeAt(points: RawPoint[], fallback: number, time: number): number {
  const volumes = points
    .filter((point) => typeof point["volume"] === "number")
    .map((point) => ({ time: point["time"] as number, volume: point["volume"] as number }));
  if (volumes.length === 0) return fallback;
  if (time <= volumes[0]!.time) return volumes[0]!.volume;
  const last = volumes.at(-1)!;
  if (time >= last.time) return last.volume;
  const after = volumes.findIndex((item) => item.time > time);
  const a = volumes[after - 1]!;
  const b = volumes[after]!;
  return a.volume + ((b.volume - a.volume) * (time - a.time)) / (b.time - a.time);
}

/** Separa ou reúne as trilhas sem ordenar nem juntar pontos de volume. */
export function migrateVolumeKeyframes(source: string, clipId: string, direction: "separate" | "merge"): string {
  const node = locateClip(source, clipId).node;
  const legacy = attributeOf(node, "data-keyframes");
  const separate = attributeOf(node, "data-volume-keyframes");
  const parse = (raw: string | undefined): RawPoint[] => {
    if (raw === undefined) return [];
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new EditError("E_ATTRIBUTE_INVALID", "keyframes inválidos"); }
    if (!Array.isArray(value) || value.some(p => !p || typeof p !== "object" || Array.isArray(p))) throw new EditError("E_ATTRIBUTE_INVALID", "keyframes inválidos");
    return value as RawPoint[];
  };
  const points = parse(legacy);
  const volumes = parse(separate);
  if (volumes.some(p => !("volume" in p) || Object.keys(p).some(k => k !== "time" && k !== "volume")) || (separate !== undefined && points.some(p => "volume" in p))) throw new EditError("E_ATTRIBUTE_INVALID", "trilhas de volume conflitantes ou inválidas");
  if (direction === "separate") {
    if (separate !== undefined) return source;
    if (points.some(p => "volume" in p && "curve" in p && !hasVisual(p)))
      throw new EditError("E_ATTRIBUTE_INVALID", "migração perderia curve de ponto legado; ajuste o ponto antes de editar");
    const visual: RawPoint[] = [];
    const audio: RawPoint[] = [];
    for (const point of points) {
      if ("volume" in point) audio.push({ time: point.time, volume: point.volume });
      const rest = { ...point }; delete rest.volume;
      if (Object.keys(rest).some(k => k !== "time" && k !== "curve")) visual.push(rest);
      else if (!("volume" in point)) visual.push(rest);
    }
    if (audio.length === 0) return source;
    return applyPatches(source, [{ clipId, attributes: { "data-keyframes": visual.length ? JSON.stringify(visual) : null, "data-volume-keyframes": JSON.stringify(audio) }, singleQuoted: ["data-keyframes", "data-volume-keyframes"] }]);
  }
  if (separate === undefined) return source;
  return applyPatches(source, [{ clipId, attributes: { "data-keyframes": JSON.stringify([...points, ...volumes]), "data-volume-keyframes": null }, singleQuoted: ["data-keyframes"] }]);
}

/** Copia apenas as declarações visuais do clip, mantendo a automação de volume no destino. */
export function copyClipMotion(source: string, fromId: string, toId: string): string {
  const composition = loadComposition(source);
  const from = topLevelClip(composition, fromId, "E_KEYFRAME_PROP");
  const to = topLevelClip(composition, toId, "E_KEYFRAME_PROP");
  if (fromId === toId || from.tag === "audio" || to.tag === "audio")
    throw new EditError("E_KEYFRAME_PROP", "escolha dois clips visuais diferentes");
  const node = locateClip(migrateVolumeKeyframes(source, from.id, "separate"), from.id).node;
  const attributes = Object.fromEntries([
    "data-enter", "data-exit", "data-emphasis", "data-camera", "data-split", "data-keyframes",
    "data-animation-elapsed", "data-animation-duration",
  ].map(name => [name, attributeOf(node, name) ?? null]));
  if (!Object.values(attributes).some(value => value !== null)) {
    throw new EditError("E_KEYFRAME_PROP", `"${fromId}" não tem movimento visual próprio para copiar`);
  }
  if (from.start === undefined || from.end === undefined || to.start === undefined || to.end === undefined) {
    throw new EditError("E_KEYFRAME_OUT_OF_RANGE", "resolva os tempos dos dois clips antes de copiar o movimento");
  }
  const fromLength = from.end - from.start;
  const toLength = to.end - to.start;
  const visibleEnd = from.animationElapsed + toLength;
  const points = readRaw(attributes["data-keyframes"] ?? undefined, fromId);
  if (toLength < fromLength - SAME_TIME && points.some(point => (point.time as number) > visibleEnd + SAME_TIME)) {
    throw new EditError("E_KEYFRAME_OUT_OF_RANGE", "o destino é curto demais para preservar os pontos do movimento");
  }
  const separated = migrateVolumeKeyframes(source, to.id, "separate");
  return applyPatches(separated, [{ clipId: to.id, attributes, singleQuoted: ["data-keyframes"] }]);
}

/**
 * Edita `data-keyframes` do próprio clip (a escrita é canônica: pontos por tempo, chaves em ordem fixa, JSON sem
 * espaços entre aspas simples; sem pontos, o atributo some). `time` é local ao clip, em segundos, arredondado ao
 * milissegundo; pontos a menos de 0,5 ms valem o mesmo tempo.
 *
 * - `add`: acrescenta a propriedade no ponto daquele tempo (cria o ponto se não houver). Sem `value` usa o valor
 *   que a propriedade tem ali (`sampleTracks` sobre o motion resolvido; volume: a automação ou `data-volume`) ou
 *   o neutro. Propriedade já presente no ponto → `E_KEYFRAME_EXISTS`.
 * - `move`: leva o ponto inteiro para `to`. Tempo ocupado → `E_KEYFRAME_EXISTS`.
 * - `remove`: sem `prop` apaga o ponto; com `prop` apaga a propriedade (o ponto some quando fica vazio).
 * - `edit`: troca `value` (exige `prop`) e/ou `curve` (`null` remove) de um ponto existente.
 *
 * Função pura: o contrato do resultado (faixas dos valores, curva, mola curta, sobreposição com presets) é
 * validado por quem chama.
 */
export function editKeyframes(source: string, request: KeyframeRequest, volumeAnchor?: number): string {
  const { clipId } = request;
  const initialNode = locateClip(source, clipId).node;
  if (request.op === "add" && request.prop === "volume" && attributeOf(initialNode, "data-fade-duration") !== undefined &&
      ["data-volume-keyframes", "data-volume-window-start", "data-volume-window-duration", "data-volume-elapsed", "data-volume-extension-keyframes"].every(name => attributeOf(initialNode, name) === undefined)) {
    const clip = topLevelClip(loadComposition(source), clipId, "E_KEYFRAME_PROP", "edite os keyframes no arquivo dela");
    if ((clip.audioRole === "voice" || clip.audioRole === "music") && clip.fadeDuration !== undefined && clip.fadeElapsed !== undefined &&
        clip.start !== undefined && clip.end !== undefined && !(clip.keyframes?.length) && !(clip.volumeExtensionKeyframes?.length)) {
      const local = roundTime(request.time, "time");
      if (local < 0 || local > clip.end - clip.start + SAME_TIME) throw new EditError("E_KEYFRAME_OUT_OF_RANGE", "time fora do clip");
      const at = round3(local + clip.fadeElapsed);
      const neutral = [{ time: 0, volume: 1 }, { time: clip.fadeDuration, volume: 1 }].filter(point => Math.abs(point.time - at) > SAME_TIME);
      const prepared = applyPatches(source, [{ clipId, attributes: { "data-volume-keyframes": JSON.stringify(neutral), "data-volume-elapsed": String(clip.fadeElapsed), "data-volume-window-start": "0", "data-volume-window-duration": String(clip.fadeDuration) }, singleQuoted: ["data-volume-keyframes"] }]);
      return editKeyframes(prepared, request, volumeAnchor);
    }
  }
  const unsupportedAnchoredVolume = attributeOf(initialNode, "data-fade-duration") !== undefined &&
    ["data-volume-keyframes", "data-volume-window-start", "data-volume-window-duration"].some(name => attributeOf(initialNode, name) === undefined);
  if (unsupportedAnchoredVolume && request.op === "add" && request.prop === "volume")
    throw new EditError("E_KEYFRAME_PROP", "automação de volume em janela de fade dividida ainda não é suportada");
  const inferLegacy = attributeOf(initialNode, "data-volume-keyframes") === undefined && attributeOf(initialNode, "data-volume-window-start") !== undefined && request.op === "move" && request.track === undefined;
  const legacyClip = inferLegacy ? loadComposition(source).clips.find(clip => clip.id === clipId) : undefined;
  const legacyPoint = inferLegacy ? findAt(readRaw(attributeOf(initialNode, "data-keyframes"), clipId), request.time + (legacyClip?.volumeElapsed ?? 0)) : undefined;
  const implicitVolumeMove = request.op === "move" && request.track === undefined && legacyPoint !== undefined &&
    legacyPoint.volume !== undefined && !hasVisual(legacyPoint) && legacyPoint.curve === undefined;
  if (attributeOf(initialNode, "data-volume-keyframes") === undefined &&
      attributeOf(initialNode, "data-volume-window-start") !== undefined &&
      (("prop" in request && request.prop === "volume") || ("track" in request && request.track === "volume") || implicitVolumeMove)) {
    const migrated = migrateVolumeKeyframes(source, clipId, "separate");
    if (migrated !== source) return editKeyframes(migrated, request, volumeAnchor);
  }
  const separated = attributeOf(locateClip(source, clipId).node, "data-volume-keyframes") !== undefined;
  if (separated) {
    const node = locateClip(source, clipId).node;
    const visualRaw = attributeOf(node, "data-keyframes");
    const audioRaw = attributeOf(node, "data-volume-keyframes")!;
    const clip = topLevelClip(loadComposition(source), clipId, "E_KEYFRAME_PROP", "edite os keyframes no arquivo dela");
    const visual = readRaw(visualRaw, clipId);
    const audio = readRaw(audioRaw, clipId);
    const prop = "prop" in request ? request.prop : undefined;
    let track = prop === undefined ? ("track" in request ? request.track : undefined) : prop === "volume" ? "volume" : "visual";
    if (track === undefined && request.op === "edit" && request.curve !== undefined) track = "visual";
    if (track === undefined) {
      const hasAudio = findAt([...audio, ...readRaw(attributeOf(node, "data-volume-extension-keyframes"), clipId)], request.time + (clip.volumeElapsed ?? 0)) !== undefined;
      const hasVisualPoint = findAt(visual, request.time + (clip.animationElapsed ?? 0)) !== undefined;
      if (hasAudio && hasVisualPoint) throw new EditError("E_KEYFRAME_PROP", "ponto em ambas as trilhas; informe track visual ou volume");
      track = hasAudio ? "volume" : "visual";
    }
    if (track === "volume") {
      if (unsupportedAnchoredVolume)
        throw new EditError("E_KEYFRAME_PROP", "automação de volume em janela de fade dividida ainda não é suportada");
      const parsed = JSON.parse(audioRaw) as RawPoint[];
      if (parsed.length !== audio.length || parsed.some((p, i) => i > 0 && Number(p.time) <= Number(parsed[i - 1]!.time) + SAME_TIME)) throw new EditError("E_ATTRIBUTE_INVALID", "edição de volumes fora de ordem ou com tempos duplicados não é suportada");
      if (request.op === "edit" && request.curve !== undefined || request.op === "add" && request.curve !== undefined) throw new EditError("E_KEYFRAME_PROP", "volume não aceita curva");
      if (clip.volumeWindowStart !== undefined && clip.volumeWindowDuration !== undefined) {
        const extensionRaw = attributeOf(node, "data-volume-extension-keyframes");
        const extension = readRaw(extensionRaw, clipId);
        if (extensionRaw !== undefined && (JSON.parse(extensionRaw) as unknown[]).length !== extension.length)
          throw new EditError("E_ATTRIBUTE_INVALID", "pontos de extensão próximos demais para edição; corrija o arquivo antes de editar");
        const original = audio.map(point => ({ ...point }));
        const extra = extension.map(point => ({ ...point }));
        if (extra.some(point => original.some(item => Math.abs(Number(item.time) - Number(point.time)) <= SAME_TIME)))
          throw new EditError("E_ATTRIBUTE_INVALID", "extensão e volume original têm tempos conflitantes; corrija o arquivo antes de editar");
        const all = () => [...original, ...extra];
        const absolute = (value: number, name: string) => {
          const local = roundTime(value, name);
          if (clip.start === undefined || clip.end === undefined || local < 0 || local > clip.end - clip.start + SAME_TIME)
            throw new EditError("E_KEYFRAME_OUT_OF_RANGE", `${name} fora do clip`);
          return round3(local + (clip.volumeElapsed ?? 0));
        };
        const outside = (time: number) => time < clip.volumeWindowStart! || time > clip.volumeWindowStart! + clip.volumeWindowDuration!;
        const time = absolute(request.time, "time");
        const point = findAt(all(), time);
        if (request.op === "add") {
          if (point) throw new EditError("E_KEYFRAME_EXISTS", "já existe keyframe neste tempo");
          const orderedOriginal = [...original].sort((a, b) => Number(a.time) - Number(b.time));
          const start = clip.volumeWindowStart, end = start + clip.volumeWindowDuration;
          const curve = [{time: start, volume: volumeAt(orderedOriginal, clip.volume ?? 1, start)}, ...orderedOriginal.filter(p => Number(p.time) > start && Number(p.time) < end), {time: end, volume: volumeAt(orderedOriginal, clip.volume ?? 1, end)}];
          const sampled = curve.length <= 32 ? curve : Array.from({length: 32}, (_, i) => curve[Math.round(i * (curve.length - 1) / 31)]!);
          const effective = [...extra, ...sampled].sort((a, b) => Number(a.time) - Number(b.time));
          const value = request.value === undefined ? round3(volumeAt(effective, clip.volume ?? 1, time)) : checkValue(request.value);
          (outside(time) ? extra : original).push({ time, volume: value });
        } else {
          if (!point) throw new EditError("E_KEYFRAME_NOT_FOUND", "keyframe não encontrado");
          const owner = original.includes(point) ? original : extra;
          if (request.op === "remove") owner.splice(owner.indexOf(point), 1);
          else if (request.op === "edit") {
            if (request.value === undefined || request.prop !== "volume") throw new EditError("E_ATTRIBUTE_INVALID", "edição de volume exige valor e propriedade");
            point.volume = checkValue(request.value);
          } else {
            const to = absolute(request.to, "to");
            const occupied = findAt(all(), to);
            if (occupied && occupied !== point) throw new EditError("E_KEYFRAME_EXISTS", "já existe keyframe no destino");
            const target = outside(to) ? extra : original;
            if (target !== owner) { owner.splice(owner.indexOf(point), 1); target.push(point); }
            point.time = to;
          }
        }
        if (extra.length > 32) throw new EditError("E_KEYFRAME_OUT_OF_RANGE", "limite de 32 pontos de extensão excedido");
        if (extra.length && !original.length) throw new EditError("E_ATTRIBUTE_INVALID", "extensão exige pontos originais de volume");
        const originalChanged = JSON.stringify(original) !== JSON.stringify(audio);
        return applyPatches(source, [{ clipId, attributes: {
          ...(originalChanged ? { "data-volume-keyframes": write(original) ?? "[]" } : {}),
          "data-volume-extension-keyframes": write(extra),
        }, singleQuoted: ["data-volume-keyframes", "data-volume-extension-keyframes"] }]);
      }
      const temporary = applyPatches(source, [{ clipId, attributes: { "data-keyframes": audioRaw, "data-volume-keyframes": null, "data-animation-elapsed": null, "data-animation-duration": null }, singleQuoted: ["data-keyframes"] }]);
      const edited = editKeyframes(temporary, request, clip.volumeElapsed ?? 0);
      const result = attributeOf(locateClip(edited, clipId).node, "data-keyframes");
      return applyPatches(source, [{ clipId, attributes: { "data-volume-keyframes": result ?? "[]" }, singleQuoted: ["data-volume-keyframes"] }]);
    }
    const temporary = applyPatches(source, [{ clipId, attributes: { "data-volume-keyframes": null } }]);
    const edited = editKeyframes(temporary, request);
    const result = attributeOf(locateClip(edited, clipId).node, "data-keyframes");
    return applyPatches(source, [{ clipId, attributes: { "data-keyframes": result ?? null }, singleQuoted: ["data-keyframes"] }]);
  }
  const composition = loadComposition(source);
  const clip = topLevelClip(composition, clipId, "E_KEYFRAME_PROP", "edite os keyframes no arquivo dela");
  const location = locateClip(source, clipId);
  if (clip.start === undefined || clip.end === undefined) {
    throw new EditError("E_KEYFRAME_OUT_OF_RANGE", `clip "${clipId}" não tem início e fim resolvidos; corrija o contrato antes`);
  }
  const duration = clip.end - clip.start;
  const inClip = (time: number, what: string): number => {
    const rounded = roundTime(time, what);
    if (rounded < 0 || rounded > duration + SAME_TIME) {
      throw new EditError(
        "E_KEYFRAME_OUT_OF_RANGE",
        `${what} ${rounded}s fora do clip "${clipId}" (0s a ${round3(duration)}s)`,
      );
    }
    return round3(rounded + (volumeAnchor ?? clip.animationElapsed ?? 0));
  };

  const raw = attributeOf(location.node, "data-keyframes");
  const points = readRaw(raw, clipId);
  const time = inClip(request.time, "time");

  if (unsupportedAnchoredVolume) {
    const point = findAt(points, time);
    const affectsVolume = ("prop" in request && request.prop === "volume") ||
      ("track" in request && request.track === "volume") ||
      ((request.op === "move" || (request.op === "remove" && request.prop === undefined)) && point?.volume !== undefined);
    if (affectsVolume) throw new EditError("E_KEYFRAME_PROP", "automação de volume em janela de fade dividida ainda não é suportada");
  }

  const checkVolumeWindow = (destination: number): void => {
    if (clip.volumeWindowStart !== undefined && clip.volumeWindowDuration !== undefined &&
        (destination < clip.volumeWindowStart || destination > clip.volumeWindowStart + clip.volumeWindowDuration)) {
      throw new EditError("E_KEYFRAME_OUT_OF_RANGE", `clip "${clipId}": keyframe de volume fora da janela original persistida (${clip.volumeWindowStart}s a ${clip.volumeWindowStart + clip.volumeWindowDuration}s)`);
    }
  };
  if (request.op === "add" && request.prop === "volume") checkVolumeWindow(time);
  if (request.op === "move" && findAt(points, time)?.["volume"] !== undefined) checkVolumeWindow(inClip(request.to, "to"));

  if (volumeAnchor === undefined && (clip.animationElapsed ?? 0) > 0) {
    const point = findAt(points, time);
    const changesVolume = ("prop" in request && request.prop === "volume") ||
      ((request.op === "move" || (request.op === "remove" && request.prop === undefined)) && point?.["volume"] !== undefined);
    if (changesVolume) throw new EditError("E_KEYFRAME_PROP", `clip "${clipId}": edição de volume indisponível com âncora de animação deslocada`);
  }

  switch (request.op) {
    case "add": {
      const prop = checkProp(request.prop);
      if (prop === "volume" && clip.hasAudio !== true) {
        throw new EditError("E_KEYFRAME_PROP", `volume não vale em <${clip.tag}> "${clipId}": só em áudio ou vídeo com áudio`);
      }
      if (CAMERA_KEYS.includes(prop) && clip.tag !== "img" && clip.tag !== "video") {
        throw new EditError("E_KEYFRAME_PROP", `${prop} só vale em <img> e <video>, não em <${clip.tag}>`);
      }
      const point = findAt(points, time);
      const taken = point === undefined ? [] : (prop === "scale" ? SCALE_KEYS : prop === "scaleX" || prop === "scaleY" ? ["scale", prop] : [prop]).filter((key) => point[key] !== undefined);
      if (taken.length > 0) {
        throw new EditError("E_KEYFRAME_EXISTS", `já existe ${taken.join("/")} em ${time}s no clip "${clipId}"; edite o ponto em vez de adicionar`);
      }
      let value: MotionValue;
      if (request.value !== undefined) {
        value = checkValue(request.value);
      } else if (prop === "volume") {
        value = round3(volumeAt(points, clip.volume ?? 1, time));
      } else {
        const own = composition.motion[clipId]?.find((target) => target.ordinal === 0);
        const css = CSS_PROP_OF[(prop === "scale" ? "scaleX" : prop) as MotionProp];
        const samples = own === undefined ? undefined : sampleTracks(own, time);
        const sampled = samples?.[css];
        if (prop === "scale" && (sampled ?? 1) !== (samples?.[CSS_PROP_OF.scaleY] ?? 1)) {
          throw new EditError("E_KEYFRAME_PROP", "escala X e Y diferem neste instante; informe um valor uniforme ou adicione cada eixo separadamente");
        }
        value = sampled === undefined ? NEUTRAL[prop]! : typeof sampled === "number" ? round3(sampled) : sampled;
      }
      const target = point ?? { time };
      target[prop] = value;
      if (request.curve !== undefined) target["curve"] = checkCurve(request.curve);
      if (point === undefined) points.push(target);
      break;
    }
    case "move": {
      const point = findAt(points, time);
      if (point === undefined) throw new EditError("E_KEYFRAME_NOT_FOUND", `não há keyframe em ${time}s no clip "${clipId}"`);
      const to = inClip(request.to, "to");
      const other = findAt(points, to);
      if (other !== undefined && other !== point) {
        throw new EditError("E_KEYFRAME_EXISTS", `já existe keyframe em ${to}s no clip "${clipId}"`);
      }
      point["time"] = to;
      break;
    }
    case "remove": {
      const point = findAt(points, time);
      if (point === undefined) throw new EditError("E_KEYFRAME_NOT_FOUND", `não há keyframe em ${time}s no clip "${clipId}"`);
      if (request.prop === undefined) {
        points.splice(points.indexOf(point), 1);
        break;
      }
      const prop = checkProp(request.prop);
      if ((prop === "scaleX" || prop === "scaleY") && point["scale"] !== undefined) {
        point[prop === "scaleX" ? "scaleY" : "scaleX"] = point["scale"];
        delete point["scale"];
        break;
      }
      const gone = prop === "scale" ? SCALE_KEYS : [prop];
      if (!gone.some((key) => point[key] !== undefined)) {
        throw new EditError("E_KEYFRAME_NOT_FOUND", `o keyframe em ${time}s do clip "${clipId}" não tem ${prop}`);
      }
      for (const key of gone) delete point[key];
      // Sem propriedade visual a curva não serve a nada; sem nenhuma propriedade o ponto some.
      if (!hasVisual(point)) delete point["curve"];
      if (point["volume"] === undefined && !hasVisual(point)) points.splice(points.indexOf(point), 1);
      break;
    }
    case "edit": {
      const point = findAt(points, time);
      if (point === undefined) throw new EditError("E_KEYFRAME_NOT_FOUND", `não há keyframe em ${time}s no clip "${clipId}"`);
      if (request.value === undefined && request.curve === undefined) {
        throw new EditError("E_ATTRIBUTE_INVALID", 'edição de keyframe sem "value" nem "curve"');
      }
      if (request.value !== undefined) {
        if (request.prop === undefined) throw new EditError("E_KEYFRAME_PROP", '"value" exige a propriedade ("prop") do keyframe');
        const prop = checkProp(request.prop);
        const value = checkValue(request.value);
        if ((prop === "scaleX" || prop === "scaleY") && point["scale"] !== undefined) {
          point["scaleX"] = point["scale"];
          point["scaleY"] = point["scale"];
          delete point["scale"];
        }
        const present = (prop === "scale" ? SCALE_KEYS : [prop]).filter((key) => point[key] !== undefined);
        if (present.length === 0) {
          throw new EditError("E_KEYFRAME_NOT_FOUND", `o keyframe em ${time}s do clip "${clipId}" não tem ${prop}`);
        }
        if (prop === "scale") {
          delete point["scaleX"];
          delete point["scaleY"];
          point["scale"] = value;
        } else {
          point[prop] = value;
        }
      }
      if (request.curve !== undefined) {
        if (request.curve === null) delete point["curve"];
        else point["curve"] = checkCurve(request.curve);
      }
      break;
    }
  }

  const json = write(points);
  if (json === raw) return source;
  return applyPatches(source, [{ clipId, attributes: { "data-keyframes": json }, singleQuoted: ["data-keyframes"] }]);
}

/**
 * Junta os pontos de volume e os visuais (já validados pelo contrato) num ponto por tempo, no formato que o
 * Studio mostra. `scaleX` e `scaleY` iguais viram `scale`.
 */
export function mergeKeyframePoints(volume: Array<{ time: number; volume: number }>, visual: VisualKeyframe[]): KeyframePoint[] {
  const points: KeyframePoint[] = [];
  const at = (time: number): KeyframePoint => {
    const found = points.find((point) => Math.abs(point.time - time) <= SAME_TIME);
    if (found !== undefined) return found;
    const created: KeyframePoint = { time };
    points.push(created);
    return created;
  };
  for (const item of volume) at(item.time)["volume"] = item.volume;
  for (const item of visual) {
    const point = at(item.time);
    const values = { ...item.values };
    if (values.scaleX !== undefined && values.scaleX === values.scaleY) {
      point["scale"] = values.scaleX;
      delete values.scaleX;
      delete values.scaleY;
    }
    for (const [key, value] of Object.entries(values)) point[key] = value;
    if (item.curve !== "linear") point.curve = item.curve;
  }
  return points.sort((a, b) => a.time - b.time);
}
