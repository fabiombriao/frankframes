// FrankFrames — proprietário. Ver LICENSE na raiz.
import { physicalVideoGpuPolicy } from "./video-gpu-policy.ts";
import { withExclusiveVideoWork, withVideoGpuSlot } from "./gpu-slot.ts";
import { RenderError, renderComposition as renderInternal } from "./render.ts";
import type { RenderOptions, RenderResult } from "./render.ts";

/** Resolve a política pública antes de iniciar qualquer captura ou codificação. */
export async function enforceRenderPolicy(options: RenderOptions, detect: () => Promise<"nvidia" | "cpu">): Promise<RenderOptions> {
  const route = await detect();
  if (route === "nvidia") {
    if (options.gpu === "software") throw new RenderError("E_GPU_POLICY", "probe", "GPU física detectada: render em software não permitido.");
    if ((options.codec ?? "av1") !== "av1") throw new RenderError("E_GPU_POLICY", "probe", "GPU física detectada: a rota estrita requer AV1/CEF/Vulkan.");
    return { ...options, gpu: "hardware", vram: true, strictVram: true };
  }
  if (options.gpu === "hardware" || options.vram === true || options.strictVram === true)
    throw new RenderError("E_GPU_POLICY", "probe", "Nenhuma GPU física foi detectada para a rota exigida.");
  return { ...options, gpu: "software", vram: false, strictVram: false };
}

export async function renderComposition(options: RenderOptions): Promise<RenderResult> {
  let checked: RenderOptions;
  try {
    checked = await enforceRenderPolicy(options, () => physicalVideoGpuPolicy("FRAMES", undefined, process.platform, options.signal));
  } catch (error) {
    if (options.signal?.aborted) throw new RenderError("E_CANCELED", "probe", "render cancelado");
    if (error instanceof RenderError) throw error;
    throw new RenderError("E_GPU_POLICY", "probe", error instanceof Error ? error.message : String(error));
  }
  try {
    return await withVideoGpuSlot(() => checked.gpu === "hardware"
      ? withExclusiveVideoWork(() => renderInternal(checked), checked.signal)
      : renderInternal(checked), checked.signal);
  } catch (error) {
    if (checked.signal?.aborted) throw new RenderError("E_CANCELED", "probe", "render cancelado");
    throw error;
  }
}
