// FrankFrames — proprietário. Ver LICENSE na raiz.
import { spawn } from "node:child_process";
import { hasShaderFailure } from "@frankframes/engine";
import { closeSync, openSync, writeSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { Fps } from "@frankframes/contract";
import type { Preset } from "@frankframes/encode";
import { assetPath, startServer } from "@frankframes/engine";
import type { LayeredMediaManifest, Viewport } from "@frankframes/engine";
import { inspectFrame, LayeredError } from "./layered-capture.ts";
import type { PageFrame } from "./layered-capture.ts";
import { writeCefRenderPlan } from "./layered-encode.ts";
import type { LayeredSource } from "./layered-encode.ts";
import type { OutputColorProfile } from "./layered-vram.ts";

function writeTrace(fd: number, text: string): void {
  const data = Buffer.from(text, "utf8");
  for (let offset = 0; offset < data.length;) {
    const written = writeSync(fd, data, offset, data.length - offset);
    if (written <= 0) throw new Error("não foi possível gravar o trace CEF");
    offset += written;
  }
}

export class CefTerminationError extends Error {
  readonly code = "E_CEF_TERMINATION";
  readonly workDir?: string;
  constructor(message: string, workDir?: string) { super(message); this.workDir = workDir; }
}

export function requireCefTermination(code: number | null, stderr: string, forced: boolean, cwd: string, interrupted = false): void {
  if (forced || code === null || code === 125 || (!stderr.split(/\r?\n/).includes("FF_CEF_JOB_TERMINATED_V1") && (code !== 0 || interrupted))) {
    throw new CefTerminationError(`encerramento CEF não confirmado; temporários preservados em ${cwd}; código ${code}; ${stderr.slice(-4000)}`);
  }
}

export function runCef(executable: string, args: string[], cwd: string, timeout: number, signal?: AbortSignal, onLine?: (line: string) => void, streaming = false, traceFd?: number): Promise<{ stdout: string; stderr: string }> {
  signal?.throwIfAborted();
  return new Promise((resolvePromise, reject) => {
    const supervisor = resolve(dirname(executable), "ff-cef-supervisor.exe");
    const child = spawn(supervisor, [executable, ...args], { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false;
    let pending = "", stdoutSize = 0, outputLimit = false;
    const limit = 64 << 20;
    let callbackFailure: { error: unknown } | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let forced = false;
    let interrupted = false;
    const cancel = () => {
      interrupted = true;
      child.stdin.end();
      watchdog ??= setTimeout(() => {
        forced = true;
        child.kill(); child.unref();
        child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        reject(new CefTerminationError(`prazo de encerramento CEF esgotado; temporários preservados em ${cwd}; ${stderr.slice(-4000)}`));
      }, 12000);
    };
    const timer = setTimeout(() => { timedOut = true; cancel(); }, timeout);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    child.stdout.setEncoding("utf8").on("data", (data: string) => {
      if (!streaming) stdout += data;
      stdoutSize += data.length;
      if (traceFd !== undefined) {
        try { writeTrace(traceFd, data); } catch (error) { callbackFailure = { error }; cancel(); return; }
      }
      pending += data;
      if ((!streaming && stdoutSize > limit) || pending.length > limit && !pending.includes("\n")) { outputLimit = true; cancel(); return; }
      let end: number;
      while ((end = pending.indexOf("\n")) !== -1) {
        if (end > limit) { outputLimit = true; cancel(); return; }
        const line = pending.slice(0, end).replace(/\r$/, "");
        pending = pending.slice(end + 1);
        if (!interrupted) {
          try { onLine?.(line); } catch (error) { callbackFailure = { error }; cancel(); }
        }
      }
      if (pending.length > limit) { outputLimit = true; cancel(); }
    });
    child.stderr.setEncoding("utf8").on("data", (data: string) => { stderr += data; if (stderr.length > 64 << 20) cancel(); });
    child.stdin.on("error", () => { /* O supervisor já encerrou o pipe. */ });
    let spawnError: Error | undefined;
    child.on("error", (error) => { spawnError = error; });
    child.on("close", (code) => {
      clearTimeout(timer); clearTimeout(watchdog); signal?.removeEventListener("abort", cancel);
      if (spawnError) return reject(spawnError);
      try { requireCefTermination(code, stderr, forced, cwd, interrupted || !!signal?.aborted || timedOut); } catch (error) { return reject(error); }
      if (signal?.aborted) return reject(signal.reason);
      if (callbackFailure) return reject(Object.assign(new Error("callback de progresso CEF falhou", { cause: callbackFailure.error }), { stdout, stderr }));
      if (timedOut || outputLimit || code !== 0 || stdout.length > 64 << 20 || stderr.length > 64 << 20) {
        return reject(Object.assign(new Error(timedOut ? "supervisor CEF excedeu o prazo" : `supervisor CEF terminou com código ${code}`), { code, stdout, stderr }));
      }
      if (hasShaderFailure(stderr)) {
        return reject(Object.assign(new Error("shader Vulkan falhou durante a exportação CEF"), { stdout, stderr }));
      }
      resolvePromise({ stdout, stderr });
    });
  });
}
export const CEF_FRAME_LIMIT = 16_384;
export const CEF_RGB24_FRAME_LIMIT = 16_777_215;

async function cefCapabilities(executable: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const { stdout } = await runCef(executable, ["--ff-capabilities"], dirname(executable), 15_000, signal);
    return stdout.split(/\r?\n/);
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as { code?: unknown }).code === 2) return [];
    throw error;
  }
}

