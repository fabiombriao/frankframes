// FrankFrames — proprietário. Ver LICENSE na raiz.
import { physicalVideoGpuPolicy } from "@frankframes/producer";

export function sceneGpuPolicy(...args: [runner?: (signal?: AbortSignal) => Promise<string>, platform?: NodeJS.Platform, signal?: AbortSignal]) {
  return physicalVideoGpuPolicy("SCENES", ...args);
}
