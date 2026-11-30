// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, readFile } from "node:fs/promises";

type Runner = (signal?: AbortSignal) => Promise<string>;
const probe: Runner = async (signal) => {
  signal?.throwIfAborted();
  if (process.platform === "linux") {
    const root = "/sys/bus/pci/devices";
    const devices = await readdir(root);
    const ids: string[] = [];
    for (const device of devices) {
      signal?.throwIfAborted();
      const cls = (await readFile(`${root}/${device}/class`, { encoding: "utf8", signal })).trim();
      if (!/^0x03/i.test(cls)) continue;
      const vendor = (await readFile(`${root}/${device}/vendor`, { encoding: "utf8", signal })).trim();
      if (!/^0x[0-9a-f]{4}$/i.test(vendor)) throw new Error("fabricante PCI inválido");
      ids.push(`PCI\\VEN_${vendor.slice(2)}`);
    }
    return JSON.stringify(ids);
  }
  if (process.platform !== "win32") throw new Error("sonda física indisponível nesta plataforma");
  // Envolve a lista para preservar também o resultado vazio.
  const command = "$ErrorActionPreference='Stop'; $devices = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.PNPDeviceID }); ConvertTo-Json -InputObject $devices -Compress";
  return (await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { signal, timeout: 10000, windowsHide: true })).stdout;
};

export async function physicalVideoGpuPolicy(operation: "FRAMES" | "SCENES", runner: Runner = probe, platform: NodeJS.Platform = process.platform, signal?: AbortSignal): Promise<"nvidia" | "cpu"> {
  let devices: unknown;
  try { const result = await runner(signal); signal?.throwIfAborted(); devices = JSON.parse(result); } catch { throw new Error(`E_${operation}_GPU_PROBE: não foi possível identificar as placas físicas; confira os drivers e a sondagem do sistema.`); }
  if (!Array.isArray(devices) || devices.some(id => typeof id !== "string")) throw new Error(`E_${operation}_GPU_PROBE: resposta inválida da sondagem de placas físicas.`);
  if (devices.some(id => /^PCI\\.*VEN_10DE/i.test(id))) return "nvidia";
  if (devices.some(id => !/^PCI\\/i.test(id))) throw new Error(`E_${operation}_GPU_PROBE: adaptador não identificado; confira os drivers.`);
  if (devices.length === 0) {
    if (platform !== "linux") throw new Error(`E_${operation}_GPU_PROBE: inventário vazio não comprova ausência de GPU nesta plataforma.`);
    return "cpu";
  }
  throw new Error(`E_${operation}_GPU_UNSUPPORTED: GPU física detectada (AMD, Intel ou outro fabricante); a análise exige NVIDIA Vulkan compatível.`);
}
