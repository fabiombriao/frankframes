// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { cleanupWarning, warnCleanup } from "@frankframes/engine";
import { sourceTimeAt } from "@frankframes/contract";
import type { SpeedCurve } from "@frankframes/contract";
import { atempoChain, renderSpeedAudio } from "./audio-speed.ts";
import { experimentalCudaEqContiguousClips, experimentalCudaEqMedia } from "./audio-eq-media.ts";
import { resolveCudaEqHelper } from "./audio-eq-helper.ts";
import { resolveFfmpeg } from "./ffmpeg.ts";

const run = promisify(execFile);

const MIN_RATE = 0.1;
const MAX_RATE = 10;

export interface AudioClip {
  clipId: string;
  /** Caminho absoluto da fonte (wav/mp3/mp4). */
  file: string;
  /** Posição na timeline, em segundos. */
  start: number;
  /** Duração na timeline, em segundos. */
  duration: number;
  /** Quanto cortar do início da fonte, em segundos. */
  offset: number;
  /** 0.1 a 10; fora disso, clampar e registrar warning. */
  playbackRate: number;
  speedCurve?: SpeedCurve;
  preservePitch?: boolean;
  reversePlayback?: true;
  /** Ganho linear, 1 = 0 dB. */
  volume: number;
  /** Ganhos de graves, médios e agudos em dB; processamento experimental CUDA. */
  audioEq?: readonly [number, number, number];
  fadeIn?: number;
  fadeOut?: number;
  fadeElapsed?: number;
  fadeDuration?: number;
  fadeSourcePadding?: true;
  /** Configuração autoral da faixa, também identifica o cache do preview. */
  mixerTrack?: { gain: number; mute: boolean };
  /** Tempo decorrido da automação de volume. */
  volumeElapsed?: number;
  volumeWindowStart?: number;
  volumeWindowDuration?: number;
  /** Automação de volume: pontos em segundos e ganho linear. */
  keyframes?: Array<{ time: number; volume: number }>;
  volumeExtensionKeyframes?: Array<{ time: number; volume: number }>;
  /** Papel no mix: música abaixa sob voz. */
  role?: "voice" | "music" | "sfx";
}

export interface DuckOptions {
  /** Quanto a música abaixa sob a voz, em dB. */
  gainDb: number;
  /** Rampa de entrada, em segundos. */
  attack: number;
  /** Rampa de saída, em segundos. */
  release: number;
}

export const DEFAULT_DUCK: DuckOptions = { gainDb: 9, attack: 0.08, release: 0.25 };

export interface Loudness {
  targetLufs: number;
  truePeakDbtp: number;
  range: number;
}

/** Padrão de entrega para plataformas de vídeo. */
export const DELIVERY_LOUDNESS: Loudness = { targetLufs: -14, truePeakDbtp: -1, range: 11 };

export interface MeasuredLoudness {
  i: string;
  tp: string;
  lra: string;
  thresh: string;
  offset: string;
}

export interface GraphOptions {
  sampleRate?: number;
  startSeconds?: number;
  duck?: DuckOptions | false;
  loudness?: Loudness;
  measured?: MeasuredLoudness;
  /** Ganho em dB aplicado DEPOIS do loudnorm (correção de true peak do arquivo codificado, EDT-90). */
  postGainDb?: number;
}

/** Código do true peak do arquivo entregue (entra no `docs/reference/diagnostics.md` via RENDER_ERROR_CODES). */
export const AUDIO_ERROR_CODES = ["E_AUDIO_TRUE_PEAK"] as const;

/** O arquivo codificado ficou acima do limite de true peak e a correção única não resolveu (ou não deu para medir). */
export class AudioTruePeakError extends Error {
  readonly code: (typeof AUDIO_ERROR_CODES)[number] = "E_AUDIO_TRUE_PEAK";
  readonly hint: string;
  /** True peak medido no arquivo codificado (dBTP); `null` quando a medição não veio. */
  readonly measuredDbtp: number | null;
  readonly limitDbtp: number;

  constructor(message: string, hint: string, measuredDbtp: number | null, limitDbtp: number) {
    super(message);
    this.name = "AudioTruePeakError";
    this.hint = hint;
    this.measuredDbtp = measuredDbtp;
    this.limitDbtp = limitDbtp;
  }
}

/** Árvore de intervalos com profundidade logarítmica para o avaliador do FFmpeg. */
function piecewiseExpression(points: Array<[number, number]>, position = "t"): string {
  const segment = (i: number): string => {
    const [t0, g0] = points[i]!;
    const [t1, g1] = points[i + 1]!;
    const slope = (g1 - g0) / (t1 - t0);
    if (![t0, t1, g0, g1].every(Number.isFinite) || t1 <= t0 || !Number.isFinite(slope)) throw new Error("E_AUDIO_KEYFRAME_RANGE: inclinação de volume não representável; afaste os pontos ou ajuste seus valores");
    return `${String(g0)}+${String(slope)}*(${position}-${String(t0)})`;
  };
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return segment(lo);
    const mid = Math.floor((lo + hi) / 2);
    return `if(lt(${position},${String(points[mid + 1]![0])}),${tree(lo, mid)},${tree(mid + 1, hi)})`;
  };
  return `if(lt(${position},${String(points[0]![0])}),${String(points[0]![1])},if(lt(${position},${String(points.at(-1)![0])}),${tree(0, points.length - 2)},${String(points.at(-1)![1])}))`;
}

export const MAX_VOLUME_SEGMENTS = 32;

/**
 * Automação de volume por keyframes. Acima de `MAX_VOLUME_SEGMENTS` pontos
 * úteis, reamostra e avisa — o avaliador de expressões do FFmpeg tem limite.
 */
