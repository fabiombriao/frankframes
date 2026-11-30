// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { physicalVideoGpuPolicy } from "@frankframes/producer";

const run = promisify(execFile);

/** Um segundo preto seguido de um quadro preenchido pela metade em branco. */
export async function makeFrameFixture(ffmpeg: string, directory: string): Promise<{ route: "nvidia" | "cpu"; video: string }> {
  const route = await physicalVideoGpuPolicy("FRAMES");
  const gpu = route === "nvidia";
  const video = join(directory, gpu ? "sintetico.mp4" : "sintetico.webm");
  const source = "color=black:s=256x256:d=2:r=30,drawbox=x=128:y=0:w=128:h=256:color=white:t=fill:enable='gte(t,1)'";
  await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-xerror",
    ...(gpu ? ["-init_hw_device", "vulkan=ffgpu:NVIDIA", "-filter_hw_device", "ffgpu"] : []),
    "-f", "lavfi", "-i", source, "-an",
    ...(gpu ? ["-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-bf", "0"] : ["-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p"]),
    "-y", video,
  ], { timeout: 60_000, windowsHide: true });
  return { route, video };
}
