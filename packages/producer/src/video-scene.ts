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

/** Sonda experimental serializada no navegador; não participa do render. */
export function sampleBrowserVideoLayers(): VideoLayerSample[] {
  const root = document.querySelector('[data-composition-id][data-root="true"]');
  if (!(root instanceof HTMLElement)) throw new Error("raiz da composição ausente");
  const media = Array.from(document.querySelectorAll<HTMLVideoElement>("video[data-clip-id]"));
  const samples: VideoLayerSample[] = [];
  for (const element of media) {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility !== "visible" || element.getClientRects().length === 0) continue;
    const box = element.getBoundingClientRect();
    if (element.parentElement !== root || style.zIndex !== "auto" || style.position !== "absolute" ||
        box.left !== 0 || box.top !== 0 || box.width !== innerWidth || box.height !== innerHeight ||
        style.transform !== "none" || style.mixBlendMode !== "normal" || style.clipPath !== "none" || style.maskImage !== "none")
      throw new Error("empilhamento ou geometria de vídeo incompatível com inspeção experimental");
    const position = /^(\d+(?:\.\d+)?)% (\d+(?:\.\d+)?)%$/.exec(style.objectPosition);
    if ((style.objectFit !== "cover" && style.objectFit !== "fill") || !position) throw new Error("enquadramento incompatível");
    const number = (prop: string, initial: number): number => Number(style.getPropertyValue(prop) || initial);
    samples.push({ opacity: Number(style.opacity), video: {
      clipId: element.getAttribute("data-clip-id")!, fit: style.objectFit,
      position: [Number(position[1]) / 100, Number(position[2]) / 100],
      zoom: number("--ff-zoom", 1), fx: number("--ff-fx", .5), fy: number("--ff-fy", .5), filter: style.filter,
    } });
  }
  return samples;
}

/** Diagnóstico opt-in: o chamador deve posicionar a sessão no quadro antes da leitura. */
export async function inspectBrowserVideoLayers(session: import("@frankframes/engine").Session, clips: VideoTiming[], fps: Fps, frame: number) {
  const samples = await session.evaluate<VideoLayerSample[]>(`(${sampleBrowserVideoLayers.toString()})()`);
  return inspectVideoLayers(samples, clips, fps, frame);
}