export function keyframeExpression(
  points: Array<{ time: number; volume: number }>,
  duration: number,
  elapsed = 0,
  window?: { start: number; duration: number },
  extension: Array<{ time: number; volume: number }> = [],
): { expression: string | null; segments: number; dropped: number } {
  if (window !== undefined) {
    const original = keyframeExpression(points, window.duration, window.start);
    if (original.expression === null) return original;
    const position = `(t+${String(elapsed - window.start)})`;
    const clamped = `max(0,min(${fmt(window.duration)},${position}))`;
    const inside = original.expression.replace(/\bt\b/g, clamped);
    if (extension.length === 0) return { ...original, expression: inside };
    // A curva histórica limita a janela a seis casas; conserve essa curva
    // integralmente, inclusive quando a duração arredondada é zero.
    const effectiveEnd = Number(fmt(window.duration));
    const sorted = points.map(p => ({ ...p, time: p.time - window.start })).sort((a, b) => a.time - b.time);
    const ordered: Array<[number, number]> = [[0, 0], ...sorted.filter(p => p.time > 0 && p.time < window.duration).map((p): [number, number] => [p.time, p.volume]), [window.duration, 0]];
    const at = (time: number): number => {
      const i = sorted.findIndex(p => p.time >= time);
      if (i === 0) return sorted[0]!.volume;
      if (i < 0) return sorted.at(-1)!.volume;
      const a = sorted[i - 1]!, b = sorted[i]!;
      return a.volume + (b.volume - a.volume) * (time - a.time) / (b.time - a.time);
    };
    ordered[0]![1] = at(0); ordered[ordered.length - 1]![1] = at(window.duration);
    const sampled = ordered.length <= MAX_VOLUME_SEGMENTS ? ordered : Array.from({ length: MAX_VOLUME_SEGMENTS }, (_, i) => ordered[Math.round(i * (ordered.length - 1) / (MAX_VOLUME_SEGMENTS - 1))]!);
    const index = sampled.findIndex(p => p[0] >= effectiveEnd);
    const endValue = index <= 0 ? sampled[index < 0 ? sampled.length - 1 : 0]![1] : (() => {
      const a = sampled[index - 1]!, b = sampled[index]!;
      return a[1] + (b[1] - a[1]) * (effectiveEnd - a[0]) / (b[0] - a[0]);
    })();
    const left = extension.filter(p => p.time < window.start).map((p): [number, number] => [p.time - window.start, p.volume]).sort((a, b) => a[0] - b[0]);
    const right = extension.filter(p => p.time > window.start + window.duration).map((p): [number, number] => [p.time - window.start, p.volume]).sort((a, b) => a[0] - b[0]);
    let expression = inside;
    if (left.length) expression = `if(lt(${position},0),${piecewiseExpression([...left, [0, ordered[0]![1]]], position)},${expression})`;
    if (right.length) expression = `if(gt(${position},${String(window.duration)}),${piecewiseExpression([[window.duration, endValue], ...right], position)},${expression})`;
    return { ...original, expression };
  }
  points = points.map(point => ({ ...point, time: point.time - elapsed }));
  const inner = points
    .filter((point) => point.time > 0 && point.time < duration)
    .sort((a, b) => a.time - b.time);
  if (inner.length === 0 && points.length === 0) return { expression: null, segments: 0, dropped: 0 };

  const sorted = [...points].sort((a, b) => a.time - b.time);
  const at = (time: number): number => {
    const next = sorted.findIndex((point) => point.time >= time);
    if (next === 0) return sorted[0]!.volume;
    if (next === -1) return sorted[sorted.length - 1]!.volume;
    const left = sorted[next - 1]!, right = sorted[next]!;
    return left.volume + (right.volume - left.volume) * (time - left.time) / (right.time - left.time);
  };
  const ordered: Array<[number, number]> = [[0, at(0)], ...inner.map((point): [number, number] => [point.time, point.volume]), [duration, at(duration)]];

  if (ordered.length <= MAX_VOLUME_SEGMENTS) {
    return { expression: piecewiseExpression(ordered), segments: ordered.length - 1, dropped: 0 };
  }

  const step = (ordered.length - 1) / (MAX_VOLUME_SEGMENTS - 1);
  const sampled: Array<[number, number]> = [];
  for (let i = 0; i < MAX_VOLUME_SEGMENTS; i += 1) sampled.push(ordered[Math.min(ordered.length - 1, Math.round(i * step))]!);
  return { expression: piecewiseExpression(sampled), segments: sampled.length - 1, dropped: ordered.length - sampled.length };
}

export function loudnormFilter(loudness: Loudness, measured?: MeasuredLoudness): string {
  const base = `loudnorm=I=${loudness.targetLufs}:TP=${loudness.truePeakDbtp}:LRA=${loudness.range}`;
  return measured === undefined
    ? base
    : `${base}:measured_I=${measured.i}:measured_TP=${measured.tp}:measured_LRA=${measured.lra}:measured_thresh=${measured.thresh}:offset=${measured.offset}`;
}

/**
 * Envelope de ducking por janelas de voz, relativo ao início do clip de música.
 * `null` quando não há janela sobreposta (nada a abaixar).
 */
