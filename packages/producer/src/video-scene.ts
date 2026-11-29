// FrankFrames — proprietário. Ver LICENSE na raiz.
import type { Fps } from "@frankframes/contract";
import { timeOfFrame } from "@frankframes/contract";
import type { VideoTiming } from "../../engine/src/media.ts";
import type { VideoFrame } from "./layered-capture.ts";
import { planVideoFrames } from "./video-timing.ts";

export interface VideoLayerSample {
  video: VideoFrame;
  opacity: number;
}

export interface VideoLayer extends VideoLayerSample {
  sourceFrame: number;
}

/** Metadados experimentais; a ordem da entrada é do fundo para a frente. */
export function inspectVideoLayers(samples: VideoLayerSample[], clips: VideoTiming[], fps: Fps, frame: number):
  { video: VideoFrame; videoLayers?: VideoLayer[] } {
  if (samples.length < 1 || samples.length > 2) throw new Error("a cena exige um ou dois vídeos por quadro");
  if (!Number.isInteger(frame) || frame < 0 || !Number.isFinite(fps.num) || !Number.isFinite(fps.den) || fps.num <= 0 || fps.den <= 0)
    throw new Error("quadro ou fps inválido");
  const ids = new Set<string>();
  const layers = samples.map(({ video, opacity }) => {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error("opacidade inválida");
    if (ids.has(video.clipId)) throw new Error("clip duplicado");
    ids.add(video.clipId);
    const matches = clips.filter((clip) => clip.clipId === video.clipId);
    if (matches.length !== 1) throw new Error(`clip ausente ou ambíguo: ${video.clipId}`);
    const timing = matches[0]!;
    const seconds = timeOfFrame(frame, fps);
    if (seconds < timing.start || seconds >= timing.start + timing.duration) throw new Error(`quadro fora do intervalo do clip ${video.clipId}`);
    const plan = planVideoFrames(timing, fps, frame, frame + 1, 0);
    return { video, opacity, sourceFrame: plan.seekFrame + plan.requested[0]!.raw };
  });
  if (layers.length === 1) {
    if (layers[0]!.opacity !== 1) throw new Error("opacidade de vídeo único não representável no formato atual");
    return { video: layers[0]!.video };
  }
  return { video: layers[0]!.video, videoLayers: layers };
}
