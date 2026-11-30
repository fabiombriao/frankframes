// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, lstat, mkdir, open, realpath, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { removeOrWarn } from "@frankframes/engine";
import { DEFAULT_DUCK, DELIVERY_LOUDNESS, mixAudio } from "./audio.ts";
import type { AudioClip } from "./audio.ts";
import { timedClips } from "./render.ts";
import type { PreparedComposition } from "./render.ts";

/** Acima disto o preview não baixa o mix (WAV 48 kHz decodificado ≈ 23 MB por minuto no navegador). */
export const PREVIEW_AUDIO_MAX_SECONDS = 20 * 60;

/** O que o preview precisa de uma composição já preparada. */
export type PreviewSource = Pick<PreparedComposition, "composition" | "entryDir" | "seconds">;

/** Código do mix de áudio do preview do Studio (entra no `docs/reference/diagnostics.md`). */
export const PREVIEW_AUDIO_ERROR_CODES = ["E_PREVIEW_AUDIO"] as const;

export class PreviewAudioError extends Error {
  readonly code: (typeof PREVIEW_AUDIO_ERROR_CODES)[number] = "E_PREVIEW_AUDIO";
  readonly hint: string;

  constructor(message: string, hint: string) {
    super(message);
    this.name = "PreviewAudioError";
    this.hint = hint;
  }
}

/** Faixas de áudio da composição, as mesmas para o render e para o preview. */
export function audioClipsFor(prepared: PreviewSource): AudioClip[] {
  const clips: AudioClip[] = [];
  const anySolo = prepared.composition.audioMixer?.some((item) => item.solo === true) === true;
  for (const { clip, start } of timedClips(prepared.composition)) {
    if (clip.mediaSrc === undefined || clip.hasAudio !== true) continue;
    const track = prepared.composition.audioMixer?.find((item) => item.track === clip.track && item.group === (clip.tag === "audio" ? "audio" : "visual"));
    clips.push({
      clipId: clip.id,
      file: resolve(prepared.entryDir, clip.mediaSrc),
      start,
      duration: clip.authoredDuration ?? Math.max(0, prepared.seconds - start),
      offset: clip.offset,
      playbackRate: clip.playbackRate,
      ...(clip.speedCurve ? { speedCurve: clip.speedCurve } : {}),
      ...(clip.preservePitch === false ? { preservePitch: false } : {}),
      ...(clip.reversePlayback ? { reversePlayback: true } : {}),
      volume: (clip.volume ?? 1) * (track?.mute || (anySolo && !track?.solo) ? 0 : (track?.gain ?? 1)),
      ...(clip.audioEq !== undefined ? { audioEq: clip.audioEq } : {}),
      ...(track !== undefined ? { mixerTrack: { gain: track.gain, mute: track.mute } } : {}),
      ...(clip.audioRole !== undefined ? { role: clip.audioRole } : {}),
      ...(clip.keyframes !== undefined ? { keyframes: clip.keyframes } : {}),
      ...(clip.volumeExtensionKeyframes !== undefined ? { volumeExtensionKeyframes: clip.volumeExtensionKeyframes } : {}),
      ...(clip.volumeElapsed !== undefined ? { volumeElapsed: clip.volumeElapsed } : {}),
      ...(clip.volumeWindowStart !== undefined ? { volumeWindowStart: clip.volumeWindowStart, volumeWindowDuration: clip.volumeWindowDuration } : {}),
      ...(clip.fadeIn !== undefined ? { fadeIn: clip.fadeIn } : {}),
      ...(clip.fadeOut !== undefined ? { fadeOut: clip.fadeOut } : {}),
      ...(clip.fadeDuration !== undefined ? { fadeDuration: clip.fadeDuration, fadeElapsed: clip.fadeElapsed } : {}),
      ...(clip.fadeSourcePadding ? { fadeSourcePadding: true } : {}),
    });
  }
  return clips;
}

export interface FileStat {
  size: number;
  mtimeMs: number;
}

/** Chave do mix: só o que entra no grafo. Editar texto ou layout não a muda. */
export function previewAudioKey(clips: AudioClip[], totalSeconds: number, stats: Record<string, FileStat>, normalization = true, eqHelperDigest?: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ v: 7, clips, totalSeconds, stats, duck: DEFAULT_DUCK, loudness: normalization ? DELIVERY_LOUDNESS : false, ...(eqHelperDigest ? { eqHelperDigest } : {}) }))
    .digest("hex");
}

