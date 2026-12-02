// FrankFrames — proprietário. Ver LICENSE na raiz.
export { prepare, probeVram, RenderError, timedClips, frameCountFor } from "./render.ts";
export { withVideoGpuSlot } from "./gpu-slot.ts";
export { renderComposition } from "./render-policy.ts";
export { MAX_VULKAN_OUTPUT_EDGE, MAX_VULKAN_VIDEO_BITRATE, validVulkanOutputFps, validVulkanOutputSize, validVulkanVideoBitrate } from "./layered-vram.ts";
export type { OutputColorProfile } from "./layered-vram.ts";
export { RENDER_ERROR_CODES, sanitizeMessage, toErrorPayload } from "./errors.ts";
export type { ErrorPayload, RenderCode } from "./errors.ts";
export type { VramPreflight, PrepareOptions, PreparedComposition, RenderOptions, RenderResult, RenderStage } from "./render.ts";
export { GOLDEN_ERROR_CODES, GoldenSetMissingError, captureFrameAt, captureGolden, engineSignature, goldenDir, loadGoldenSet, psnr, sampleFrames } from "./goldens.ts";
export type { GoldenBlock, GoldenFrame, GoldenManifest, GoldenSet } from "./goldens.ts";
export { resolveFfmpeg } from "./ffmpeg.ts";
export type { FfmpegPair } from "./ffmpeg.ts";
export { annotateCompiled, annotateTiming, mergeSubCompositions, compileComposition, MAX_DEPTH } from "./compile.ts";
export { relocateStylesheetUrls } from "./isolated-css.ts";
export { expandCssImports } from "./css-imports.ts";
export { annotateMotion, toRuntimeSpec } from "./motion.ts";
export type { MotionRuntimeSpec } from "./motion.ts";
export { applyStudioClipPatch, applyPatches, applyTransition, authoredClipText, authoredClipLabels, deleteClip, duplicateClip, editComposition, readCompositionMarkers, readCompositionFrameRange, EDIT_ERROR_CODES, EditError, splitClip, trimClipStart, explicitClipIds, locateClip, topLevelClip, referrersOf, removeRange, refSuffix } from "./edit.ts";
export { annotateStudioLayers, duplicateStudioLayer, editStudioLayer, nameGeneratedLayers, separateStudioBackground, STUDIO_LAYER_ATTR } from "./edit.ts";
export { editMulticam, extractClipAudio } from "./edit.ts";
export { fadeAudioTrack } from "./edit.ts";
export { copyClipMotion, editKeyframes, mergeKeyframePoints, migrateVolumeKeyframes } from "./keyframes-edit.ts";
export type { KeyframePoint, KeyframeProp, KeyframeRequest } from "./keyframes-edit.ts";
export type { ClipLocation, ClipPatch, CompositionPatch, DeleteRequest, DuplicateRequest, DuplicateResult, SplitRequest, TrimStartRequest, TransitionRequest } from "./edit.ts";
export type { AuthoredLayer } from "./edit.ts";
export { parseTextFormatEdits, TextFormatError, TEXT_FORMAT_ATTR } from "./text-format.ts";
export type { TextFormatEdit, TextRun, TextStyle } from "./text-format.ts";
export { CAPTION_STYLES, buildCaptionComposition, changeCaptionPreset, changeCaptionPosition, changeCaptionAlignment, changeCaptionTextAlignment, changeCaptionFontSize, changeCaptionFont, changeCaptionTextColor, changeCaptionHighlightColor, changeCaptionBackground, changeCaptionStroke, changeCaptionShadow, countKaraokeWords, editCaptionText, editCaptionTiming, shiftCaptions, splitCaption, mergeCaptions, hasCaptionMeta, readCaptionFile, renderCue } from "./captions.ts";
export { insertCaptionPause, removeCaptionInterval } from "./captions.ts";
export type { CaptionCue, CaptionLayout } from "./captions.ts";
export type { CaptionStyle, CaptionOptions, CaptionSegment } from "./captions.ts";
export { mixAudio, buildAudioGraph, codecArgs, enforceTruePeak, truePeakCorrectionDb, AudioTruePeakError, AUDIO_ERROR_CODES, TRUE_PEAK_MARGIN_DB } from "./audio.ts";
export type { AudioClip, AudioFormat, AudioGraph, MixOptions } from "./audio.ts";
export {
  PREVIEW_AUDIO_ERROR_CODES,
  PREVIEW_AUDIO_MAX_SECONDS,
  PreviewAudioError,
  audioClipsFor,
  previewAudioKey,
  renderPreviewAudio,
} from "./preview-audio.ts";
export type { PreviewAudioDisabled, PreviewAudioMix, PreviewAudioOptions } from "./preview-audio.ts";
export { applyVariables, collectVariables, VariableError, VARIABLE_KEY } from "./variables.ts";
export type { VariableErrorCode } from "./variables.ts";
export { BatchError, assertBatchEntries, parseBatchFile, runBatch, workersPerJob } from "./batch.ts";
export type { BatchJob, BatchJobReport, BatchRenderChoices, BatchReport, BatchSpec, GpuChoice, RunBatchOptions } from "./batch.ts";
export { FRAMES_ERROR_CODES, FramesError, inspectFrames, lumaStats, parseFrameTimes } from "./frames.ts";
export type { FrameStat, FramesCode, FramesMetricsReport, FramesReport, InspectFramesOptions } from "./frames.ts";
export { physicalVideoGpuPolicy } from "./video-gpu-policy.ts";
export { MAX_CUBE_BYTES, parseCubeLut, readProjectCube } from "./video-grade.ts";
export { analyzeFaces, identifyFaceSource } from "./face-analysis.ts";
export { BrowserDecoderEvidence } from "./browser-decoder-evidence.ts";
export { faceComposition, trackFaces } from "./face-tracks.ts";
export { linkClips, unlinkClips, linkedClipMembers, clipLinkGroups, duplicateLinkedClips } from "./edit.ts";
export { readCompositionTrackLocks } from "./edit.ts";
export { splitLinkedClips, removeTimelineInterval, insertFreezeFrame, setPlaybackDirection, setSpeedCurve } from "./edit.ts";

export { resolveCefExecutable, cefSupportsIsolatedRoot, CefInstallationError } from "./cef-render.ts";
export { detectVulkanScenes, parseVulkanSceneMetadata, vulkanSceneArgs } from "./video-scdet-vulkan.ts";
export type { VulkanSceneOptions, VulkanSceneCut } from "./video-scdet-vulkan.ts";

export { generateProxy, ProxyError } from "./proxy.ts";
export type { ProxyOptions, ProxyResult, ProxyRoute } from "./proxy.ts";
export { createVideoThumbnailer } from "./thumbnail.ts";
export { createIphoneReview } from "./iphone-review.ts";