export async function cefFrameLimit(executable: string, signal?: AbortSignal): Promise<number> {
  return (await cefCapabilities(executable, signal)).includes("FF_CEF_MARKER_RGB24_V1") ? CEF_RGB24_FRAME_LIMIT : CEF_FRAME_LIMIT;
}

export async function cefSupportsHtmlOnly(executable: string, signal?: AbortSignal): Promise<boolean> {
  return (await cefCapabilities(executable, signal)).includes("FF_CEF_HTML_ONLY_V1");
}
export async function cefSupportsIsolatedRoot(executable: string, signal?: AbortSignal): Promise<boolean> {
  return (await cefCapabilities(executable, signal)).includes("FF_CEF_ISOLATED_ROOT_V1");
}
const wrapperName = "__ff_cef_render.html";

export function requireCefStartFrame(output: string, startFrame: number): void {
  if (startFrame !== 0 && !output.split(/\r?\n/).includes(`frame-inicial=${startFrame}`)) {
    throw new Error("helper CEF não confirmou o quadro inicial; atualize ou reconstrua o helper CEF antes de exportar este intervalo");
  }
}

export class CefInstallationError extends Error {}

export async function resolveCefExecutable(): Promise<string | undefined> {
  if (process.platform !== "win32" || process.arch !== "x64") return undefined;
  const fromEnv = process.env.FRANKFRAMES_CEF_EXE;
  const path = fromEnv ? resolve(fromEnv) : assetPath("cef", "win64", "ff-cef-probe.exe");
  try {
    if ((await stat(path)).isFile()) {
      const supervisor = resolve(dirname(path), "ff-cef-supervisor.exe");
      try {
        if (!(await stat(supervisor)).isFile()) throw new CefInstallationError(`ff-cef-supervisor.exe não é arquivo: ${supervisor}; reconstrua e reinstale o helper CEF`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new CefInstallationError(`ff-cef-supervisor.exe ausente em ${supervisor}; reconstrua e reinstale o helper CEF`);
        throw error;
      }
      return path;
    }
    if (!fromEnv) return undefined;
    throw new CefInstallationError("o executável CEF indicado não é um arquivo; reconstrua e reinstale o helper CEF");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      if (!fromEnv) return undefined;
      throw new CefInstallationError(`executável CEF ausente em ${path}; reconstrua e reinstale o helper CEF`);
    }
    throw error;
  }
}

