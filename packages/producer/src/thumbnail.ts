// FrankFrames — proprietário. Ver LICENSE na raiz.
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { cudaOrientationFilters, extractFramesCached, probeVideoWithAudio } from "@frankframes/engine";
import type { FrameCacheOptions, VideoOrientation } from "@frankframes/engine";
import { physicalVideoGpuPolicy } from "./video-gpu-policy.ts";
import { vulkanRotation } from "./layered-vram.ts";
import { withExclusiveVideoWork, withVideoGpuSlot } from "./gpu-slot.ts";

interface ThumbnailOptions {
  ffmpeg: string;
  ffprobe: string;
  input: string;
  inputIdentity: string;
  second: number;
  root: string;
  signal: AbortSignal;
  scheduleExtraction: NonNullable<FrameCacheOptions["scheduleExtraction"]>;
}

/** A sessão compartilha a sonda do adaptador e metadados pequenos de fontes recentes. */
export function createVideoThumbnailer() {
  let selected: Promise<"nvidia" | "cpu"> | undefined;
  const orientations = new Map<string, VideoOrientation>();
  return async (options: ThumbnailOptions) => {
    const { signal } = options;
    signal.throwIfAborted();
    const pending = selected ??= physicalVideoGpuPolicy("THUMBNAIL");
    let route: "nvidia" | "cpu";
    try { route = await pending; }
    catch (error) { if (pending === selected) selected = undefined; throw error; }
    signal.throwIfAborted();
    let geometry = orientations.get(options.inputIdentity);
    if (route === "nvidia" && !geometry) {
      geometry = (await probeVideoWithAudio(options.ffprobe, options.input, signal, true)).video;
      if (orientations.size >= 64) orientations.delete(orientations.keys().next().value!);
      orientations.set(options.inputIdentity, geometry);
    }
    const mirrored = route === "nvidia" && geometry?.mirrored === true;
    const scale = mirrored ? Math.min(1, 256 / Math.max(geometry!.displayWidth, geometry!.displayHeight)) : 1;
    const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
    const result = await extractFramesCached({
      ffmpeg: options.ffmpeg, input: options.input, inputIdentity: options.inputIdentity,
      offset: options.second, fps: { num: 1, den: 1 }, outDir: options.root, thumbnailMaxEdge: 256,
      root: options.root, maxBytes: 32 * 1024 * 1024,
      scheduleExtraction: route === "nvidia"
        ? (extract, extractionSignal) => options.scheduleExtraction(
          scheduledSignal => withVideoGpuSlot(() => withExclusiveVideoWork(() => extract(scheduledSignal), scheduledSignal), scheduledSignal), extractionSignal)
        : options.scheduleExtraction,
      signal,
      ...(mirrored ? { vulkanFilters: [...vulkanRotation(geometry!.rotation, geometry!.displayWidth, geometry!.displayHeight), "vflip_vulkan", `libplacebo=w=${even(geometry!.displayWidth * scale)}:h=${even(geometry!.displayHeight * scale)}`] }
        : route === "nvidia" ? { cudaFilters: cudaOrientationFilters(geometry!.rotation) } : {}),
    });
    return { jpeg: await readFile(join(result.dir, "000000.jpg"), { signal }), key: basename(result.dir), route };
  };
}
