// FrankFrames — proprietário. Ver LICENSE na raiz.
import type { Composition, Diagnostic, DurationResolution } from "./types.ts";
import { parseComposition } from "./parse.ts";
import { resolveClips, resolveDuration, withMediaDurations } from "./resolve.ts";
import { CODES, diag } from "./errors.ts";
import { resolveMotion } from "./motion/index.ts";

export type {
  Composition,
  Diagnostic,
  DurationResolution,
  Fps,
  MotionKey,
  MotionKind,
  MotionProp,
  MotionSource,
  MotionTarget,
  MotionTrack,
  MotionValue,
  RawClip,
  ResolvedClip,
  TimeExpr,
  VisualKeyframe,
} from "./types.ts";
export * from "./motion/index.ts";
export { CODES } from "./errors.ts";
export { parseComposition, findRoot, ATTRS } from "./parse.ts";
export { parseTimeExpr, parseFps } from "./timing.ts";
export { clipSourceTimeAt, clipTimelineTimeAt, parseSpeedCurve, sourceTimeAt, speedAt, timelineTimeAt } from "./speed.ts";
export type { SpeedCurve, SpeedPoint } from "./speed.ts";
export { GRADE_HUES, GRADE_TONES, GRADE_CHANNELS, parseVideoGrade, videoGradeActive } from "./video-grade.ts";
export type { GradeColor, GradeCurve, VideoGrade } from "./video-grade.ts";
export { VIDEO_BLEND_MODES, parseVideoOverlay, videoOverlayStyle } from "./video-overlay.ts";
export type { OverlayRect, VideoBlendMode, VideoOverlay } from "./video-overlay.ts";
export { resolveClips, resolveDuration, withMediaDurations, timeOfFrame, frameOfTime, MIN_DURATION_SECONDS } from "./resolve.ts";

export interface LoadOptions {
  /** Durações medidas por probe, por id de clip. Sem isso, mídia fica pendente. */
  mediaDurations?: Record<string, number>;
  /** Aceita atributos privados somente em HTML gerado pelo compilador. */
  trustedCompiled?: boolean;
}

/** Tolerância (s) para ruído de ponto flutuante ao comparar fim do clip com fim da composição. */
const PAST_END_EPSILON = 1e-6;

const fmtSeconds = (s: number): string => String(Number(s.toFixed(3)));

/**
 * Única porta de entrada do contrato: HTML -> composição resolvida.
 * Falha alto: qualquer diagnóstico `error` deixa `ok: false` e o render não começa.
 */
export function loadComposition(html: string, options: LoadOptions = {}): Composition {
  const raw = parseComposition(html, { trustedCompiled: options.trustedCompiled });
  const diagnostics: Diagnostic[] = [...raw.diagnostics];

  const clipsWithMedia = options.mediaDurations ? withMediaDurations(raw.clips, options.mediaDurations) : raw.clips;
  const clips = resolveClips(clipsWithMedia, diagnostics);
  const resolved = resolveDuration(clips, raw.authoredDuration);
  const duration: DurationResolution = raw.emptyPreview && resolved.kind === "unresolved" && resolved.reason === "empty"
    ? { kind: "derived", seconds: raw.fps.den / raw.fps.num }
    : resolved;
  const motion = resolveMotion(raw.motion, clips, duration, diagnostics);

  // §7: `data-duration` da raiz vence e corta; clip de topo que termina depois dele é cortado em silêncio sem este aviso.
  if (duration.kind === "authored") {
    for (const clip of clips) {
      if (clip.end === undefined || clip.end <= duration.seconds + PAST_END_EPSILON) continue;
      diagnostics.push(
        diag(
          CODES.CLIP_PAST_END,
          "warning",
          `o clip "${clip.id}" termina em ${fmtSeconds(clip.end)} s, depois do fim da composição (${fmtSeconds(duration.seconds)} s): o trecho final não entra no render`,
          {
            clipId: clip.id,
            hint: `aumente data-duration da raiz para ${fmtSeconds(clip.end)} s ou remova o atributo para derivar a duração dos clips`,
          },
        ),
      );
    }
  }

  if (duration.kind === "unresolved" && raw.id !== "") {
    const why =
      duration.reason === "empty"
        ? "a composição não tem clips temporizados"
        : duration.reason === "invalid-start"
          ? "clips com data-start não resolvido"
          : "clips sem duração (declare data-duration ou informe mediaDurations)";
    diagnostics.push(
      diag(CODES.DURATION_UNRESOLVED, "error", `duração da composição não resolvida: ${why}`, {
        hint:
          duration.reason === "pending-clips"
            ? `faltam: ${duration.pending.slice(0, 5).join(", ")}${duration.pending.length > 5 ? "…" : ""}`
            : "declare data-duration na raiz para fixar a duração",
      }),
    );
  }

  return {
    ...(raw.audioMixer !== undefined ? { audioMixer: raw.audioMixer } : {}),
    ...(raw.audioNormalization !== undefined ? { audioNormalization: raw.audioNormalization } : {}),
    id: raw.id,
    ...(raw.width !== undefined ? { width: raw.width } : {}),
    ...(raw.height !== undefined ? { height: raw.height } : {}),
    fps: raw.fps,
    clips,
    duration,
    motion,
    diagnostics,
    ok: diagnostics.every((d) => d.severity !== "error"),
  };
}