async function helperDigest(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

// Pedidos da mesma chave esperam o primeiro publicar; cancelamento não libera os demais antes dele.
const cacheTurns = new Map<string, Promise<void>>();
async function audioCacheTurn(file: string, signal?: AbortSignal): Promise<() => void> {
  const previous = cacheTurns.get(file) ?? Promise.resolve();
  const gate = Promise.withResolvers<void>();
  const tail = previous.then(() => gate.promise);
  cacheTurns.set(file, tail);
  void tail.then(() => { if (cacheTurns.get(file) === tail) cacheTurns.delete(file); });
  try {
    await new Promise<void>((done, reject) => {
      const abort = () => { signal?.removeEventListener("abort", abort); reject(signal?.reason); };
      signal?.addEventListener("abort", abort, { once: true });
      previous.then(() => { signal?.removeEventListener("abort", abort); done(); });
      if (signal?.aborted) abort();
    });
    signal?.throwIfAborted();
    return () => gate.resolve();
  } catch (error) { gate.resolve(); throw error; }
}

export interface PreviewAudioOptions {
  prepared: PreviewSource;
  ffmpeg: string;
  /** Normalmente `assetPath("cache", "preview-audio")`. */
  cacheDir: string;
  signal?: AbortSignal;
  /** Substitui o mixer em testes de concorrência. */
  mixImpl?: typeof mixAudio;
}

export interface PreviewAudioMix {
  key: string;
  file: string;
  /** `true` quando o WAV já existia (nenhum FFmpeg rodou). */
  cached: boolean;
  warnings: string[];
}

/** Composição longa demais: sem mix, com o motivo para a barra do preview. */
export interface PreviewAudioDisabled {
  disabled: string;
}

async function statOrNull(file: string): Promise<FileStat | null> {
  try {
    const info = await stat(file);
    return { size: info.size, mtimeMs: info.mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Só arquivos WAV regulares e completos podem ser reutilizados. */
async function validCache(file: string): Promise<boolean> {
  let info;
  try { info = await lstat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  if (!info.isFile() || info.size < 44) throw new Error(`cache de áudio inválido: ${file}`);
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, 12, 0);
    if (bytesRead !== 12 || header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WAVE" || header.readUInt32LE(4) + 8 !== info.size) {
      throw new Error(`cache de áudio inválido: ${file}`);
    }
  } finally { await handle.close(); }
  return true;
}

// Metadados dentro do próprio RIFF: o link publica WAV e avisos atomicamente.
async function storeWarnings(file: string, warnings: string[]): Promise<void> {
  const payload = Buffer.from(JSON.stringify(warnings), "utf8");
  if (payload.length > 1024 * 1024) throw new Error("avisos do preview excedem 1 MiB");
  const handle = await open(file, "r+");
  try {
    const info = await handle.stat();
    const chunk = Buffer.alloc(8 + payload.length + (payload.length % 2));
    chunk.write("FFWN", 0, "ascii"); chunk.writeUInt32LE(payload.length, 4); payload.copy(chunk, 8);
    if (info.size + chunk.length - 8 > 0xffffffff) throw new Error("cache WAV excede limite RIFF");
    if ((await handle.write(chunk, 0, chunk.length, info.size)).bytesWritten !== chunk.length) throw new Error("escrita incompleta dos avisos do preview");
    const size = Buffer.alloc(4); size.writeUInt32LE(info.size + chunk.length - 8);
    await handle.write(size, 0, 4, 4);
  } finally { await handle.close(); }
}

async function readWarnings(file: string): Promise<string[]> {
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    let offset = 12;
    const header = Buffer.alloc(8);
    while (offset + 8 <= info.size) {
      if ((await handle.read(header, 0, 8, offset)).bytesRead !== 8) break;
      const length = header.readUInt32LE(4), next = offset + 8 + length + (length % 2);
      if (next > info.size) throw new Error(`cache de áudio inválido: ${file}`);
      if (header.toString("ascii", 0, 4) === "FFWN") {
        if (length > 1024 * 1024) throw new Error(`avisos do cache inválidos: ${file}`);
        const data = Buffer.alloc(length);
        if ((await handle.read(data, 0, length, offset + 8)).bytesRead !== length) throw new Error(`avisos do cache incompletos: ${file}`);
        const parsed: unknown = JSON.parse(data.toString("utf8"));
        if (!Array.isArray(parsed) || !parsed.every(value => typeof value === "string")) throw new Error(`avisos do cache inválidos: ${file}`);
        return parsed;
      }
      offset = next;
    }
    throw new Error(`avisos ausentes no cache de áudio: ${file}`);
  } finally { await handle.close(); }
}

/**
 * Mixa o áudio da composição em WAV com o mesmo grafo do render e guarda em cache por chave.
 * `null` quando não há faixa de áudio. Falha com `PreviewAudioError`, nunca em silêncio.
 */
export async function renderPreviewAudio(
  options: PreviewAudioOptions,
): Promise<PreviewAudioMix | PreviewAudioDisabled | null> {
  const clips = audioClipsFor(options.prepared);
  if (clips.length === 0) return null;
  if (options.prepared.seconds > PREVIEW_AUDIO_MAX_SECONDS) {
    return { disabled: "áudio do preview desligado acima de 20 min" };
  }

  const stats: Record<string, FileStat> = {};
  for (const clip of clips) {
    if (stats[clip.file] !== undefined) continue;
    let info: FileStat | null;
    try {
      info = await statOrNull(clip.file);
    } catch (error) {
      throw new PreviewAudioError(
        `não foi possível ler ${relative(options.prepared.entryDir, clip.file)}: ${(error as Error).message}`,
        "confira as permissões do arquivo",
      );
    }
    if (info === null) {
      throw new PreviewAudioError(
        `arquivo de áudio não encontrado: ${relative(options.prepared.entryDir, clip.file)} (clip "${clip.clipId}")`,
        "confira o src do clip e se o arquivo existe ao lado da composição",
      );
    }
    stats[clip.file] = info;
  }

  let eqHelper: string | undefined, eqHash: string | undefined;
  if (clips.some(clip => clip.audioEq?.some(value => value !== 0))) {
    try {
      const configured = process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
      if (!configured) throw new Error("helper CUDA não configurado");
      eqHelper = await realpath(resolve(configured));
      eqHash = await helperDigest(eqHelper, options.signal);
    } catch (error) {
      if (options.signal?.aborted) throw new PreviewAudioError("mix cancelado", "o preview foi recarregado antes do mix terminar");
      throw new PreviewAudioError(`EQ CUDA indisponível: ${(error as Error).message}`, "configure FRANKFRAMES_AUDIO_EQ_CUDA com o helper CUDA instalado");
    }
  }
  const key = previewAudioKey(clips, options.prepared.seconds, stats, options.prepared.composition.audioNormalization !== false, eqHash);
  const file = join(options.cacheDir, `${key}.wav`);
  await mkdir(options.cacheDir, { recursive: true });
  if (options.signal?.aborted) throw new PreviewAudioError("mix cancelado", "o preview foi recarregado antes do mix terminar");
  let release: () => void;
  try { release = await audioCacheTurn(file, options.signal); }
  catch (error) {
    if (options.signal?.aborted) throw new PreviewAudioError("mix cancelado", "o preview foi recarregado antes do mix terminar");
    throw error;
  }
  try {
    try {
      if (eqHelper && await helperDigest(eqHelper, options.signal) !== eqHash) throw new PreviewAudioError("helper CUDA mudou durante o mix", "atualize o preview");
    } catch (error) {
      if (options.signal?.aborted) throw new PreviewAudioError("mix cancelado", "o preview foi recarregado antes do mix terminar");
      throw error;
    }
    for (const [path, before] of Object.entries(stats)) {
      const after = await statOrNull(path);
      if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new PreviewAudioError("mídia mudou durante o mix", "atualize o preview");
    }
    const cached = await validCache(file);
    if (options.signal?.aborted) throw new PreviewAudioError("mix cancelado", "o preview foi recarregado antes do mix terminar");
    if (cached) return { key, file, cached: true, warnings: await readWarnings(file) };

    // Arquivo temporário por chamada: processos distintos não se pisam.
    const partial = join(options.cacheDir, `${key}.tmp-${process.pid}-${randomUUID().slice(0, 8)}.wav`);
    try {
      const mixed = await (options.mixImpl ?? mixAudio)({
        ffmpeg: options.ffmpeg,
        clips,
        totalSeconds: options.prepared.seconds,
        outPath: partial,
        format: "wav",
        ...(eqHelper ? { cudaEqHelper: eqHelper } : {}),
        ...(options.prepared.composition.audioNormalization === false ? { loudness: false as const } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });
      if (options.signal?.aborted) throw new Error("mix cancelado");
      if (eqHelper && await helperDigest(eqHelper, options.signal) !== eqHash) throw new Error("helper CUDA mudou durante o mix");
      await validCache(partial);
      await storeWarnings(partial, mixed.warnings);
      try {
        // Link no mesmo volume publica integralmente sem substituir um WAV aberto.
        await link(partial, file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await validCache(file))) throw error;
      }
      await removeOrWarn(partial, { recursive: false, missingOk: true });
      return { key, file, cached: false, warnings: await readWarnings(file) };
    } catch (error) {
      // missingOk: o mix pode ter falhado antes de criar o arquivo (ENOENT esperado).
      await removeOrWarn(partial, { recursive: false, missingOk: true });
      if (error instanceof PreviewAudioError) throw error;
      const cancelled = options.signal?.aborted === true;
      const stderr = String((error as { stderr?: string }).stderr ?? "").trim();
      const reason = cancelled ? "mix cancelado" : (stderr.split("\n").at(-1) || (error as Error).message);
      throw new PreviewAudioError(
        `falha ao mixar o áudio do preview: ${reason}`,
        cancelled ? "o preview foi recarregado antes do mix terminar" : "rode `frankframes doctor` e confira se os arquivos de áudio abrem num player",
      );
    }
  } finally { release(); }
}
