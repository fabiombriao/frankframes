// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { linuxVideoDevices, physicalVideoGpuPolicy } from "../src/video-gpu-policy.ts";

test("cancelamento durante a sondagem da GPU não vira erro de inventário", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const pending = physicalVideoGpuPolicy("FRAMES", async signal => {
    started.resolve();
    await new Promise<void>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
    return "[]";
  }, "win32", controller.signal);
  await started.promise;
  const reason = new Error("inspeção cancelada");
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

test("inventário Linux escolhe CUDA para proxy WSL e mantém a exigência de Vulkan nas análises", async () => {
  await withTempDir("ff-inventory-wsl-", async root => {
    await mkdir(join(root, "dev"));
    await writeFile(join(root, "dev", "dxg"), "");
    let calls = 0;
    const inspectWslNvidia = async () => { calls++; return true; };
    const devices = async (inspectCuda: boolean) =>
      JSON.stringify(await linuxVideoDevices({ root, inspectCuda, inspectWslNvidia }));
    assert.equal(await physicalVideoGpuPolicy("PROXY", () => devices(true), "linux"), "nvidia");
    assert.equal(calls, 1);
    await assert.rejects(physicalVideoGpuPolicy("SCENES", () => devices(false), "linux"), /E_SCENES_GPU_UNSUPPORTED.*DXG.*Vulkan/);
    await assert.rejects(physicalVideoGpuPolicy("FRAMES", () => devices(false), "linux"), /E_FRAMES_GPU_UNSUPPORTED.*DXG.*Vulkan/);
    assert.equal(calls, 1);
    const missingNvidia = async () => JSON.stringify(await linuxVideoDevices({
      root, inspectCuda: true, inspectWslNvidia: async () => false,
    }));
    await assert.rejects(physicalVideoGpuPolicy("PROXY", missingNvidia, "linux"), /E_PROXY_GPU_UNSUPPORTED.*DXG/);
  });
});

test("PCI vazio só libera CPU em Linux sem dispositivos expostos e com inventário conclusivo", async () => {
  await withTempDir("ff-inventory-linux-", async root => {
    const put = async (path: string, value: string) => {
      const file = join(root, ...path.split("/"));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, value);
    };
    const devices = async () => JSON.stringify(await linuxVideoDevices({ root }));
    await mkdir(join(root, "sys", "bus", "pci", "devices"), { recursive: true });
    await put("proc/sys/kernel/osrelease", "6.14.0-microsoft-standard-WSL2");
    await assert.rejects(physicalVideoGpuPolicy("PROXY", devices, "linux"), /E_PROXY_GPU_PROBE/);
    await put("proc/sys/kernel/osrelease", "6.14.0-native");
    assert.equal(await physicalVideoGpuPolicy("PROXY", devices, "linux"), "cpu");
    await put("sys/class/drm/renderD128", "");
    await assert.rejects(physicalVideoGpuPolicy("PROXY", devices, "linux"), /E_PROXY_GPU_PROBE/);
    await put("sys/bus/pci/devices/display-adapter/class", "0x030200");
    await put("sys/bus/pci/devices/display-adapter/vendor", "0x8086");
    await assert.rejects(physicalVideoGpuPolicy("PROXY", devices, "linux"), /E_PROXY_GPU_UNSUPPORTED/);
    await put("sys/bus/pci/devices/display-adapter/vendor", "0x10de");
    assert.equal(await physicalVideoGpuPolicy("PROXY", devices, "linux"), "nvidia");
  });
});