interface CefOptions {
  executable: string;
  ffmpeg: string;
  ffprobe: string;
  entry: string;
  entryDir: string;
  html: string;
  sparse: boolean;
  manifest?: LayeredMediaManifest;
  sources: LayeredSource[];
  viewport: Viewport;
  fps: Fps;
  total: number;
  startFrame: number;
  videoClock?: { fps: Fps; sourceStartSeconds: number };
  directory: string;
  outPath: string;
  preset: Preset;
  targetVideoBitrate?: number;
  outputSize?: Viewport;
  outputColorProfile?: OutputColorProfile;
  warnings: string[];
  signal?: AbortSignal;
  onEncode?: () => void;
  onMatte?: (clipId: string) => void;
  onFrames?: (phase: "scan" | "encode", count: number) => void;
  onSummary?: (message: string) => void;
}

export interface CefStatistics {
  frames: number;
  textures: number;
  software: number;
  seconds: number;
}

export function cefStatistics(output: string, expected: number): CefStatistics {
  const status = /^frames=(\d+) texturas=(\d+) software=(\d+) segundos=(\d+(?:\.\d+)?)\r?$/m.exec(output);
  if (!status) throw new Error("CEF terminou sem resumo de captura");
  const [, count, textures, software, seconds] = status;
  const result = { frames: Number(count), textures: Number(textures), software: Number(software), seconds: Number(seconds) };
  if (result.frames !== expected || result.software !== 0 || !output.includes(`MP4 Vulkan frames=${expected}\n`)) {
    throw new Error(`CEF não entregou o MP4 integral em Vulkan: ${status[0]}`);
  }
  return result;
}

export function cefMetadataReader(expected: number): { frames: PageFrame[]; line: (line: string) => void; finish: () => PageFrame[] } {
  const frames: PageFrame[] = [];
  return {
    frames,
    line(line) {
      if (!line.startsWith("meta ")) return;
      const index = frames.length;
      const marker = `meta ${index} `;
      if (index >= expected || !line.startsWith(marker)) throw new Error(`CEF entregou metadados fora de ordem no frame ${index}`);
      const state = JSON.parse(line.slice(marker.length)) as PageFrame;
      if (!state.video?.clipId || !Array.isArray(state.glass)) throw new Error(`CEF entregou uma cena inválida no frame ${index}`);
      frames.push(state);
    },
    finish() {
      if (frames.length !== expected) throw new Error(`CEF inspecionou ${frames.length} de ${expected} frames`);
      return frames;
    },
  };
}

export function cefProgressLines(phase: "scan" | "encode", total: number, report?: (phase: "scan" | "encode", count: number) => void): (line: string) => void {
  let confirmed = 0;
  return (line) => {
    const match = phase === "scan" ? /^meta (\d+) /.exec(line) : /^encode-frame=(\d+)$/.exec(line);
    if (!match) return;
    const count = Number(match[1]) + (phase === "scan" ? 1 : 0);
    if (count > total || (phase === "scan" ? count !== confirmed + 1 : count <= confirmed)) return;
    confirmed = count;
    report?.(phase, count);
  };
}

