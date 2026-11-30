export { createFasterWhisper } from "./faster-whisper.ts";
export type { FasterWhisperConfig } from "./faster-whisper.ts";
// FrankFrames — proprietário. Ver LICENSE na raiz.
export { createOpenAiCompatible } from "./openai.ts";
export type { OpenAiCompatibleConfig } from "./openai.ts";
export { createLocal, installLocalModel } from "./local.ts";
export type { InstallLocalModelOptions, LocalConfig } from "./local.ts";
export { resolveProvider } from "./resolve.ts";
export { TRANSCRIBE_ERROR_CODES, TranscribeError } from "./types.ts";
export type {
  ProviderConfig,
  Segment,
  TranscribeErrorCode,
  Transcriber,
  TranscriptionResult,
  Word,
} from "./types.ts";
export { wordsToTimeline } from "./timeline.ts";
export type { TimelineClip } from "./timeline.ts";
export { planTranscriptCuts, transcriptReviewWords } from "./cuts.ts";
export type { ReviewWord, TranscriptCut } from "./cuts.ts";
