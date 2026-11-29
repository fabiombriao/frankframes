// FrankFrames — proprietário. Ver LICENSE na raiz.
import type { Fps } from "@frankframes/contract";
import type { Session } from "@frankframes/engine";
import type { VideoTiming } from "../../engine/src/media.ts";
import { inspectBrowserVideoLayers } from "./video-scene.ts";
import { experimentalOpaqueVideoBlend } from "./video-opacity-shader.ts";

/** Evidência fornecida pelo executor experimental; não é inferida da extensão do arquivo. */
export interface ExperimentalVideoSource {
  clipId: string;
  path: string;
  alpha: "opaque" | "straight" | "unknown";
  width: number;
  height: number;
}

/** Planeja um quadro; não decodifica, transfere nem executa o grafo. */
export async function planExperimentalVideoBlend(session: Session, clips: VideoTiming[], fps: Fps, frame: number,
  sources: readonly ExperimentalVideoSource[], viewport: { width: number; height: number }, geometryVerified: boolean) {
  if (geometryVerified !== true) throw new Error("E_VIDEO_BLEND_GEOMETRY: geometria e CSS não comprovados");
  const scene = await inspectBrowserVideoLayers(session, clips, fps, frame);
  if (!scene.videoLayers || scene.videoLayers.length !== 2) throw new Error("E_VIDEO_BLEND_SOURCE: exige duas camadas");
  if (!Number.isSafeInteger(viewport.width) || !Number.isSafeInteger(viewport.height) || viewport.width <= 0 || viewport.height <= 0)
    throw new Error("E_VIDEO_BLEND_GEOMETRY: quadro inválido");
  const inputs = scene.videoLayers.map((layer) => {
    const matches = sources.filter((source) => source.clipId === layer.video.clipId);
    if (matches.length !== 1 || !matches[0]!.path.trim()) throw new Error("E_VIDEO_BLEND_SOURCE: fonte ausente ou ambígua");
    const source = matches[0]!;
    const v = layer.video;
    if (source.width !== viewport.width || source.height !== viewport.height || v.fit !== "fill" ||
        v.zoom !== 1 || v.filter !== "none" || v.position[0] !== .5 || v.position[1] !== .5 || v.fx !== .5 || v.fy !== .5)
      throw new Error("E_VIDEO_BLEND_GEOMETRY: enquadramento não comprovado");
    return { ...source, sourceFrame: layer.sourceFrame };
  });
  if (inputs[0]!.alpha !== "opaque" || scene.videoLayers[0]!.opacity !== 1 ||
      (inputs[1]!.alpha !== "opaque" && inputs[1]!.alpha !== "straight"))
    throw new Error("E_VIDEO_BLEND_ALPHA: alfa não comprovado");
  return { inputs, ...experimentalOpaqueVideoBlend(true, scene.videoLayers[1]!.opacity) };
}

/** Seleciona exatamente os quadros planejados antes de compor; não sincroniza uma sequência. */
export function experimentalVideoFrameGraph(plan: { inputs: readonly { sourceFrame: number }[]; graph: string }): string {
  if (plan.inputs.length !== 2 || plan.inputs.some(({ sourceFrame }) => !Number.isSafeInteger(sourceFrame) || sourceFrame < 0 || sourceFrame === Number.MAX_SAFE_INTEGER))
    throw new Error("E_VIDEO_BLEND_SOURCE: quadros de origem inválidos");
  return plan.inputs.map(({ sourceFrame }, i) =>
    `[${i}:v]trim=start_frame=${sourceFrame}:end_frame=${sourceFrame + 1},setpts=PTS-STARTPTS[${i === 0 ? "base" : "top"}]`).join(";") + ";" + plan.graph;
}
