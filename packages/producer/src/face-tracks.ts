// FrankFrames — proprietário. Ver LICENSE na raiz.
import { MAX_KEYFRAMES } from "@frankframes/contract";

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
}

export interface FaceSample {
  time: number;
  faces: FaceBox[];
}

type Point = { x: number; y: number };
type CameraKey = { time: number; zoom: number; focusX: number; focusY: number; curve: "linear" };
export type FaceTracks = ReturnType<typeof trackFaces>;
const TRACK_POINT_LIMIT = MAX_KEYFRAMES - 16;

export const PORTRAIT_PANELS = [
  { clipId: "rosto-superior", position: "superior", top: "0" },
  { clipId: "rosto-inferior", position: "inferior", top: "50%" },
] as const;
const MAX_FOCUS_ERROR = 0.004;

const digits = (value: number): number => Number(value.toFixed(6));
const clamp = (value: number): number => Math.max(0, Math.min(1, value));

/** Mantém o erro por eixo dentro da tolerância e preserva patamares de foco. */
export function simplifyFaceKeys(keys: CameraKey[]): CameraKey[] {
  if (keys.length <= TRACK_POINT_LIMIT) return keys;
  const last = keys.length - 1;
  const anchors = new Set([0, last]);
  for (let first = 0; first < last;) {
    const origin = keys[first]!;
    let end = first;
    while (end < last && keys[end + 1]!.focusX === origin.focusX && keys[end + 1]!.focusY === origin.focusY) end++;
    if (keys[end]!.time - origin.time >= 0.5) {
      anchors.add(first);
      anchors.add(end);
    }
    first = end + 1;
  }
  const kept = new Set(anchors);
  const rangeEnds = [...anchors].sort((a, b) => a - b);
  const ranges = rangeEnds.slice(1).map((right, index) => ({ left: rangeEnds[index]!, right }));
  const fail = () => new Error("o movimento exige mais pontos de foco do que o editor permite; analise um trecho menor");
  if (kept.size > TRACK_POINT_LIMIT) throw fail();
  while (ranges.length > 0) {
    const { left, right } = ranges.pop()!;
    const first = keys[left]!;
    const lastKey = keys[right]!;
    let greatestError = MAX_FOCUS_ERROR;
    let split = -1;
    for (let index = left + 1; index < right; index++) {
      const key = keys[index]!;
      const fraction = (key.time - first.time) / (lastKey.time - first.time);
      const x = first.focusX + (lastKey.focusX - first.focusX) * fraction;
      const y = first.focusY + (lastKey.focusY - first.focusY) * fraction;
      const error = Math.max(Math.abs(key.focusX - x), Math.abs(key.focusY - y));
      if (error > greatestError) {
        greatestError = error;
        split = index;
      }
    }
    if (split >= 0) {
      kept.add(split);
      if (kept.size > TRACK_POINT_LIMIT) throw fail();
      ranges.push({ left, right: split }, { left: split, right });
    }
  }
  return keys.filter((_, index) => kept.has(index));
}

