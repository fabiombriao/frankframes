// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, open, rename, stat, lstat, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileSha256, probeVideoWithAudio, resolveChrome } from "@frankframes/engine";
import puppeteer from "puppeteer-core";
import type { VideoOrientation } from "@frankframes/engine";

export type MediaKind = "video" | "audio" | "img";

const KINDS: Record<string, MediaKind> = {
  ".mp4": "video",
  ".m4v": "video",
  ".mov": "video",
  ".webm": "video",
  ".mkv": "video",
  ".mp3": "audio",
  ".wav": "audio",
  ".m4a": "audio",
  ".aac": "audio",
  ".ogg": "audio",
  ".opus": "audio",
  ".flac": "audio",
  ".png": "img",
  ".jpg": "img",
  ".jpeg": "img",
  ".webp": "img",
  ".gif": "img",
  ".svg": "img",
};

/** Teto de upload: um vídeo de câmera longo cabe; um engano de arquivo não enche o disco. */
export const MAX_MEDIA_BYTES = 4 * 1024 ** 3;
/** Imagem não tem duração própria; entra com este valor e o autor ajusta. */
export const IMAGE_SECONDS = 3;
export const ASSETS_DIR = "assets";

export function mediaKind(name: string): MediaKind | undefined {
  return KINDS[extname(name).toLowerCase()];
}

export function supportedExtensions(): string[] {
  return Object.keys(KINDS);
}

/** Nome seguro para disco e para URL: sem acento, sem espaço, sem caminho. */
export function safeMediaName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const ext = extname(base).toLowerCase();
  const stem = base
    .slice(0, base.length - ext.length)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  return `${stem === "" ? "media" : stem}${ext}`;
}

export class MediaUploadError extends Error {
  readonly code: "E_MEDIA_TOO_LARGE" | "E_MEDIA_EMPTY";
  readonly status: number;

  constructor(code: MediaUploadError["code"], status: number, message: string) {
    super(message);
    this.name = "MediaUploadError";
    this.code = code;
    this.status = status;
  }
}