export async function renderCefLayers(options: CefOptions): Promise<CefStatistics> {
  if (options.total > CEF_FRAME_LIMIT) {
    const limit = await cefFrameLimit(options.executable, options.signal);
    if (options.total > limit) throw new LayeredError(`CEF suporta até ${limit} frames por composição; atualize o helper se necessário`);
  }
  const { viewport, fps, total, signal } = options;
  const htmlOnly = options.sources.length === 0;
  const experimentalSettle = process.env.FRANKFRAMES_CEF_SETTLE_FRAMES;
  const settleFrames = !htmlOnly && options.sparse && (experimentalSettle === "0" || experimentalSettle === "1")
    ? Number(experimentalSettle) : 2;
  const deferSettle = !htmlOnly && options.sparse && settleFrames === 2 && process.env.FRANKFRAMES_CEF_DEFER_SETTLE === "1";
  if (deferSettle && !(await cefCapabilities(options.executable, signal)).includes("FF_CEF_DEFER_SETTLE_V1"))
    throw new LayeredError("atualize o helper CEF para usar a espera experimental condicionada");
  const entryName = basename(options.entry);
  const inspect = htmlOnly
    ? `<script>window.__ffCefProbeInspect = () => document.querySelector("video, iframe, object, embed")
      ? { error: "vídeo ou mídia incorporada fora da timeline" } : {};</script>`
    : `<script>window.__ffCefProbeInspect = () => (${inspectFrame.toString()})(${options.sparse}, true);</script>`;
  // O helper usa o FPS do MP4. O adaptador aplica a fase da seleção só aos seeks
  // do helper, sem alterar __ff na página ou a API dos scripts autorais.
  const sourceStartSeconds = options.videoClock?.sourceStartSeconds ?? 0;
  const clockAdapter = sourceStartSeconds === 0 ? "" : `<script>
    let composition;
    Object.defineProperty(window, "__ffProbeComposition", {
      set(page) { composition = page; },
      get() {
        return {
          __ff: {
            get ready() { return composition.__ff.ready; },
            seek(ms) { return composition.__ff.seek(ms + ${sourceStartSeconds * 1000}); },
            settle(singleFrame) { return composition.__ff.settle(singleFrame); }
          },
          __ffCefProbeInspect() { return composition.__ffCefProbeInspect(); }
        };
      }
    });
  </script>`;
  const page = htmlOnly
    ? options.html.replace(/<head\b[^>]*>/i, opening => opening + `<meta http-equiv="Content-Security-Policy" content="media-src 'none'; frame-src 'none'; object-src 'none'">`)
    : options.html;
  const html = page.replace("</head>", () => inspect + "</head>");
  const virtualPath = resolve(options.entryDir, wrapperName);
  let background: string | undefined;
  let baseBackgroundLayers: string[] | undefined;
  let baseImages: Array<{index:number;url:string}> = [];
  const server = await startServer(options.entryDir, {
    page: { path: entryName, html },
    ...(options.manifest === undefined ? {} : { manifest: options.manifest }),
    readFile: (path) => {
      if (path !== virtualPath) return readFile(path);
      const escapeStyle = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
      const style = background === undefined ? undefined : baseBackgroundLayers ? "background:white" : escapeStyle(background);
      const layers = baseBackgroundLayers?.map((layer,index)=>`<div data-ff-bg-layer="${index}" style="position:absolute;inset:0;${escapeStyle(layer)}"></div>`).join("") ?? "";
      const imageData = JSON.stringify(baseImages).replaceAll("<", "\\u003c");
      const ready = baseImages.length ? `<script>
window.__ffCefBackgroundReady=Promise.all(${imageData}.map(async ({index,url})=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try {
    const response=await fetch(url,{signal:controller.signal,cache:'no-store'});
    if(!response.ok || !response.body) throw new Error('imagem de fundo indisponível');
    const reader=response.body.getReader(),chunks=[];let size=0;
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>25165824){await reader.cancel();throw new Error('imagem de fundo grande demais');}chunks.push(value);}
    if(size<3)throw new Error('imagem de fundo vazia');
    const path=new URL(url).pathname,png=/\.png$/i.test(path),webp=/\.webp$/i.test(path),blob=new Blob(chunks,{type:png?'image/png':webp?'image/webp':'image/jpeg'}),head=new Uint8Array(await blob.slice(0,12).arrayBuffer());
    if(png){
      if(head.length<8 || ![137,80,78,71,13,10,26,10].every((v,i)=>head[i]===v))throw new Error('imagem de fundo não é PNG válido');
      let pos=8,count=0,ended=false;
      while(pos+12<=size && ++count<=100000){
        const chunk=new Uint8Array(await blob.slice(pos,pos+8).arrayBuffer()),length=new DataView(chunk.buffer).getUint32(0),type=String.fromCharCode(...chunk.slice(4));
        if(length>size-pos-12 || (count===1 && (type!=='IHDR' || length!==13)))throw new Error('estrutura PNG inválida');
        if(['acTL','fcTL','fdAT'].includes(type))throw new Error('imagem PNG animada não suportada');
        pos+=length+12;if(type==='IEND'){if(length!==0 || pos!==size)throw new Error('estrutura PNG inválida');ended=true;break;}
      }
      if(!ended)throw new Error('estrutura PNG inválida');
    }else if(webp){
      if(head.length!==12 || String.fromCharCode(...head.slice(0,4))!=='RIFF' || String.fromCharCode(...head.slice(8,12))!=='WEBP' || new DataView(head.buffer).getUint32(4,true)!==size-8)throw new Error('imagem de fundo não é WebP válido');
      let pos=12,count=0;
      while(pos+8<=size && ++count<=100000){
        const chunk=new Uint8Array(await blob.slice(pos,pos+9).arrayBuffer()),type=String.fromCharCode(...chunk.slice(0,4)),length=new DataView(chunk.buffer).getUint32(4,true),padded=length+(length%2);
        if(padded>size-pos-8)throw new Error('estrutura WebP inválida');
        if(type==='ANIM' || type==='ANMF' || (type==='VP8X' && length>=1 && (chunk[8]&2)!==0))throw new Error('imagem WebP animada não suportada');
        pos+=8+padded;
      }
      if(pos!==size || count>100000)throw new Error('estrutura WebP inválida');
    }else if(head[0]!==255 || head[1]!==216 || head[2]!==255) throw new Error('imagem de fundo não é JPEG válido');
    const objectUrl=URL.createObjectURL(blob);
    const image=new Image();image.src=objectUrl;await image.decode();
    const layer=document.querySelector('[data-ff-bg-layer="'+index+'"]');if(!layer)throw new Error('camada de fundo ausente');
    layer.style.backgroundImage='url("'+objectUrl+'")';
  } finally {clearTimeout(timer);}
}));// ignora-erro: a rejeição da prontidão do fundo chega por __ffCefBackgroundReady ao capturador
window.__ffCefBackgroundReady.catch(()=>{});
</script>` : "";
      return Promise.resolve(Buffer.from(`<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;overflow:hidden;background:transparent}iframe{display:block;border:0${htmlOnly ? ";background:white" : ""}}</style>
${settleFrames === 2 ? "" : `<script>window.__ffCefSettleFrames=${settleFrames};</script>`}
${deferSettle ? "<script>window.__ffCefDeferSettle=true;</script>" : ""}
${clockAdapter}
${style === undefined ? "" : `<div id="ff-cef-background" style="position:fixed;left:0;top:0;width:${viewport.width}px;height:${viewport.height}px;${style}">${layers}</div>`}
${ready}
<iframe id="composition" src="/${encodeURIComponent(entryName)}" width="${viewport.width}" height="${viewport.height}"${style === undefined ? "" : ' style="visibility:hidden"'}></iframe>`));
    },
  });
  const profiles: string[] = [];
  const execute = async (mode: string, name: string, metadata?: ReturnType<typeof cefMetadataReader>): Promise<string> => {
    const progress = cefProgressLines(mode === "--scan" ? "scan" : "encode", total, options.onFrames);
    let startConfirmed = options.startFrame === 0;
    const onLine = (line: string) => {
      if (line === `frame-inicial=${options.startFrame}`) startConfirmed = true;
      if (line.startsWith("perfil-cef ")) profiles.push(line);
      metadata?.line(line);
      progress(line);
    };
    const url = new URL(wrapperName, server.url);
    const args = [url.href, viewport.width, viewport.height, total, fps.num, fps.den, mode, ...(options.startFrame === 0 ? [] : [options.startFrame])].map(String);
    let traceFd: number | undefined;
    try {
      if (process.env.FRANKFRAMES_CEF_TRACE) traceFd = openSync(resolve(options.directory, `cef-${mode.replace(/^--/, "")}.log`), "w");
      const { stdout, stderr } = await runCef(options.executable, args, options.directory, Math.max(60_000, total * 300), signal, onLine, !!metadata, traceFd);
      if (!startConfirmed) requireCefStartFrame("", options.startFrame);
      if (traceFd !== undefined) writeTrace(traceFd, "\n" + stderr);
      return stdout.replaceAll("\r\n", "\n");
    } catch (cause) {
      if (cause instanceof CefTerminationError) throw cause;
      signal?.throwIfAborted();
      const error = cause as Error & { stderr?: string; stdout?: string; code?: number; signal?: string };
      const tail = [error.stdout?.trim().split(/\r?\n/).at(-1), error.stderr?.trim().split(/\r?\n/).slice(-10).join("\n")]
        .filter(Boolean).join("\n");
      throw new Error(`CEF ${name} encerrou com ${error.signal ?? error.code ?? error.message}${tail === "" ? "" : `\n${tail}`}`, { cause });
    } finally { if (traceFd !== undefined) closeSync(traceFd); }
  };
  try {
    let frames: PageFrame[] = [];
    if (!htmlOnly) {
      const metadata = cefMetadataReader(total);
      await execute("--scan", "na inspeção da cena", metadata);
      frames = metadata.finish();
    }
    const foregroundBackground = frames[0]?.background;
    if (frames.some((frame) => frame.background !== foregroundBackground)) throw new LayeredError("o gradiente de fundo precisa ser estático");
    const baseBackground = frames.find(frame => frame.baseBackground !== undefined)?.baseBackground;
    if (baseBackground !== undefined && (foregroundBackground !== undefined || frames.some(frame => frame.baseBackground !== undefined && frame.baseBackground !== baseBackground)))
      throw new LayeredError("o gradiente atrás do vídeo precisa ser estático e não pode compartilhar a textura com outro fundo");
    if (baseBackground !== undefined) {
      const layers: unknown = JSON.parse(baseBackground);
      if (!Array.isArray(layers) || layers.length === 0 || layers.length > 3 || layers.some(layer => typeof layer !== "string")) throw new LayeredError("camadas de fundo inválidas");
      baseBackgroundLayers = layers;
      const images = frames.find(frame => frame.baseImages?.length)?.baseImages ?? [];
      if (frames.some(frame => frame.baseImages?.length && JSON.stringify(frame.baseImages) !== JSON.stringify(images))) throw new LayeredError("imagens de fundo mudaram durante a captura");
      if (images.some(image => !Number.isSafeInteger(image.index) || image.index < 0 || image.index >= layers.length || (()=>{try { const url=new URL(image.url);return url.origin!==new URL(server.url).origin || !/\.(?:jpe?g|png|webp)$/i.test(url.pathname); } catch { return true; }})()) || new Set(images.map(image=>image.index)).size!==images.length) throw new LayeredError("imagem de fundo inválida ou fora do projeto");
      if (images.length && !(await cefCapabilities(options.executable, signal)).includes("FF_CEF_BACKGROUND_READY_V1")) throw new LayeredError("atualize o helper CEF para validar imagens de fundo");
      baseImages = images;
    }
    background = baseBackground ?? foregroundBackground;
    await writeCefRenderPlan({
      ffmpeg: options.ffmpeg,
      ffprobe: options.ffprobe,
      onMatte: options.onMatte,
      capture: { frames, hashes: new Map(), rgbFrames: new Set(), background: background !== undefined },
      sources: options.sources, viewport, fps, directory: options.directory, outPath: options.outPath,
      startFrame: options.startFrame, codec: "av1", preset: options.preset, warnings: options.warnings, ...(signal === undefined ? {} : { signal }),
      ...(options.videoClock === undefined ? {} : { videoClock: options.videoClock }),
      ...(options.targetVideoBitrate === undefined ? {} : { targetVideoBitrate: options.targetVideoBitrate }),
      ...(options.outputSize === undefined ? {} : { outputSize: options.outputSize }),
      ...(options.outputColorProfile === undefined ? {} : { outputColorProfile: options.outputColorProfile }),
    });
    options.onEncode?.();
    const output = await execute("cef.plan", "na composição e encode Vulkan");
    const status = cefStatistics(output, total);
    if (background !== undefined && !output.includes("fundo HTML Vulkan=1\n")) throw new Error("CEF não entregou o gradiente em Vulkan");
    for (const profile of profiles) options.onSummary?.(profile);
    options.onSummary?.(`CEF em VRAM: ${status.frames} frames, ${status.textures} texturas, ${status.software} software, ${status.seconds.toFixed(3)} s`);
    return status;
  } finally {
    await server.close();
  }
}