/** A câmera é fixa. A posição horizontal define o painel e impede trocas durante uma oclusão. */
export function trackFaces(samples: FaceSample[], aspect: number) {
  const panelAspect = 1080 / 960;
  const zoom = digits(Math.max(1.35, Math.min(4, panelAspect / (aspect * 0.44))));
  const margin = 1 - 1 / zoom;
  const width = Math.min(1, panelAspect / aspect);
  const height = Math.min(1, aspect / panelAspect) / zoom;

  const build = (side: "esquerda" | "direita") => {
    const position = side === "esquerda" ? 0 : 1;
    const fittedCenter = ((1 - width) * position + width / 2) / zoom;
    let previous: Point | undefined;
    let found = 0;
    let recovered = false;
    let missed = false;
    const missedRanges: Array<{ start: number; end: number }> = [];
    let missingPrevious = false;
    let pending: { point: Point; count: number; time: number } | undefined;
    const keys: Array<CameraKey | undefined> = samples.map(({ time, faces }) => {
      const eligible = faces.filter(({ x, width }) => (x + width / 2 < 0.5) === (side === "esquerda"));
      const point = ({ x, y, width, height }: FaceBox): Point => ({ x: x + width / 2, y: y + height / 2 });
      const rank = (face: FaceBox): number => {
        if (previous === undefined) return face.score;
        const center = point(face);
        return face.score - 3 * Math.hypot(center.x - previous.x, center.y - previous.y);
      };
      const candidates = previous === undefined ? eligible : eligible.filter((face) => {
        const center = point(face);
        return Math.hypot(center.x - previous!.x, center.y - previous!.y) <= 0.2;
      });
      let selected = candidates.reduce<FaceBox | undefined>((best, face) =>
        best === undefined || rank(face) > rank(best) ? face : best, undefined);
      if (selected !== undefined || previous === undefined) {
        pending = undefined;
      } else if (eligible.length === 1) {
        const next = point(eligible[0]!);
        const consistent = pending !== undefined && time > pending.time && time - pending.time <= 0.251 &&
          Math.hypot(next.x - pending.point.x, next.y - pending.point.y) <= 0.1;
        pending = { point: next, count: consistent ? pending!.count + 1 : 1, time };
        if (pending.count >= 3) {
          selected = eligible[0];
          recovered = true;
          pending = undefined;
        }
      } else {
        pending = undefined;
      }
      if (selected === undefined) {
        missed = true;
        if (missingPrevious) missedRanges[missedRanges.length - 1]!.end = time;
        else missedRanges.push({ start: time, end: time });
        missingPrevious = true;
      } else missingPrevious = false;
      if (selected !== undefined) {
        const next = point(selected);
        found++;
        previous = previous === undefined ? next : {
          x: previous.x * 0.58 + next.x * 0.42,
          y: previous.y * 0.58 + next.y * 0.42,
        };
      }
      if (previous === undefined) return undefined;
      return {
        time, zoom,
        focusX: digits(clamp((previous.x - fittedCenter) / margin)),
        focusY: digits(clamp((previous.y + height * 0.12 - 0.5 / zoom) / margin)),
        curve: "linear",
      };
    });
    const first = keys.find((key) => key !== undefined);
    if (first === undefined || found < Math.min(2, samples.length)) {
      throw new Error(`rastreio sem detecções suficientes no lado ${side}; escolha um trecho em que os dois rostos aparecem`);
    }
    return {
      found,
      recovered,
      missed,
      missedRanges,
      position,
      keys: simplifyFaceKeys(keys.map((key, index) => key ?? { ...first, time: samples[index]!.time })),
    };
  };
  return { left: build("esquerda"), right: build("direita") };
}

export function faceComposition(media: string, start: number, duration: number, tracks: FaceTracks, swapped = false,
  audio: { hasAudio?: boolean; volume?: number } = {}): string {
  const safe = media.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const top = swapped ? tracks.right : tracks.left;
  const bottom = swapped ? tracks.left : tracks.right;
  const topAudio = (audio.hasAudio === false ? ' data-has-audio="false"' : "") +
    (Number.isFinite(audio.volume) ? ` data-volume="${audio.volume}"` : "");
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Podcast vertical</title>
<style>
html,body{margin:0}
[data-portrait-stack]{position:relative;width:1080px;height:1920px;overflow:hidden}
[data-portrait-stack]>video{position:absolute;left:0;width:100%;height:50%;object-fit:cover;object-position:50% 50%}
[data-portrait-panel="superior"]{top:0}
[data-portrait-panel="inferior"]{top:50%}
</style></head><body>
<main data-composition-id="podcast-vertical" data-portrait-stack${tracks.left.recovered || tracks.right.recovered ? ' data-tracking-review="reacquisition"' : tracks.left.missed || tracks.right.missed ? ' data-tracking-review="occlusion"' : ""} data-width="1080" data-height="1920" data-fps="30" data-duration="${duration}">
  <video data-portrait-panel="superior" data-clip-id="rosto-superior" data-ff-link-group="paineis-podcast" src="${safe}" style="object-position:${top.position * 100}% 50%" data-start="0" data-duration="${duration}" data-offset="${start}" data-track="0"
    data-keyframes='${JSON.stringify(top.keys)}'${topAudio} playsinline></video>
  <video data-portrait-panel="inferior" data-clip-id="rosto-inferior" data-ff-link-group="paineis-podcast" src="${safe}" style="object-position:${bottom.position * 100}% 50%" data-start="0" data-duration="${duration}" data-offset="${start}" data-track="1"
    data-keyframes='${JSON.stringify(bottom.keys)}' data-has-audio="false" muted playsinline></video>
</main></body></html>
`;
}