export function duckExpression(
  windows: Array<[number, number]>,
  clipStart: number,
  clipDuration: number,
  duck: DuckOptions,
): { expression: string | null; windows: number } {
  const gain = Number((10 ** (-duck.gainDb / 20)).toFixed(6));
  const points: Array<[number, number]> = [[0, 1]];
  let hits = 0;

  const merged: Array<[number, number]> = [];
  for (const [start, end] of [...windows].sort((a, b) => a[0] - b[0])) {
    if (end <= start) continue;
    const last = merged[merged.length - 1];
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  for (const [voiceStart, voiceEnd] of merged) {
    const start = Math.max(clipStart, voiceStart);
    const end = Math.min(clipStart + clipDuration, voiceEnd);
    if (end <= start) continue;
    hits++;
    const localStart = start - clipStart;
    const localEnd = end - clipStart;
    points.push([Math.max(0, localStart - duck.release), 1]);
    points.push([Math.max(0, localStart + duck.attack), gain]);
    points.push([Math.max(0, localEnd - duck.attack), gain]);
    points.push([Math.min(clipDuration, localEnd + duck.release), 1]);
  }

  if (hits === 0) return { expression: null, windows: 0 };
  points.sort((a, b) => a[0] - b[0]);

  let expression = "1";
  for (let i = points.length - 1; i >= 1; i -= 1) {
    const [t0, g0] = points[i - 1]!;
    const [t1, g1] = points[i]!;
    if (t1 === t0) continue;
    const slope = (g1 - g0) / (t1 - t0);
    expression = `if(lt(t,${fmt(t1)}),${fmt(g0)}+${fmt(slope)}*(t-${fmt(t0)}),${expression})`;
  }
  return { expression: `volume='${expression}':eval=frame`, windows: hits };
}

export interface AudioGraph {
  filter: string;
  inputs: string[];
  warnings: string[];
}

/** Números estáveis no filter graph, sem lixo de ponto flutuante. */
function fmt(value: number): string {
  return String(Number(value.toFixed(6)));
}

/** Evita reiniciar o reamostrador numa emenda contínua da mesma fonte. */
function contiguousAudioWindows(clips: AudioClip[]): AudioClip[] {
  const plain = (clip: AudioClip) => clip.start >= 0 && clip.offset >= 0 && clip.duration > 0 &&
    clip.playbackRate === 1 && !clip.speedCurve && !clip.reversePlayback && clip.role === undefined &&
    !clip.fadeIn && !clip.fadeOut && clip.fadeDuration === undefined && clip.fadeElapsed === undefined &&
    !clip.fadeSourcePadding && !clip.volumeExtensionKeyframes?.length;
  const sameTime = (a: number, b: number) => Math.abs(a - b) <= 8 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
  const sameAutomation = (a: AudioClip, b: AudioClip) => {
    if (!a.keyframes?.length && !b.keyframes?.length) return true;
    if (!a.keyframes?.length || !b.keyframes?.length || a.audioEq || b.audioEq ||
        a.volumeWindowStart === undefined || b.volumeWindowStart === undefined ||
        a.volumeWindowDuration === undefined || b.volumeWindowDuration === undefined) return false;
    return JSON.stringify(a.keyframes) === JSON.stringify(b.keyframes) &&
      sameTime(a.volumeWindowStart, b.volumeWindowStart) && sameTime(a.volumeWindowDuration, b.volumeWindowDuration) &&
      sameTime((a.volumeElapsed ?? 0) + a.duration, b.volumeElapsed ?? 0);
  };
  const windows: AudioClip[] = [];
  for (const clip of clips) {
    const previous = windows.at(-1);
    if (previous && plain(previous) && plain(clip) && sameAutomation(previous, clip) && previous.file === clip.file && previous.volume === clip.volume &&
        sameTime(previous.start + previous.duration, clip.start) && sameTime(previous.offset + previous.duration, clip.offset)) {
      windows[windows.length - 1] = { ...previous, duration: clip.start + clip.duration - previous.start };
    } else {
      windows.push(clip);
    }
  }
  return windows;
}

/**
 * Monta o filter_complex da mixagem: uma cadeia por janela de áudio e uma mistura final.
 * `inputs` é a ordem exata dos `-i` esperados pelo chamador.
 */
export function buildAudioGraph(
  clips: AudioClip[],
  totalSeconds: number,
  masterGain = 1,
  options: GraphOptions = {},
): AudioGraph {
  clips = contiguousAudioWindows(clips);
  const sampleRate = options.sampleRate ?? 48000;
  const warnings: string[] = [];
  const inputs: string[] = [];
  const lines: string[] = [];
  const duck = options.duck === false ? undefined : (options.duck ?? DEFAULT_DUCK);
  const voiceWindows = clips
    .filter((clip) => clip.role === "voice" && clip.volume > 0)
    .map((clip): [number, number] => [Math.max(0, clip.start), Math.max(0, clip.start + clip.duration)]);


  clips.forEach((clip, index) => {
    if (clip.speedCurve) throw new Error("o mixer precisa preparar a curva de velocidade antes de construir o grafo");
    inputs.push(clip.file);

    let rate = Number.isFinite(clip.playbackRate) ? clip.playbackRate : 1;
    if (rate < MIN_RATE || rate > MAX_RATE) {
      rate = Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
      warnings.push(
        `clip "${clip.clipId}": playbackRate ${fmt(clip.playbackRate)} fora de ${MIN_RATE}–${MAX_RATE}; usando ${fmt(rate)}`,
      );
    }

    const duration = Math.max(0, clip.duration);
    const offset = Math.max(0, clip.offset);
    const delaySamples = Math.round(Math.max(0, clip.start) * sampleRate);

    // `atrim` é no tempo da fonte: acelerar consome `duration * rate` segundos.
    const anchorBefore = clip.reversePlayback ? Math.max(0, (clip.fadeDuration ?? duration) - duration - (clip.fadeElapsed ?? 0)) : clip.fadeElapsed ?? 0;
    const inputStart = offset - anchorBefore * rate;
    const inputDuration = (clip.fadeDuration ?? duration) * rate;
    const missing = clip.reversePlayback || clip.fadeSourcePadding ? Math.max(0, -inputStart) : 0;
    const chain = [
      `atrim=start=${fmt(Math.max(0, inputStart))}:duration=${fmt(inputDuration - missing)}`,
      "asetpts=PTS-STARTPTS",
      // Preserva descontinuidades da fonte antes de reconstruir timestamps por amostra.
      `aresample=${sampleRate}:async=1:min_hard_comp=0.001`,
    ];
    if (missing > 0) chain.push(`adelay=${Math.round(missing * sampleRate)}S:all=1`);
    if (clip.reversePlayback || clip.fadeSourcePadding) {
      const samples = Math.round(inputDuration * sampleRate);
      if (clip.reversePlayback || clip.fadeDuration !== undefined) chain.push(`apad=whole_len=${samples}`, `atrim=end_sample=${samples}`);
    }
    if (clip.reversePlayback) {
      chain.push("areverse", "asetpts=N/SR/TB");
    }
    if (clip.preservePitch === false && Math.abs(rate - 1) > 1e-9) {
      chain.push(`asetrate=${Math.round(sampleRate * rate)}`, `aresample=${sampleRate}`, "asetpts=N/SR/TB");
    } else {
      chain.push(...atempoChain(rate));
    }
    chain.push(`volume=${fmt(clip.volume)}`);

    if (clip.keyframes !== undefined && clip.keyframes.length > 0) {
      const automation = keyframeExpression(clip.keyframes, clip.fadeDuration ?? duration, (clip.volumeElapsed ?? 0) - (clip.fadeElapsed ?? 0), clip.volumeWindowStart !== undefined && clip.volumeWindowDuration !== undefined ? { start: clip.volumeWindowStart, duration: clip.volumeWindowDuration } : undefined, clip.volumeExtensionKeyframes);
      if (automation.expression !== null) chain.push(`volume='${automation.expression}':eval=frame`);
      if (automation.dropped > 0) {
        warnings.push(
          `clip "${clip.clipId}": ${automation.dropped} keyframe(s) descartado(s) acima de ${MAX_VOLUME_SEGMENTS} segmentos`,
        );
      }
    }

    if (duck !== undefined && clip.role === "music" && voiceWindows.length > 0) {
      const applied = duckExpression(voiceWindows, clip.fadeDuration !== undefined ? clip.start - (clip.fadeElapsed ?? 0) : Math.max(0, clip.start), clip.fadeDuration ?? duration, duck);
      if (applied.expression !== null) chain.push(applied.expression);
      if (applied.windows > 24) warnings.push(`clip "${clip.clipId}": ${applied.windows} janelas de ducking`);
    }

    if (clip.fadeIn !== undefined && clip.fadeIn > 0) {
      chain.push(`afade=t=in:st=0:d=${fmt(clip.fadeIn)}`);
    }
    if (clip.fadeOut !== undefined && clip.fadeOut > 0) {
      let fadeStart = (clip.fadeDuration ?? duration) - clip.fadeOut;
      if (fadeStart < 0) {
        warnings.push(
          `clip "${clip.clipId}": fadeOut ${fmt(clip.fadeOut)}s maior que a duração ${fmt(duration)}s; st ajustado para 0`,
        );
        fadeStart = 0;
      }
      chain.push(`afade=t=out:st=${fmt(fadeStart)}:d=${fmt(clip.fadeOut)}`);
    }

    chain.push(`aresample=${sampleRate}`);
    // Atempo pode entregar algumas amostras além da duração: não deixe o som
    // atravessar o fim autoral do clip, com ou sem âncora de fade.
    chain.push(`atrim=start=${fmt(clip.fadeElapsed ?? 0)}:duration=${fmt(duration)}`, "asetpts=PTS-STARTPTS");
    chain.push(`adelay=${delaySamples}S:all=1`, "asetpts=N/SR/TB", "apad");
    lines.push(`[${index}:a]${chain.join(",")}[a${index}]`);
  });

  const total = Math.max(0, totalSeconds);
  if (clips.length === 0) {
    // Sem clips, ainda assim entregamos silêncio com a duração pedida.
    lines.push(`anullsrc=r=${sampleRate}:cl=stereo,atrim=0:${fmt(total)},asetpts=PTS-STARTPTS[out]`);
  } else {
    const labels = clips.map((_, index) => `[a${index}]`).join("");
    lines.push(
      `${labels}amix=inputs=${clips.length}:duration=longest:dropout_transition=0:normalize=0,volume=${fmt(masterGain)},atrim=start=${fmt(options.startSeconds ?? 0)}:duration=${fmt(total)},asetpts=PTS-STARTPTS` +
        `${options.loudness === undefined ? "" : `,${loudnormFilter(options.loudness, options.measured)}`}` +
        `${options.loudness !== undefined && options.postGainDb !== undefined ? `,volume=${fmt(options.postGainDb)}dB` : ""}[out]`,
    );
  }

  return { filter: lines.join(";"), inputs, warnings };
}

export interface MixOptions {
  startSeconds?: number;
  /** Duração integral da composição ao exportar um trecho. */
  fullSeconds?: number;
  ffmpeg: string;
  /** Executável de sondagem e helper CUDA pré-instalado para o EQ experimental. */
  ffprobe?: string;
  cudaEqHelper?: string;
  clips: AudioClip[];
  totalSeconds: number;
  outPath: string;
  masterGain?: number;
  sampleRate?: number;
  duck?: DuckOptions | false;
  /** `false` entrega o mix cru, sem normalizar. */
  loudness?: Loudness | false;
  /**
   * `aac` (padrão, entrega MP4), `opus` (entrega WebM: o mix já sai em Opus e o mux só copia o stream) ou `wav`
   * PCM 16 bits (preview: o navegador decodifica sem custo). Em `aac`/`opus` com loudness ligado, o true peak do
   * ARQUIVO codificado é medido e garantido (EDT-90).
   */
  format?: AudioFormat;
  /** Cancela o FFmpeg em andamento. */
  signal?: AbortSignal;
  /** Só para teste: troca a medição do arquivo codificado (padrão: `measureLoudness` com o mesmo FFmpeg). */
  measureEncoded?: (file: string, signal?: AbortSignal) => Promise<MeasuredLoudness | null>;
  /** Só para teste: troca a remoção do workspace (padrão: `rm` recursivo, sem force). */
  removeWorkspace?: (path: string) => Promise<void>;
}

export type AudioFormat = "aac" | "opus" | "wav";

/** Argumentos de codec do mix final: o resto do grafo é idêntico entre render e preview. */
export function codecArgs(format: AudioFormat): string[] {
  if (format === "wav") return ["-c:a", "pcm_s16le"];
  if (format === "opus") return ["-c:a", "libopus", "-b:a", "128k"];
  return ["-c:a", "aac", "-b:a", "192k"];
}

/**
 * Margem fixa (dB) abaixo do limite na correção de true peak: o re-encode não escala os picos de forma
 * perfeitamente linear (o quantizador do AAC/Opus reage ao nível), e 0,2 dB cobre essa variação nos sinais testados (com 0,1 dB um sinal de teste ficou 0,03 dB acima).
 * Fixa de propósito: nada de laço que vai apertando até passar.
 */
export const TRUE_PEAK_MARGIN_DB = 0.2;

/** Ganho (dB, ≤ 0) que leva o pico medido ao limite menos a margem fixa. */
export function truePeakCorrectionDb(measuredDbtp: number, limitDbtp: number): number {
  return limitDbtp - measuredDbtp - TRUE_PEAK_MARGIN_DB;
}

const truePeakHint = "baixe o volume das faixas de áudio (data-volume), reduza o pico de origem ou renderize com --no-loudness";

function peakOf(measured: MeasuredLoudness | null, limitDbtp: number, step: string): number {
  if (measured === null) {
    throw new AudioTruePeakError(
      `não consegui medir o true peak do arquivo codificado (${step}); a garantia de ${limitDbtp} dBTP não pode ser confirmada`,
      "rode `frankframes doctor` para conferir o FFmpeg e renderize de novo",
      null,
      limitDbtp,
    );
  }
  const peak = /^-inf$/i.test(measured.tp.trim()) ? Number.NEGATIVE_INFINITY : Number(measured.tp);
  if (Number.isNaN(peak)) {
    throw new AudioTruePeakError(
      `true peak ilegível na medição do arquivo codificado (${step}): "${measured.tp}"`,
      "rode `frankframes doctor` para conferir o FFmpeg e renderize de novo",
      null,
      limitDbtp,
    );
  }
  return peak;
}

/**
 * Garante o true peak do arquivo codificado. Mede; se passar do limite, calcula o ganho pela medida,
 * recodifica UMA vez (`reencode`) e mede de novo; se ainda passar, falha com `E_AUDIO_TRUE_PEAK`.
 * Sem laço: no máximo uma recodificação e duas medições.
 */
export async function enforceTruePeak(args: {
  limitDbtp: number;
  measure: () => Promise<MeasuredLoudness | null>;
  reencode: (gainDb: number) => Promise<void>;
}): Promise<{ warnings: string[]; gainDb: number | null }> {
  const { limitDbtp } = args;
  const first = peakOf(await args.measure(), limitDbtp, "1ª medição");
  if (first <= limitDbtp) return { warnings: [], gainDb: null };

  const gainDb = truePeakCorrectionDb(first, limitDbtp);
  await args.reencode(gainDb);
  const secondMeasure = await args.measure();
  const second = peakOf(secondMeasure, limitDbtp, "depois da correção");
  if (second > limitDbtp) {
    throw new AudioTruePeakError(
      `true peak do arquivo codificado ${first.toFixed(2)} dBTP acima do limite ${limitDbtp} dBTP; depois do ganho de ${gainDb.toFixed(2)} dB e da recodificação ainda mede ${second.toFixed(2)} dBTP`,
      truePeakHint,
      second,
      limitDbtp,
    );
  }
  const lufs = secondMeasure !== null && Number.isFinite(Number(secondMeasure.i)) ? `, ${Number(secondMeasure.i).toFixed(1)} LUFS` : "";
  return {
    warnings: [
      `true peak do arquivo codificado ${first.toFixed(2)} dBTP acima do limite ${limitDbtp} dBTP; ganho de ${gainDb.toFixed(2)} dB aplicado e áudio recodificado (agora ${second.toFixed(2)} dBTP${lufs})`,
    ],
    gainDb,
  };
}

/** Mede o mix com `loudnorm` em modo análise. `null` quando o FFmpeg não devolve o JSON. */
export async function measureLoudness(
  ffmpeg: string,
  file: string,
  signal?: AbortSignal,
): Promise<MeasuredLoudness | null> {
  const result = await run(ffmpeg, [
    "-hide_banner", "-nostats", "-i", file, "-af", "loudnorm=print_format=json", "-f", "null", "-",
  ], { maxBuffer: 16 << 20, ...(signal !== undefined ? { signal } : {}) }).catch((error: { stderr?: string; name?: string }) => {
    // Cancelamento não é "sem medição": sobe para quem pediu.
    if (signal?.aborted === true) throw error;
    return { stderr: error.stderr ?? "" };
  });
  const json = /\{[\s\S]*\}/.exec(result.stderr ?? "");
  if (!json) return null;
  try {
    const parsed = JSON.parse(json[0]) as Record<string, string>;
    return {
      i: parsed.input_i ?? "",
      tp: parsed.input_tp ?? "",
      lra: parsed.input_lra ?? "",
      thresh: parsed.input_thresh ?? "",
      offset: parsed.target_offset ?? "",
    };
  } catch {
    // JSON ilegível = sem medição; o chamador (mixAudio) registra "loudness não medido" nos warnings.
    return null;
  }
}

/**
 * Silêncio digital: o `loudnorm` mede `-inf` e recusa o próprio resultado ("Result too large").
 * Só esse caso é tratado; medida ilegível ou outra falha continua falhando alto.
 */
export function isSilentMeasurement(measured: MeasuredLoudness): boolean {
  return /^-inf$/i.test(measured.i.trim());
}

/** FFmpeg >= 8 removeu `-filter_complex_script`; a grafia nova lê o mesmo arquivo. */
const scriptOptions = new Map<string, Promise<string>>();

function scriptOptionFor(ffmpeg: string): Promise<string> {
  const cached = scriptOptions.get(ffmpeg);
  if (cached) return cached;

  const probe = (async (): Promise<string> => {
    try {
      await run(
        ffmpeg,
        ["-hide_banner", "-loglevel", "error", "-filter_complex_script", join(tmpdir(), `ff-probe-${process.pid}.txt`)],
        { timeout: 15_000 },
      );
      return "-filter_complex_script";
    } catch (error) {
      const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
      return /Unrecognized option 'filter_complex_script'|Option not found/.test(stderr)
        ? "-/filter_complex"
        : "-filter_complex_script";
    }
  })();

  scriptOptions.set(ffmpeg, probe);
  // Invalida o cache se o probe rejeitar (a próxima chamada tenta de novo); quem aguarda `probe` recebe o erro.
  probe.catch(() => scriptOptions.delete(ffmpeg));
  return probe;
}

async function prepareSpeedClips(options: MixOptions, filterOption: string, workspace: string, sampleRate: number): Promise<AudioClip[]> {
  const files = new Map<string, string>();
  const clips: AudioClip[] = [];
  for (const clip of options.clips) {
    const curve = clip.speedCurve;
    if (curve === undefined) {
      clips.push(clip);
      continue;
    }
    const curveEnd = curve.points.at(-1)!.time;
    const fadeStart = curve.elapsed - (clip.fadeElapsed ?? 0);
    const start = Math.min(0, fadeStart);
    const end = Math.max(curveEnd, fadeStart + (clip.fadeDuration ?? clip.duration), curve.elapsed + clip.duration);
    const source = (time: number) => sourceTimeAt(time, 1, curve.points);
    const origin = clip.offset - (clip.reversePlayback ? source(curveEnd) - source(curve.elapsed + clip.duration) : source(curve.elapsed));
    const round = (time: number) => Math.round(time * sampleRate) / sampleRate;
    const spec = { input: clip.file, points: curve.points, start: round(start), end: round(end), origin: round(origin),
      reverse: clip.reversePlayback === true, preservePitch: clip.preservePitch !== false };
    const key = JSON.stringify(spec);
    let file = files.get(key);
    if (file === undefined) {
      file = await renderSpeedAudio(spec, options.ffmpeg, filterOption, workspace, `speed-${files.size}`, sampleRate, options.signal);
      files.set(key, file);
    }
    clips.push({ ...clip, file, offset: round(curve.elapsed) - spec.start, playbackRate: 1,
      speedCurve: undefined, preservePitch: undefined, reversePlayback: undefined, fadeSourcePadding: undefined });
  }
  return clips;
}

async function prepareEqualizedClips(options: MixOptions, workspace: string, sampleRate: number): Promise<{ clips: AudioClip[]; warnings: string[] }> {
  const active = options.clips.filter(clip => clip.audioEq !== undefined && clip.audioEq.some(value => value !== 0));
  for (const clip of options.clips) {
    if (clip.audioEq !== undefined && (clip.audioEq.length !== 3 || clip.audioEq.some(value => !Number.isFinite(value) || value < -12 || value > 12))) {
      throw new Error(`E_AUDIO_EQ_GAIN: ganhos inválidos no clip ${clip.clipId}.`);
    }
  }
  if (!active.length) return { clips: options.clips, warnings: [] };
  if (sampleRate !== 48000) throw new Error("E_AUDIO_EQ_UNSUPPORTED: o EQ CUDA exige mix a 48 kHz.");
  const helper = await resolveCudaEqHelper(options.cudaEqHelper);
  const ffprobe = options.ffprobe ?? (await resolveFfmpeg()).ffprobe;
  const prepared: AudioClip[] = [], warnings: string[] = [];
  const cache = new Map<string, { file: string; peak: boolean }>();
  const grouped = new Map<number, { file: string; offset: number; peak: boolean }>();
  const candidates = new Map<string, Array<{ clip: AudioClip; index: number }>>();
  for (const [index, clip] of options.clips.entries()) {
    if (!clip.audioEq || clip.audioEq.every(value => value === 0) || clip.playbackRate !== 1 || clip.speedCurve || clip.reversePlayback || clip.fadeSourcePadding || clip.fadeDuration !== undefined || clip.fadeElapsed !== undefined) continue;
    const key = JSON.stringify([clip.file, clip.audioEq]);
    const items = candidates.get(key) ?? [];
    items.push({ clip, index }); candidates.set(key, items);
  }
  let groupNumber = 0;
  const exactFrame = (seconds: number): number => {
    const value = seconds * sampleRate, rounded = Math.round(value);
    if (!Number.isSafeInteger(rounded) || Math.abs(value - rounded) > 1e-5) throw new Error("E_AUDIO_EQ_UNSUPPORTED: a emenda de EQ exige tempos alinhados às amostras.");
    return rounded;
  };
  for (const items of candidates.values()) {
    items.sort((a, b) => a.clip.start - b.clip.start || a.index - b.index);
    let group: typeof items = [];
    const publishGroup = async () => {
      if (group.length < 2) return;
      const first = group[0]!.clip;
      const windows = group.map(({ clip }) => ({ startFrame: exactFrame(clip.offset), frames: exactFrame(clip.duration) }));
      const file = join(workspace, `eq-group-${groupNumber++}.wav`);
      const result = await experimentalCudaEqContiguousClips({ input: first.file, output: file, helper, ffmpeg: options.ffmpeg, ffprobe, gainsDb: first.audioEq!, clips: windows, signal: options.signal });
      for (const [position, item] of group.entries()) grouped.set(item.index, { file, offset: result.offsets[position]! / sampleRate, peak: result.exceedsFullScale });
    };
    for (const item of items) {
      const previous = group.at(-1)?.clip;
      if (previous && (Math.abs(previous.start + previous.duration - item.clip.start) > 1e-8 || Math.abs(previous.offset + previous.duration - item.clip.offset) > 1e-8)) {
        await publishGroup(); group = [];
      }
      group.push(item);
    }
    await publishGroup();
  }
  for (const [index, clip] of options.clips.entries()) {
    if (!clip.audioEq || clip.audioEq.every(value => value === 0)) { prepared.push(clip); continue; }
    if (clip.speedCurve || clip.reversePlayback || clip.fadeSourcePadding || !Number.isFinite(clip.playbackRate) || clip.playbackRate < MIN_RATE || clip.playbackRate > MAX_RATE) {
      throw new Error(`E_AUDIO_EQ_UNSUPPORTED: EQ com curva de velocidade, reversão ou preenchimento não é suportado no clip ${clip.clipId}.`);
    }
    const shared = grouped.get(index);
    if (shared) {
      if (shared.peak) warnings.push(`EQ do clip "${clip.clipId}" produziu pico acima de 1; ajuste o ganho antes da exportação.`);
      prepared.push({ ...clip, file: shared.file, offset: shared.offset, audioEq: undefined });
      continue;
    }
    const anchor = clip.fadeElapsed ?? 0;
    const start = clip.offset - anchor * clip.playbackRate;
    const duration = (clip.fadeDuration ?? clip.duration) * clip.playbackRate;
    if (start < 0 || !Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) throw new Error(`E_AUDIO_EQ_UNSUPPORTED: janela inválida no clip ${clip.clipId}.`);
    const key = JSON.stringify([clip.file, start, duration, clip.audioEq]);
    let item = cache.get(key);
    if (!item) {
      const file = join(workspace, `eq-${cache.size}.wav`);
      const processed = await experimentalCudaEqMedia({ input: clip.file, output: file, helper, ffmpeg: options.ffmpeg, ffprobe, gainsDb: clip.audioEq, sourceWindow: { start, duration }, signal: options.signal });
      item = { file, peak: processed.exceedsFullScale };
      cache.set(key, item);
    }
    if (item.peak) warnings.push(`EQ do clip "${clip.clipId}" produziu pico acima de 1; ajuste o ganho antes da exportação.`);
    prepared.push({ ...clip, file: item.file, offset: clip.offset - start, audioEq: undefined });
  }
  return { clips: prepared, warnings };
}

/** Executa a mixagem. O filter graph vai por arquivo temporário, apagado sempre. */
export async function mixAudio(options: MixOptions): Promise<{ outPath: string; warnings: string[] }> {
  const sampleRate = options.sampleRate ?? 48000;
  if (options.startSeconds !== undefined && (options.startSeconds > 0 || options.fullSeconds !== undefined)) {
    const workspace = await mkdtemp(join(tmpdir(), "ff-audio-range-"));
    let result: { outPath: string; warnings: string[] } | undefined;
    try {
      const format = options.format ?? "aac";
      const full = join(workspace, format === "wav" ? "full.wav" : format === "opus" ? "full.opus" : "full.m4a");
      const fullSeconds = options.fullSeconds ?? Math.max(options.startSeconds + options.totalSeconds, ...options.clips.map((clip) => clip.start + clip.duration));
      const mixed = await mixAudio({ ...options, startSeconds: undefined, fullSeconds: undefined, totalSeconds: fullSeconds, outPath: full });
      const start = Math.round(options.startSeconds * sampleRate);
      const end = Math.round((options.startSeconds + options.totalSeconds) * sampleRate);
      const encode = async (gain = 0) => {
        // O encoder AAC precisa de amostras anteriores para formar a primeira
        // janela; timestamps negativos preservam esse contexto fora do trecho.
        const preroll = format === "aac" ? Math.min(start, Math.round(sampleRate / 10)) : 0;
        const pts = preroll ? `(N-${preroll})/SR/TB` : "PTS-STARTPTS";
        await run(options.ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", full, "-af", `atrim=start_sample=${start - preroll}:end_sample=${end},asetpts=${pts}${gain === 0 ? "" : `,volume=${gain}dB`}`, ...codecArgs(format), ...(preroll ? ["-avoid_negative_ts", "disabled", "-use_editlist", "1"] : []), "-y", options.outPath], { maxBuffer: 16 << 20, ...(options.signal !== undefined ? { signal: options.signal } : {}) });
      };
      await encode();
      if (format !== "wav" && options.loudness !== false && !mixed.warnings.some((warning) => warning.includes("áudio silencioso"))) {
        const loudness = options.loudness ?? DELIVERY_LOUDNESS;
        const measure = options.measureEncoded ?? ((file: string, signal?: AbortSignal) => measureLoudness(options.ffmpeg, file, signal));
        const guard = await enforceTruePeak({ limitDbtp: loudness.truePeakDbtp, measure: () => measure(options.outPath, options.signal), reencode: encode });
        mixed.warnings.push(...guard.warnings);
      }
      result = { outPath: options.outPath, warnings: mixed.warnings };
      return result;
    } finally {
      try { await rm(workspace, { recursive: true }); } catch (error) {
        if (result !== undefined) result.warnings.push(cleanupWarning(workspace, error));
        else warnCleanup(workspace, error);
      }
    }
  }
  const loudness = options.loudness === false ? undefined : (options.loudness ?? DELIVERY_LOUDNESS);
  const signalOption = options.signal !== undefined ? { signal: options.signal } : {};
  const workspace = await mkdtemp(join(tmpdir(), "ff-audio-"));
  const removeWorkspace = options.removeWorkspace ?? ((path: string) => rm(path, { recursive: true }));
  // Preenchido só quando o corpo termina bem; o `finally` acrescenta aos warnings dele se a remoção falhar.
  let result: { outPath: string; warnings: string[] } | undefined;
  try {
    const scriptOption = await scriptOptionFor(options.ffmpeg);
    const equalized = await prepareEqualizedClips(options, workspace, sampleRate);
    const clips = await prepareSpeedClips({ ...options, clips: equalized.clips }, scriptOption, workspace, sampleRate);
    const initial = buildAudioGraph(clips, options.totalSeconds, options.masterGain ?? 1, {
      duck: options.duck, sampleRate, startSeconds: options.startSeconds,
    });
    let measured: MeasuredLoudness | undefined;
    let normalize = true;
    if (loudness !== undefined) {
      const analysis = join(workspace, "analysis.wav");
      const analysisFilter = join(workspace, "analysis.txt");
      await writeFile(analysisFilter, initial.filter, "utf8");
      await run(
        options.ffmpeg,
        [
          "-hide_banner", "-loglevel", "error",
          ...initial.inputs.flatMap((input) => ["-i", input]),
          scriptOption, analysisFilter,
          "-map", "[out]", "-vn", "-ac", "2", "-ar", String(sampleRate),
          "-c:a", "pcm_s16le", "-y", analysis,
        ],
        { maxBuffer: 16 << 20, ...signalOption },
      );
      measured = (await measureLoudness(options.ffmpeg, analysis, options.signal)) ?? undefined;
      if (measured === undefined) initial.warnings.push("loudness não medido; mix entregue sem normalização de dois passes");
      else if (isSilentMeasurement(measured)) {
        // Nada a normalizar: o mix sai como está, com o aviso explícito.
        initial.warnings.push("áudio silencioso: loudnorm não aplicado");
        measured = undefined;
        normalize = false;
      }
    }

    const final = buildAudioGraph(clips, options.totalSeconds, options.masterGain ?? 1, {
      duck: options.duck,
      sampleRate,
      startSeconds: options.startSeconds,
      ...(loudness !== undefined && normalize ? { loudness } : {}),
      ...(measured !== undefined ? { measured } : {}),
    });
    const format = options.format ?? "aac";
    const encode = async (graph: AudioGraph, scriptName: string): Promise<void> => {
      const scriptPath = join(workspace, scriptName);
      await writeFile(scriptPath, graph.filter, "utf8");
      await run(
        options.ffmpeg,
        [
          "-hide_banner", "-loglevel", "error",
          ...graph.inputs.flatMap((input) => ["-i", input]),
          scriptOption, scriptPath,
          "-map", "[out]", "-vn", "-ac", "2", "-ar", String(sampleRate),
          ...codecArgs(format), "-y", options.outPath,
        ],
        { maxBuffer: 16 << 20, ...signalOption },
      );
    };
    await encode(final, "filter.txt");
    const warnings = [...equalized.warnings, ...initial.warnings, ...final.warnings];

    // EDT-90: o loudnorm limita o PCM; o AAC/Opus sobe os picos entre amostras. A garantia vale para o arquivo entregue.
    if (loudness !== undefined && normalize && format !== "wav") {
      const measureEncoded = options.measureEncoded ?? ((file: string, signal?: AbortSignal) => measureLoudness(options.ffmpeg, file, signal));
      const guard = await enforceTruePeak({
        limitDbtp: loudness.truePeakDbtp,
        measure: () => measureEncoded(options.outPath, options.signal),
        reencode: async (gainDb) => {
          const corrected = buildAudioGraph(clips, options.totalSeconds, options.masterGain ?? 1, {
            duck: options.duck,
            sampleRate,
            startSeconds: options.startSeconds,
            loudness,
            ...(measured !== undefined ? { measured } : {}),
            postGainDb: gainDb,
          });
          await encode(corrected, "filter-corrected.txt");
        },
      });
      warnings.push(...guard.warnings);
    }
    result = { outPath: options.outPath, warnings };
    return result;
  } finally {
    try {
      await removeWorkspace(workspace);
    } catch (error) {
      // Mix pronto: o aviso vai no resultado (mesmo array devolvido). Corpo falhou: stderr, e o erro original sobe.
      if (result !== undefined) result.warnings.push(cleanupWarning(workspace, error));
      else warnCleanup(workspace, error);
    }
  }
}
