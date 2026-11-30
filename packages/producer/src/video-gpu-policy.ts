// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

type Runner = (signal?: AbortSignal) => Promise<string>;
type Operation = "FRAMES" | "SCENES" | "PROXY" | "THUMBNAIL";
const run = promisify(execFile);

export class VideoGpuPolicyError extends Error {
  readonly code: string;
  readonly detail: string;

  constructor(code: string, detail: string) {
    super(code + ": " + detail);
    this.code = code;
    this.detail = detail;
  }
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function wslNvidia(signal?: AbortSignal): Promise<boolean> {
  try {
    const { stdout } = await run("/usr/lib/wsl/lib/nvidia-smi", ["--query-gpu=pci.device_id", "--format=csv,noheader"],
      { signal, timeout: 5000, maxBuffer: 32 * 1024 });
    return stdout.split(/\r?\n/).some(id => /^0x[0-9a-f]{4}10de$/i.test(id.trim()));
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

/** Uma lista PCI vazia só permite CPU depois de verificar as demais interfaces. */
export async function linuxVideoDevices(options: {
  inspectCuda?: boolean;
  signal?: AbortSignal;
  root?: string;
  inspectWslNvidia?: typeof wslNvidia;
} = {}): Promise<string[]> {
  const { root = "/", signal, inspectCuda = false, inspectWslNvidia = wslNvidia } = options;
  signal?.throwIfAborted();
  if (await exists(join(root, "dev", "dxg"))) {
    return [inspectCuda && await inspectWslNvidia(signal) ? "DXG\\NVIDIA" : "DXG\\VISIBLE"];
  }
  const pci = join(root, "sys", "bus", "pci", "devices");
  const ids: string[] = [];
  for (const device of await readdir(pci)) {
    signal?.throwIfAborted();
    const cls = (await readFile(join(pci, device, "class"), { encoding: "utf8", signal })).trim();
    if (!/^0x03/i.test(cls)) continue;
    const vendor = (await readFile(join(pci, device, "vendor"), { encoding: "utf8", signal })).trim();
    if (!/^0x[0-9a-f]{4}$/i.test(vendor)) throw new Error("fabricante PCI inválido");
    ids.push("PCI\\VEN_" + vendor.slice(2));
  }
  if (ids.length > 0) return ids;
  for (const drm of [join(root, "dev", "dri"), join(root, "sys", "class", "drm")]) {
    const nodes = await readdir(drm).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    if (nodes.some(name => /^(?:renderD|card)\d+$/.test(name))) return ["DRM\\VISIBLE"];
  }
  if (await exists(join(root, "dev", "nvidiactl"))) return ["DRIVER\\NVIDIA"];
  const kernel = await readFile(join(root, "proc", "sys", "kernel", "osrelease"), { encoding: "utf8", signal });
  return /microsoft|wsl/i.test(kernel) ? ["WSL\\GPU_UNCONFIRMED"] : [];
}

async function probe(operation: Operation, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (process.platform === "linux") {
    return JSON.stringify(await linuxVideoDevices({ inspectCuda: operation === "PROXY" || operation === "THUMBNAIL", signal }));
  }
  if (process.platform !== "win32") throw new Error("sonda física indisponível nesta plataforma");
  // Envolve a lista para preservar também o resultado vazio.
  const command = "$ErrorActionPreference='Stop'; $devices = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.PNPDeviceID }); ConvertTo-Json -InputObject $devices -Compress";
  return (await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { signal, timeout: 10000, windowsHide: true })).stdout;
}

export async function physicalVideoGpuPolicy(operation: Operation, runner?: Runner, platform: NodeJS.Platform = process.platform, signal?: AbortSignal): Promise<"nvidia" | "cpu"> {
  const inconclusive = (reason: string) => new VideoGpuPolicyError("E_" + operation + "_GPU_PROBE", reason);
  const unsupported = (reason: string) => new VideoGpuPolicyError("E_" + operation + "_GPU_UNSUPPORTED", reason);
  let devices: unknown;
  try {
    const result = runner ? await runner(signal) : await probe(operation, signal);
    signal?.throwIfAborted();
    devices = JSON.parse(result);
  } catch {
    signal?.throwIfAborted();
    throw inconclusive("não foi possível identificar as placas físicas; confira os drivers e a sondagem do sistema.");
  }
  if (!Array.isArray(devices) || devices.some(id => typeof id !== "string"))
    throw inconclusive("resposta inválida da sondagem de placas físicas.");
  const directNvidia = devices.some(id => /^PCI\\.*VEN_10DE(?:&|$)/i.test(id));
  const cuda = operation === "PROXY" || operation === "THUMBNAIL";
  const cudaFeatures = operation === "PROXY" ? "CUDA/NVENC" : "CUDA";
  if (directNvidia || (platform === "linux" && cuda && devices.includes("DXG\\NVIDIA"))) return "nvidia";
  if (platform === "linux" && devices.some(id => id === "DXG\\VISIBLE" || id === "DXG\\NVIDIA")) {
    throw unsupported(cuda
      ? `GPU por DXG no WSL sem NVIDIA identificada para ${cudaFeatures}.`
      : "GPU por DXG no WSL; esta operação exige um dispositivo NVIDIA Vulkan.");
  }
  if (devices.some(id => !/^PCI\\/i.test(id))) throw inconclusive("adaptador sem rota identificada; confira os drivers e o acesso à GPU.");
  if (devices.length === 0) {
    if (platform !== "linux") throw inconclusive("inventário vazio não comprova ausência de GPU nesta plataforma.");
    return "cpu";
  }
  throw unsupported(cuda
    ? `GPU física sem rota suportada; ${operation === "PROXY" ? "a geração de proxy" : "a geração de miniatura"} exige NVIDIA ${cudaFeatures}.`
    : "GPU física detectada (AMD, Intel ou outro fabricante); a análise exige NVIDIA Vulkan compatível.");
}
