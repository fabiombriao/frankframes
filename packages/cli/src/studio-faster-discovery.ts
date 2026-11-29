// FrankFrames — proprietário. Ver LICENSE na raiz.
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

async function entries(path: string): Promise<string[]> {
  try { return (await readdir(path)).sort().reverse(); }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return []; throw error; }
}
async function exists(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false; throw error; }
}

/** Apenas locais de instalação conhecidos; nunca pesquisa PATH nem executa candidatos. */
export async function discoverFasterWhisper(home = homedir(), platform = process.platform, localAppData = process.env.LOCALAPPDATA): Promise<{ python: string; cudaPaths: string[] }> {
  const windows = platform === "win32";
  const roots = [join(home, ".frankframes", "faster-whisper")];
  if (windows && localAppData) {
    const base = join(localAppData, "Programs", "Python");
    for (const name of await entries(base)) if (/^Python\d+$/.test(name)) roots.push(join(base, name));
  }
  for (const root of roots) {
    const python = join(root, windows ? "Scripts/python.exe" : "bin/python");
    // Instalações completas do Windows guardam python.exe na raiz.
    const executable = await exists(python) ? python : windows && await exists(join(root, "python.exe")) ? join(root, "python.exe") : "";
    if (!executable) continue;
    const sites = windows ? [join(root, "Lib", "site-packages")] : (await entries(join(root, "lib"))).filter(n => /^python\d+\.\d+$/.test(n)).map(n => join(root, "lib", n, "site-packages"));
    for (const site of sites) {
      if (!await exists(join(site, "faster_whisper", "__init__.py"))) continue;
      const paths = [join(site, "nvidia", "cublas", windows ? "bin" : "lib"), join(site, "nvidia", "cudnn", windows ? "bin" : "lib")];
      const names = await Promise.all(paths.map(entries));
      if (names[0]?.some(n => windows ? /^cublas64_\d+\.dll$/i.test(n) : /^libcublas\.so(?:\.|$)/.test(n)) && names[1]?.some(n => windows ? /^cudnn64_\d+\.dll$/i.test(n) : /^libcudnn\.so(?:\.|$)/.test(n))) return { python: executable, cudaPaths: paths };
    }
  }
  return { python: "", cudaPaths: [] };
}