export interface StoredMedia {
  /** Caminho absoluto no disco. */
  file: string;
  /** Caminho relativo à entrada, como vai no `src`. */
  src: string;
  /** `false` quando um arquivo idêntico já existia e foi reaproveitado. */
  created: boolean;
  sha256: string;
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Grava o corpo em `<entryDir>/assets/` sem carregar tudo na memória. Conteúdo
 * igual a um arquivo já existente reaproveita o arquivo; nome igual com
 * conteúdo diferente ganha sufixo do hash em vez de sobrescrever.
 */
export async function storeMedia(
  body: AsyncIterable<Buffer | string>,
  entryDir: string,
  name: string,
  dirName: string = ASSETS_DIR,
): Promise<StoredMedia> {
  const dir = join(entryDir, dirName);
  await mkdir(dir, { recursive: true });
  const fileName = safeMediaName(name);
  const tmp = join(dir, `.upload-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  const hash = createHash("sha256");
  let size = 0;
  const handle = await open(tmp, "wx");
  try {
    for await (const chunk of body) {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > MAX_MEDIA_BYTES) {
        throw new MediaUploadError("E_MEDIA_TOO_LARGE", 413, `arquivo acima de ${MAX_MEDIA_BYTES / 1024 ** 3} GiB`);
      }
      hash.update(buffer);
      await handle.write(buffer);
    }
  } catch (error) {
    await handle.close();
    await unlink(tmp);
    throw error;
  }
  await handle.close();
  if (size === 0) {
    await unlink(tmp);
    throw new MediaUploadError("E_MEDIA_EMPTY", 400, "arquivo vazio");
  }

  const sha256 = hash.digest("hex");
  const ext = extname(fileName);
  const candidates = [fileName, `${fileName.slice(0, fileName.length - ext.length)}-${sha256.slice(0, 8)}${ext}`];
  for (const candidate of candidates) {
    const target = join(dir, candidate);
    if (!(await exists(target))) {
      await rename(tmp, target);
      return { file: target, src: `${dirName}/${candidate}`, created: true, sha256 };
    }
    if ((await lstat(target)).isSymbolicLink()) { await unlink(tmp); throw new Error("destino de mídia inseguro"); }
    if ((await fileSha256(target)) === sha256) {
      await unlink(tmp);
      return { file: target, src: `${dirName}/${candidate}`, created: false, sha256 };
    }
  }
  await unlink(tmp);
  throw new Error(`não foi possível escolher nome para ${fileName} em ${dir}`);
}

export interface MeasuredMedia {
  /** Segundos; imagem usa `IMAGE_SECONDS`. */
  duration: number;
  /** Só vídeo: rotação e dimensões de exibição (EDT-86), as mesmas que o render usa. */
  orientation?: VideoOrientation;
  /** Duração da primeira faixa de áudio embutida, quando informada pela mídia. */
  audioDuration?: number;
}

/**
 * Valida imagens no Chromium isolado e mede áudio e vídeo com o ffprobe. Vídeo devolve também a orientação de exibição; rotação que o preview e o
 * render não aplicariam igual sobe como `MediaRotationError` (`E_MEDIA_ROTATION`), e o import deve recusar o arquivo.
 */
// Serializa os Chromiums: cada validação fecha seu processo, inclusive ao cancelar.
let imageQueue: Promise<void> = Promise.resolve();

export async function measureMedia(ffprobe: string, file: string, kind: MediaKind, signal?: AbortSignal): Promise<MeasuredMedia> {
  if (kind === "img") {
    const previous = imageQueue;
    let release!: () => void;
    imageQueue = new Promise<void>(resolve => { release = resolve; });
    let acquired = false;
    try {
      if (signal) {
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          previous.then(() => { signal.removeEventListener("abort", abort); resolve(); });
          if (signal.aborted) abort();
        });
      } else await previous;
      acquired = true;
      signal?.throwIfAborted();
      const mime: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
      const type = mime[extname(file).toLowerCase()];
      if (!type) throw new Error("formato de imagem não suportado");
      const handle = await open(file, "r");
      const token = `/${randomUUID()}`;
      const server = createServer((req, res) => {
        if (req.method !== "GET" || req.url !== token) { res.writeHead(404).end(); return; }
        res.writeHead(200, { "Content-Type": type, "Content-Security-Policy": "default-src 'none'", "X-Content-Type-Options": "nosniff" });
        const stream = handle.createReadStream({ autoClose: false, start: 0 });
        stream.on("error", error => res.destroy(error));
        res.on("close", () => stream.destroy());
        stream.pipe(res);
      });
      let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
      const controller = new AbortController();
      const abort = () => controller.abort(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      const timer = setTimeout(() => controller.abort(new Error("tempo esgotado ao validar imagem")), 30_000);
      try {
        await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("servidor de imagem indisponível");
        const url = `http://127.0.0.1:${address.port}${token}`;
        controller.signal.throwIfAborted();
        const chrome = await resolveChrome();
        browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, signal: controller.signal });
        const page = await browser.newPage();
        await page.setRequestInterception(true);
        page.on("request", request => { void (request.url() === url ? request.continue() : request.abort()); });
        await page.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src http://127.0.0.1:${address.port}">`);
        const valid = await page.evaluate(async (src: string) => {
          const img = new Image();
          img.src = src;
          try { await img.decode(); return img.naturalWidth > 0 && img.naturalHeight > 0; }
          catch { return false; }
        }, url);
        controller.signal.throwIfAborted();
        if (!valid) throw new Error("imagem sem quadro decodificável");
        return { duration: IMAGE_SECONDS };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        try { if (browser) await browser.close(); }
        finally {
          server.closeAllConnections();
          await new Promise<void>((resolve, reject) => server.close(error => error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
          await handle.close();
        }
      }
    } finally { if (acquired) release(); else void previous.then(release); }
  }
  if (kind === "audio") {
    const { stdout } = await promisify(execFile)(ffprobe, ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index,duration:format=duration", "-of", "json", "--", file], { signal });
    const result = JSON.parse(stdout) as { streams?: Array<{duration?:string}>; format?: {duration?:string} };
    if (!Array.isArray(result.streams) || result.streams.length === 0) throw new Error("arquivo não contém faixa de áudio; escolha uma fonte de áudio válida");
    const streamDuration = Number(result.streams[0]?.duration);
    const duration = Number(Number.isFinite(streamDuration) && streamDuration > 0 ? result.streams[0]?.duration : result.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("duração da faixa de áudio inválida");
    return { duration };
  }
  const probe = await probeVideoWithAudio(ffprobe, file, signal);
  const { duration, rotation, mirrored, displayWidth, displayHeight } = probe.video;
  return { duration, orientation: { rotation, mirrored, displayWidth, displayHeight }, ...(probe.audioDuration === undefined ? {} : { audioDuration: probe.audioDuration }) };
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

const FILL = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain";

/** Marcação do clip novo; mídia visual ocupa o quadro inteiro. */
export function mediaMarkup(kind: MediaKind, id: string, src: string, start: number, duration: number, offset = 0): string {
  const common = `data-clip-id="${escapeAttribute(id)}" src="${escapeAttribute(src)}" data-start="${start}" data-duration="${duration}"${offset ? ` data-offset="${offset}"` : ""}`;
  if (kind === "audio") return `<audio ${common}></audio>`;
  if (kind === "img") return `<img ${common} alt="" style="${FILL}">`;
  return `<video ${common} style="${FILL}"></video>`;
}

/** Pasta (relativa à entrada) onde o Studio guarda blocos do catálogo copiados (EDT-88). */
export const BLOCKS_DIR = "blocks";
/** Pasta onde o Studio guarda `.html` importados como sub-composição (EDT-88). */
export const COMPOSITIONS_DIR = "compositions";

/** `.html`/`.htm` importado entra como sub-composição, não como mídia. */
export function isSubCompositionFile(name: string): boolean {
  return /\.html?$/i.test(name);
}

/**
 * Host de sub-composição (`data-composition-src`, docs/contract.md §5): ocupa o quadro (posicionado, para a camada
 * `z-index` do §4 valer) e leva a duração própria; o conteúdo vem do arquivo copiado no projeto.
 */
export function subCompositionMarkup(id: string, src: string, start: number, duration: number, track: number): string {
  return `<div data-clip-id="${escapeAttribute(id)}" data-composition-id="${escapeAttribute(id)}" data-composition-src="${escapeAttribute(src)}" data-start="${start}" data-duration="${duration}" data-track="${track}" style="position:absolute;inset:0;overflow:hidden"></div>`;
}
