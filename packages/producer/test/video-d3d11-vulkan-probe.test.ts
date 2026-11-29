// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { d3d11VulkanBlendArgs, probeD3d11VulkanBlend } from "../src/video-d3d11-vulkan-probe.ts";

test("sonda D3D11 exige duas fontes e não transfere quadros intermediários ao host", () => {
  const args = d3d11VulkanBlendArgs("base.mp4", "top.mp4");
  const graph = args[args.indexOf("-filter_complex") + 1]!;
  assert.equal(args.filter((arg) => arg === "d3d11va").length, 2);
  assert.equal((graph.match(/mode=read\+direct/g) ?? []).length, 2);
  assert.equal((graph.match(/hwdownload/g) ?? []).length, 1);
  assert.ok(graph.indexOf("hwdownload") > graph.indexOf("libplacebo=inputs=2"));
  assert.throws(() => d3d11VulkanBlendArgs("", "top"), /E_VIDEO_BLEND_SOURCE/);
});

test("sonda real D3D11/Vulkan com duas fontes", {
  skip: !process.env.FF_D3D11_TEST_FFMPEG || !process.env.FF_D3D11_TEST_VIDEO || !process.env.FF_D3D11_TEST_VIDEO_2,
}, async () => {
  const checksum = await probeD3d11VulkanBlend(process.env.FF_D3D11_TEST_FFMPEG!, process.env.FF_D3D11_TEST_VIDEO!, process.env.FF_D3D11_TEST_VIDEO_2!);
  assert.match(checksum, /^[0-9A-F]{8}$/);
});
