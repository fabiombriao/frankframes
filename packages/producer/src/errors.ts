// FrankFrames — proprietário. Ver LICENSE na raiz.
import type { Diagnostic } from "@frankframes/contract";

/** Códigos que podem sair em `render --json`. Allowlist: nunca derivado da mensagem. */
export const RENDER_ERROR_CODES = ["E_CONTRACT", "E_MEDIA_PROBE", "E_MEDIA_ROTATION", "E_DURATION", "E_MOTION_RUNTIME", "E_FONT_LOAD", "E_BROWSER_CLOSED", "E_BROWSER_TIMEOUT", "E_CANCELED", "E_CEF_TERMINATION", "E_VAR_MISSING", "E_VAR_UNKNOWN", "E_VAR_INVALID", "E_BATCH_INVALID", "E_LAYERED_UNSUPPORTED", "E_ENCODE", "E_EXPORT_EXISTS", "E_EXPORT_OUTPUT_INVALID", "E_GPU_POLICY", "E_VIDEO_BITRATE", "E_OUTPUT_SIZE", "E_OUTPUT_FPS", "E_OUTPUT_COLOR_PROFILE", "E_VIDEO_GRADE_SOURCE", "E_COVER_FRAME", "E_COVER_MUX", "E_AUDIO_TRUE_PEAK", "E_INTERNAL"] as const;
export type RenderCode = (typeof RENDER_ERROR_CODES)[number];

export interface ErrorPayload {
  ok: false;
  code: RenderCode;
  stage: string | null;
  /** Mensagem sem caminho absoluto nem URL — seguro para log de cliente. */
  message: string;
  workDir?: string;
  diagnostics: Array<{ code: string; severity: string; clipId: string | null }>;
}

/** Remove caminhos absolutos (Windows e POSIX) de uma mensagem. */
export function sanitizeMessage(text: string): string {
  return text
    .replace(/[A-Za-z]:\\[^\s"']+/g, "<arquivo>")
    .replace(/(?<![\w<])\/(?:[^\s"'/]+\/)+[^\s"',)]*/g, "<arquivo>")
    .replace(/https?:\/\/[^\s"']+/g, "<url>");
}

export function toErrorPayload(error: unknown): ErrorPayload {
  const candidate = error as { code?: string; stage?: string; message?: string; diagnostics?: Diagnostic[]; workDir?: unknown };
  const code = RENDER_ERROR_CODES.includes(candidate.code as RenderCode) ? (candidate.code as RenderCode) : "E_INTERNAL";
  return {
    ok: false,
    code,
    stage: typeof candidate.stage === "string" ? candidate.stage : null,
    message: sanitizeMessage(candidate.message ?? String(error)),
    ...(code === "E_CEF_TERMINATION" && typeof candidate.workDir === "string" ? { workDir: candidate.workDir } : {}),
    diagnostics: (candidate.diagnostics ?? []).map((item) => ({
      code: item.code,
      severity: item.severity,
      clipId: item.clipId ?? null,
    })),
  };
}
