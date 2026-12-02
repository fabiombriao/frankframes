// FrankFrames — proprietário. Ver LICENSE na raiz.
import type { VideoCodec } from "@frankframes/encode";
import { physicalVideoGpuPolicy, RenderError } from "@frankframes/producer";

/** Seleção do render pelo CLI: nunca usa a rota de software quando uma GPU física está presente. */
export async function cliRenderPolicy(options: { codec: VideoCodec; gpu?: "auto" | "software" | "hardware"; vram?: boolean },
  detect: () => Promise<"nvidia" | "cpu"> = () => physicalVideoGpuPolicy("FRAMES")):
  Promise<{ gpu: "hardware" | "software"; vram?: true; strictVram?: true }> {
  let route: "nvidia" | "cpu";
  try { route = await detect(); }
  catch (error) { throw new RenderError("E_GPU_POLICY", "probe", error instanceof Error ? error.message : String(error)); }
  if (route === "nvidia") {
    if (options.gpu === "software") throw new RenderError("E_GPU_POLICY", "probe", "GPU física detectada: render em software não permitido; use CEF/Vulkan.");
    if (options.codec !== "av1") throw new RenderError("E_GPU_POLICY", "probe", "GPU física detectada: o render estrito exige AV1/CEF/Vulkan; escolha codec AV1.");
    return { gpu: "hardware", vram: true, strictVram: true };
  }
  if (options.gpu === "hardware" || options.vram) throw new RenderError("E_GPU_POLICY", "probe", "Nenhuma GPU física foi detectada para a rota solicitada.");
  return { gpu: "software" };
}
