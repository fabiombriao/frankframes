// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, realpath, stat, readdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { detectFfmpeg, assertFfmpegAllowed, EncodePolicyError } from "@frankframes/encode";

const run = promisify(execFile);
async function runFfmpeg(file: string, args: string[], signal?: AbortSignal): Promise<void> {
  canceled(signal);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let spawnError: Error | undefined;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4 * 1024 * 1024); });
    child.on("error", (error) => { spawnError = error; });
    const abort = () => { child.kill(); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      if (spawnError) reject(spawnError);
      else if (code !== 0) reject(Object.assign(new Error(`FFmpeg saiu com código ${code}`), { stderr }));
      else resolve();
    });
  });
}
export type ProxyRoute = "nvidia" | "cpu";
export class ProxyError extends Error {
  readonly code: string;
  readonly hint: string;
  constructor(code: string, message: string, hint: string, cause?: unknown) {
    super(`${code}: ${message}`, { cause });
    this.name = "ProxyError";
    this.code = code;
    this.hint = hint;
  }
}
export interface ProxyOptions {
  source: string;
  cacheDir: string;
  ffmpeg: string;
  ffprobe: string;
  signal?: AbortSignal;
  maxCacheBytes?: number;
  maxCacheEntries?: number;
  maxTemporaryBytes?: number;
}
export interface ProxyResult { file: string; key: string; route: ProxyRoute; cached: boolean }

