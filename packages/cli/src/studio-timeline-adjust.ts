// FrankFrames — proprietário. Ver LICENSE na raiz.
import { clipSourceTimeAt, loadComposition, MIN_DURATION_SECONDS, speedAt } from "@frankframes/contract";
import type { ResolvedClip } from "@frankframes/contract";
import { applyPatches, applyStudioClipPatch, clipLinkGroups, EditError, explicitClipIds, locateClip, trimClipStart } from "@frankframes/producer";
import type { ClipPatch } from "@frankframes/producer";
import { clipTrackKey } from "./studio-track-locks.ts";

export type TimelineAdjustment = "roll" | "slip" | "slide";
type Window = { clip: ResolvedClip; start: number; end: number; edge: "start" | "end" | "move" | "source" };
const epsilon = 1e-9;
const decimal = (number: number) => number.toFixed(12).replace(/\.?0+$/, "");
const unsupported = (message: string): never => { throw new EditError("E_TRIM_UNSUPPORTED", message); };
const range = (clip: ResolvedClip) => {
  if (clip.start === undefined || clip.end === undefined) return unsupported(`Resolva o intervalo de "${clip.id}" antes de editar.`);
  return { start: clip.start, end: clip.end };
};
const readAttrs = (html: string, id: string) => new Map((locateClip(html, id).node.attrs ?? []).map(attr => [attr.name, attr.value]));
const lengthInSource = (clip: ResolvedClip) => clip.freezeFrame ? 0 : clipSourceTimeAt(range(clip).end - range(clip).start, clip.playbackRate, clip.speedCurve);
/** Janela física necessária para calcular o efeito antes de recortar a parte visível. */
const visualSourceWindow = (clip: ResolvedClip) => {
  if (clip.tag !== "video" || clip.fadeDuration === undefined ||
      !(clip.frameInterpolation || (clip.videoStabilize !== undefined && !clip.reversePlayback && !clip.speedCurve))) return undefined;
  const elapsed = clip.fadeElapsed ?? 0;
  const duration = range(clip).end - range(clip).start;
  const preceding = clip.reversePlayback ? clip.fadeDuration - duration - elapsed : elapsed;
  const start = clip.offset - preceding * clip.playbackRate;
  return { start, end: start + clip.fadeDuration * clip.playbackRate };
};

