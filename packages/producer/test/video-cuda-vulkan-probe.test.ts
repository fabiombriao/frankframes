// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { cudaVulkanBlendArgs, probeCudaVulkanBlend } from "../src/video-cuda-vulkan-probe.ts";

test("sonda exige mapeamento direto e descarrega somente o resultado", () => {
  const args = cudaVulkanBlendArgs("base.mp4", "top.mp4");
  const graph = args[args.indexOf("-filter_complex") + 1]!;
  assert.equal((graph.match(/mode=read\+direct/g) ?? []).length, 2);
  assert.equal((graph.match(/hwdownload/g) ?? []).length, 1);
  assert.ok(graph.indexOf("hwdownload") > graph.indexOf("libplacebo=inputs=2"));
  assert.throws(() => cudaVulkanBlendArgs("", "top"), /E_VIDEO_BLEND_SOURCE/);
});

test("interoperabilidade real CUDA/Vulkan combina duas fontes", {
  skip: !process.env.FF_CUDA_TEST_FFMPEG || !process.env.FF_CUDA_TEST_VIDEO || !process.env.FF_CUDA_TEST_VIDEO_2,
}, async () => {
  const checksum = await probeCudaVulkanBlend(process.env.FF_CUDA_TEST_FFMPEG!, process.env.FF_CUDA_TEST_VIDEO!, process.env.FF_CUDA_TEST_VIDEO_2!);
  assert.match(checksum, /^[0-9A-F]{8}$/);
});