function canceled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ProxyError("E_PROXY_CANCELED", "geração cancelada", "Solicite novamente se necessário.");
}
function diskFailure(error: unknown): ProxyError | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const detail = error as { code?: unknown; stderr?: unknown; message?: unknown };
  if (detail.code === "ENOSPC" || /no space left on device/i.test(`${detail.stderr ?? ""} ${detail.message ?? ""}`))
    return new ProxyError("E_PROXY_DISK", "espaço em disco esgotado ao gerar proxy", "Libere espaço no disco do cache e tente novamente.", error);
  return undefined;
}
/** Classifica falhas da codificação sem substituir o cancelamento. */
export function diagnoseProxyFailure(error: unknown, selected: ProxyRoute, codec: string, signal?: AbortSignal): ProxyError {
  canceled(signal);
  return diskFailure(error) ?? new ProxyError(selected === "nvidia" ? "E_PROXY_GPU_UNSUPPORTED" : "E_PROXY_ENCODE", `FFmpeg falhou na rota ${selected}, fonte ${codec}: ${String((error as { stderr?: string })?.stderr ?? error)}`, "Confira codec, driver e mídia; nenhuma troca automática de rota foi feita.", error);
}
async function identity(path: string, signal?: AbortSignal): Promise<string> {
  canceled(signal);
  const real = await realpath(path);
  const before = await stat(real, { bigint: true });
  if (!before.isFile()) throw new ProxyError("E_PROXY_SOURCE", "fonte não é arquivo regular", "Escolha um vídeo regular.");
  const hash = createHash("sha256");
  const stream = createReadStream(real, { signal });
  for await (const chunk of stream) hash.update(chunk as Buffer);
  const after = await stat(real, { bigint: true });
  const metadata = (s: typeof before) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String);
  if (JSON.stringify(metadata(before)) !== JSON.stringify(metadata(after)) || await realpath(path) !== real)
    throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a leitura", "Aguarde a gravação terminar e tente novamente.");
  return JSON.stringify({ real, metadata: metadata(after), hash: hash.digest("hex") });
}
async function route(signal?: AbortSignal): Promise<ProxyRoute> {
  canceled(signal);
  try {
    let devices: string[];
    if (process.platform === "win32") {
      const result = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "@(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty PNPDeviceID) | ConvertTo-Json -Compress"], { signal, windowsHide: true });
      const parsed: unknown = JSON.parse(result.stdout);
      devices = (Array.isArray(parsed) ? parsed : [parsed]).filter((x): x is string => typeof x === "string" && /^PCI\\/i.test(x));
    } else if (process.platform === "linux") {
      const root = "/sys/bus/pci/devices";
      devices = [];
      for (const entry of await readdir(root)) {
        const base = join(root, entry);
        const cls = (await readFile(join(base, "class"), "utf8")).trim();
        if (/^0x03/i.test(cls)) devices.push((await readFile(join(base, "vendor"), "utf8")).trim());
      }
    } else throw new Error("inventário físico indisponível nesta plataforma");
    if (devices.some((d) => /VEN_10DE|^0x10de$/i.test(d))) return "nvidia";
    if (devices.length) throw new ProxyError("E_PROXY_GPU_UNSUPPORTED", "GPU física sem rota suportada", "Use GPU NVIDIA compatível; CPU exige ausência física de GPU.");
    if (process.platform === "win32") throw new ProxyError("E_PROXY_GPU_PROBE", "inventário de vídeo vazio não comprova ausência física no Windows", "Verifique dispositivos e drivers PCI antes de gerar o proxy.");
    return "cpu";
  } catch (error) {
    canceled(signal);
    if (error instanceof ProxyError) throw error;
    throw diskFailure(error) ?? new ProxyError("E_PROXY_GPU_PROBE", "não foi possível inventariar GPUs físicas", "Verifique o inventário PCI; CPU exige ausência física comprovada.", error);
  }
}
async function sourceCodec(file: string, ffprobe: string, signal?: AbortSignal): Promise<{ description: string; duration: number }> {
  try {
    const { stdout } = await run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,profile,pix_fmt,width,height:format=duration", "-of", "json", file], { signal, windowsHide: true });
    const parsed = JSON.parse(stdout) as { streams?: Array<Record<string, unknown>>; format?: { duration?: string } };
    const stream = parsed.streams?.[0];
    const duration = Number(parsed.format?.duration);
    if (!stream?.codec_name || !Number.isFinite(duration) || duration <= 0) throw new Error("vídeo ou duração ausente");
    return { description: JSON.stringify(stream), duration };
  } catch (error) {
    canceled(signal);
    throw diskFailure(error) ?? new ProxyError("E_PROXY_SOURCE_CODEC", "não foi possível identificar o codec da fonte", "Confira a mídia e o ffprobe.", error);
  }
}
async function digest(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
async function validate(file: string, ffprobe: string, ffmpeg: string, duration: number, selected: ProxyRoute, signal?: AbortSignal, expected?: string): Promise<void> {
  const info = await lstat(file);
  if (!info.isFile() || info.size === 0) throw new Error("arquivo de cache inválido");
  if (expected !== undefined && await digest(file, signal) !== expected) throw new Error("digest do cache divergente");
  const { stdout } = await run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height:format=duration", "-of", "json", file], { signal, windowsHide: true });
  const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_name?: string; width?: number; height?: number }>; format?: { duration?: string } };
  const actual = Number(parsed.format?.duration);
  if (parsed.streams?.[0]?.codec_name !== "av1" || !parsed.streams[0].width || !parsed.streams[0].height || !Number.isFinite(actual) || Math.abs(actual - duration) > Math.max(0.25, duration * 0.02)) throw new Error("codec ou duração do proxy inválido");
  await runFfmpeg(ffmpeg, ["-v", "error", "-xerror", ...(selected === "nvidia" ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"] : []), "-i", file, "-map", "0:v:0", "-c:v", "wrapped_avframe", "-f", "null", "-"], signal);
}
/** Serializa a publicação com lock liberado pelo sistema ao encerrar o processo. */
export async function acquireProxyPublicationLock(cacheDir: string, signal?: AbortSignal): Promise<() => void> {
  const legacy = join(cacheDir, ".publish-lock");
  try {
    await lstat(legacy);
    throw new ProxyError("E_PROXY_BUSY", "lock antigo sem identidade verificável", "Encerre todos os processos FrankFrames e somente então remova manualmente: " + legacy);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const db = new DatabaseSync(join(cacheDir, ".publish-lock.sqlite"), { timeout: 0 });
  try {
    for (let attempt = 0; ; attempt++) {
      canceled(signal);
      try { db.exec("BEGIN IMMEDIATE"); break; }
      catch (error) {
        if ((error as { errcode?: number }).errcode !== 5) throw error;
        if (attempt >= 300) throw new ProxyError("E_PROXY_BUSY", "cache ocupado", "Aguarde o processo de publicação terminar e tente novamente.");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return () => { try { db.exec("ROLLBACK"); } finally { db.close(); } };
  } catch (error) { db.close(); throw error; }
}
/** Gera um proxy MP4 independente; o arquivo original nunca é aberto para escrita. */
export async function generateProxy(options: ProxyOptions): Promise<ProxyResult> {
  const { source, cacheDir, ffmpeg, ffprobe, signal } = options;
  let temp: string | undefined;
  let unlock: (() => void) | undefined;
  const maxBytes = options.maxCacheBytes ?? 20 * 1024 ** 3;
  const maxEntries = options.maxCacheEntries ?? 100;
  const maxTemporaryBytes = options.maxTemporaryBytes ?? 2 * 1024 ** 3;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxTemporaryBytes) || maxTemporaryBytes < 1)
    throw new ProxyError("E_PROXY_LIMIT", "limites de cache inválidos", "Informe limites inteiros positivos.");
  try {
    const initial = await identity(source, signal);
    const facts = await detectFfmpeg(ffmpeg);
    assertFfmpegAllowed(facts, "distribution");
    const selected = await route(signal);
    if (!facts.encoders.includes(selected === "nvidia" ? "av1_nvenc" : "libsvtav1")) throw new ProxyError("E_PROXY_ENCODER", "encoder AV1 indisponível", "Instale o FFmpeg permitido com o encoder necessário.");
    const real = JSON.parse(initial) as { real: string };
    const codec = await sourceCodec(real.real, ffprobe, signal);
    const key = createHash("sha256").update(JSON.stringify({ version: 4, initial, selected })).digest("hex");
    await mkdir(cacheDir, { recursive: true });
    const entry = join(cacheDir, key);
    const file = join(entry, "proxy.mp4");
    const checkCache = async () => {
      const expected = (await readFile(join(entry, "sha256"), "utf8")).trim();
      if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error("digest ausente ou inválido");
      await validate(file, ffprobe, ffmpeg, codec.duration, selected, signal, expected);
    };
    let exists = true;
    try { await lstat(entry); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false; else throw error; }
    if (exists) {
      try { await checkCache(); } catch (error) { canceled(signal); throw diskFailure(error) ?? new ProxyError("E_PROXY_CACHE", "cache inválido", "Remova a entrada inteira do cache e tente novamente: " + entry, error); }
      if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou", "Tente novamente após terminar a edição.");
      return { file, key, route: selected, cached: true };
    }
    temp = join(cacheDir, `.${randomUUID()}.partial`);
    await mkdir(temp);
    const output = join(temp, "proxy.mp4");
    const args = ["-hide_banner", "-loglevel", "verbose", "-xerror", ...(selected === "nvidia" ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"] : []), "-i", real.real, "-map", "0:v:0", "-map", "0:a:0?", "-vf", selected === "nvidia" ? "scale_cuda=w='min(960,iw)':h=-2" : "scale='min(960,iw)':-2", "-c:v", selected === "nvidia" ? "av1_nvenc" : "libsvtav1", ...(selected === "nvidia" ? ["-preset", "p4", "-cq", "28"] : ["-preset", "10", "-crf", "42"]), "-c:a", "aac", "-fs", String(maxTemporaryBytes), "-n", output];
    try { await runFfmpeg(ffmpeg, args, signal); }
    catch (error) { throw diagnoseProxyFailure(error, selected, codec.description, signal); }
    if ((await stat(output)).size >= maxTemporaryBytes)
      throw new ProxyError("E_PROXY_LIMIT", "limite de arquivo temporário atingido", "Aumente maxTemporaryBytes ou use uma fonte menor.");
    try { await validate(output, ffprobe, ffmpeg, codec.duration, selected, signal); }
    catch (error) { canceled(signal); throw diskFailure(error) ?? new ProxyError("E_PROXY_VALIDATE", `validação completa falhou na rota ${selected}, fonte ${codec.description}: ${String((error as { stderr?: string }).stderr ?? error)}`, "Confira a mídia, o decodificador e o driver; nenhuma troca de rota foi feita.", error); }
    await writeFile(join(temp, "sha256"), await digest(output, signal));
    if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a geração", "Tente novamente após terminar a edição.");
    canceled(signal);
    // A transação protege a contagem e a publicação entre processos.
    unlock = await acquireProxyPublicationLock(cacheDir, signal);
    const entries = (await readdir(cacheDir, { withFileTypes: true })).filter((item) => item.isDirectory() && /^[a-f0-9]{64}$/.test(item.name));
    let bytes = (await stat(output)).size + (await stat(join(temp, "sha256"))).size;
    for (const item of entries) {
      for (const name of await readdir(join(cacheDir, item.name))) {
        const info = await lstat(join(cacheDir, item.name, name));
        if (!info.isFile()) throw new ProxyError("E_PROXY_CACHE", "entrada de cache inválida", "Inspecione a entrada antes de tentar novamente.");
        bytes += info.size;
      }
    }
    if (!entries.some((item) => item.name === key) && (entries.length >= maxEntries || bytes > maxBytes))
      throw new ProxyError("E_PROXY_LIMIT", "limite de cache atingido", "Libere espaço no cache ou aumente os limites.");
    canceled(signal);
    if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a geração", "Tente novamente após terminar a edição.");
    canceled(signal);
    try { await rename(temp, entry); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      try { await checkCache(); } catch (cause) { canceled(signal); throw diskFailure(cause) ?? new ProxyError("E_PROXY_CACHE", "cache concorrente inválido", "Remova o cache indicado: " + entry, cause); }
      if (await identity(source, signal) !== initial) throw new ProxyError("E_PROXY_CHANGED", "fonte mudou durante a geração", "Tente novamente após terminar a edição.");
      canceled(signal);
      return { file, key, route: selected, cached: true };
    }
    return { file, key, route: selected, cached: false };
  } catch (error) {
    canceled(signal);
    if (error instanceof ProxyError || error instanceof EncodePolicyError) throw error;
    throw diskFailure(error) ?? new ProxyError("E_PROXY_IO", "falha ao gerar ou verificar proxy", "Confira os caminhos, permissões e ferramentas de vídeo.", error);
  } finally {
    if (unlock) unlock();
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