export function adjustTimeline(source: string, request: { clipId: string; mode: TimelineAdjustment; frames: number }) {
  const { clipId, mode, frames } = request;
  const composition = loadComposition(source);
  const delta = frames * composition.fps.den / composition.fps.num;
  if (!composition.ok || !Number.isSafeInteger(frames) || frames === 0 || !Number.isFinite(delta)) return unsupported("Informe um deslocamento em quadros para uma composição válida.");
  const roots = composition.clips;
  const selected = roots.find(clip => clip.id === clipId);
  if (!selected) return unsupported("Selecione um clipe da timeline principal.");
  const links = clipLinkGroups(source);
  const explicit = explicitClipIds(source);
  const group = links.get(clipId);
  const members = group ? roots.filter(clip => links.get(clip.id) === group) : [selected];
  const windows = new Map<string, Window>();

  const set = (clip: ResolvedClip, edge: Window["edge"], start: number, end: number) => {
    if (!explicit.has(clip.id) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 ||
        end - start < Math.max(MIN_DURATION_SECONDS, composition.fps.den / composition.fps.num) - epsilon) {
      return unsupported(`O ajuste deixaria "${clip.id}" sem um intervalo válido de pelo menos um quadro.`);
    }
    if ((edge === "start" || edge === "end") && (clip.isSubComposition || clip.children.length)) {
      return unsupported(`Abra a subcomposição "${clip.id}" para aparar seu conteúdo.`);
    }
    if (windows.has(clip.id)) return unsupported(`"${clip.id}" participaria de dois ajustes na mesma faixa.`);
    windows.set(clip.id, { clip, start, end, edge });
  };
  const adjacent = (clip: ResolvedClip, side: "left" | "right") => {
    const key = clipTrackKey(clip);
    const time = side === "left" ? range(clip).start : range(clip).end;
    const matches = roots.filter(other => other !== clip && clipTrackKey(other) === key &&
      Math.abs(((side === "left" ? other.end : other.start) ?? Infinity) - time) <= epsilon);
    if (matches.length !== 1) return unsupported(`"${clip.id}" precisa ter um vizinho contíguo ${side === "left" ? "à esquerda" : "à direita"} na mesma faixa.`);
    return matches[0]!;
  };

  for (const clip of members) {
    const { start, end } = range(clip);
    if (mode === "slip") {
      if (clip.tag !== "video" && clip.tag !== "audio") return unsupported("Deslizar a mídia exige clipes de áudio ou vídeo.");
      set(clip, "source", start, end);
      continue;
    }
    const left = adjacent(clip, "left");
    set(left, "end", range(left).start, start + delta);
    if (mode === "roll") {
      set(clip, "start", start + delta, end);
      continue;
    }
    const right = adjacent(clip, "right");
    set(clip, "move", start + delta, end + delta);
    set(right, "start", end + delta, range(right).end);
  }
  for (const [id, key] of links) {
    const window = windows.get(id);
    if (window && [...links].some(([member, group]) => group === key && windows.get(member)?.edge !== window.edge)) {
      return unsupported(`O ajuste precisa alcançar a mesma borda em todos os membros do vínculo de "${id}".`);
    }
  }

  const nextRange = (clip: ResolvedClip) => windows.get(clip.id) ?? range(clip);
  const checkRows = new Set([...windows.values()].filter(window => window.edge !== "source").map(window => clipTrackKey(window.clip)));
  for (const key of checkRows) {
    const row = roots.filter(clip => clipTrackKey(clip) === key);
    for (const [index, clip] of row.entries()) {
      for (const neighbor of row.slice(index + 1)) {
        if (!windows.has(clip.id) && !windows.has(neighbor.id)) continue;
        const a = range(clip), b = range(neighbor), afterA = nextRange(clip), afterB = nextRange(neighbor);
        const overlap = (left: typeof a, right: typeof b) => Math.max(0, Math.min(left.end, right.end) - Math.max(left.start, right.start));
        if (Math.abs(overlap(a, b) - overlap(afterA, afterB)) > epsilon) {
          return unsupported(`O ajuste mudaria a sobreposição de "${clip.id}" com "${neighbor.id}".`);
        }
      }
    }
  }

  const changes = new Map<string, Record<string, string | null>>();
  const patchesFor = (id: string): Record<string, string | null> => {
    const current = changes.get(id) ?? Object.create(null) as Record<string, string | null>;
    changes.set(id, current);
    return current;
  };
  for (const [id, window] of windows) {
    const { clip, edge, start, end } = window;
    if (edge === "move") continue;
    const attrs = patchesFor(id);
    if (edge === "source") {
      // A curva não se desloca na timeline. A taxa no início visível torna o
      // movimento da fonte reversível e independente da divisão em gestos.
      const rate = clip.speedCurve ? speedAt(clip.speedCurve.elapsed, clip.speedCurve.points) : clip.playbackRate;
      const sourceDelta = delta * rate;
      if (clip.offset + sourceDelta < -epsilon) return unsupported(`O ajuste de "${id}" ultrapassaria o início da mídia.`);
      const original = visualSourceWindow(clip);
      if (original && original.start + sourceDelta < -epsilon) return unsupported(`O ajuste de "${id}" ultrapassaria o início da janela necessária ao efeito.`);
      attrs["data-offset"] = decimal(Math.max(0, clip.offset + sourceDelta));
      continue;
    }
    const patched = edge === "start" ? trimClipStart(source, { clipId: id, start }) :
      applyStudioClipPatch(source, { clipId: id, attributes: { "data-duration": decimal(end - start) } });
    const old = readAttrs(source, id);
    const next = readAttrs(patched, id);
    for (const [key, value] of next) if (old.get(key) !== value) attrs[key] = value;
    for (const key of old.keys()) if (!next.has(key)) attrs[key] = null;
    if (edge === "end" && clip.reversePlayback) {
      const offset = clip.offset + lengthInSource(clip) - clipSourceTimeAt(end - start, clip.playbackRate, clip.speedCurve);
      if (offset < -epsilon) return unsupported(`O ajuste de "${id}" ultrapassaria o início da mídia invertida.`);
      attrs["data-offset"] = decimal(Math.max(0, offset));
    }
  }
  const flatten = (clips: ResolvedClip[]): ResolvedClip[] => clips.flatMap(clip => [clip, ...flatten(clip.children)]);
  const all = flatten(roots);
  for (const clip of all) {
    const window = windows.get(clip.id);
    const shift = window ? window.start - range(clip).start : 0;
    const expr = clip.startExpr;
    const target = expr.kind === "reference" ? windows.get(expr.refId) : undefined;
    const targetShift = target ? target.end - range(target.clip).end : 0;
    if (expr.kind === "absolute") {
      if (shift !== 0) patchesFor(clip.id)["data-start"] = decimal(window!.start);
      continue;
    }
    if (shift === 0 && targetShift === 0) continue;
    if (!explicit.has(clip.id)) return unsupported(`Defina um ID explícito em "${clip.id}" antes de ajustar suas referências.`);
    const difference = shift - targetShift;
    if (Math.abs(difference) > epsilon && readAttrs(source, clip.id).has("data-transition")) {
      return unsupported(`O ajuste alteraria a janela da transição de "${clip.id}".`);
    }
    const offset = expr.offset + difference;
    const suffix = Math.abs(offset) <= 1e-12 ? "" : ` ${offset < 0 ? "-" : "+"} ${decimal(Math.abs(offset))}`;
    patchesFor(clip.id)["data-start"] = expr.refId + suffix;
  }
  const patches: ClipPatch[] = [...changes].map(([id, attributes]) => ({ clipId: id, attributes, singleQuoted: ["data-speed-curve", "data-keyframes", "data-volume-keyframes"] }));
  const next = applyPatches(source, patches);
  const after = loadComposition(next);
  if (!after.ok) return unsupported("O ajuste deixaria a composição inválida. Confira o intervalo, a animação e os limites da fonte.");
  const result = new Map(flatten(after.clips).map(clip => [clip.id, clip]));
  const sameTime = (a: number | undefined, b: number | undefined) => a === b || (a !== undefined && b !== undefined && Math.abs(a - b) <= epsilon);
  const media: { src: string; tag: "audio" | "video"; end: number; frozen: boolean }[] = [];
  for (const clip of all) {
    const window = windows.get(clip.id);
    const edited = result.get(clip.id);
    if (!edited || !sameTime(edited.start, window?.start ?? clip.start) || !sameTime(edited.end, window?.end ?? clip.end)) {
      return unsupported(`Não foi possível preservar o intervalo de "${clip.id}".`);
    }
    if (!window || window.edge === "move" || (edited.tag !== "video" && edited.tag !== "audio")) continue;
    const end = Math.max(edited.offset + lengthInSource(edited), visualSourceWindow(edited)?.end ?? 0);
    const oldEnd = Math.max(clip.offset + lengthInSource(clip), visualSourceWindow(clip)?.end ?? 0);
    if (end <= oldEnd + epsilon) continue;
    if (!edited.mediaSrc) return unsupported(`Arquivo de origem indisponível em "${clip.id}".`);
    media.push({ src: edited.mediaSrc, tag: edited.tag, end, frozen: edited.freezeFrame === true });
  }
  return { source: next, media };
}
