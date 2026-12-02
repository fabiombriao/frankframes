// FrankFrames — proprietário. Ver LICENSE na raiz.
export { CLOCK_SOURCE, injectClock } from "./clock.ts";
export { ENGINE_DIAGNOSTIC_CODES } from "./diagnostic-codes.ts";
export { injectionScript, injectEngine } from "./inject.ts";
export { MOTION_SOURCE } from "./motion-runtime.ts";
export type { Injection, PreviewAudioConfig } from "./inject.ts";
export { chromeArgs, gpuFlags } from "./args.ts";
export type { GpuMode, ResolvedGpuMode, Viewport } from "./args.ts";
export { resolveChrome } from "./launch.ts";
export type { ResolvedChrome } from "./launch.ts";
export { assetHome, assetPath } from "./home.ts";
export {
  BROWSER_PINS,
  PINNED_BROWSER_VERSION,
  PLATFORM_ERROR_CODES,
  BrowserPlatformError,
  browserPlatform,
  pinnedBrowser,
  checkPinnedBrowser,
  pinnedBrowserPath,
  fileSha256,
} from "./pin.ts";
export type { BrowserPin, BrowserPlatform } from "./pin.ts";
export type { PinCheck } from "./pin.ts";
export { DEFAULT_FONT, FONT_BASE_URL, expectedFontFiles, fontFaceCss } from "./fonts.ts";
export { FONT_CATALOG, fontFileName } from "./font-catalog.ts";
export type { FontFamily } from "./font-catalog.ts";
export { probeRenderer, resolveGpuMode } from "./probe.ts";
export type { RendererInfo } from "./probe.ts";
export { startServer } from "./server.ts";
export type { ServerFailure, ServerOptions, StaticServer } from "./server.ts";
export { MediaRotationError, cudaOrientationFilters, extractFrames, jpegSize, parseDisplayMatrix, parseVideoProbe, probeAudioDuration, probeDuration, probeVideo, probeVideoDuration, probeVideoWithAudio } from "./media.ts";
export { DEFAULT_FRAME_CACHE_BYTES, evictCache, extractFramesCached, fileDigest, frameCacheKey } from "./cache.ts";
export type { CachedExtraction, FrameCacheOptions } from "./cache.ts";
export type { ExtractOptions, LayeredMediaManifest, MediaManifest, MediaManifestEntry, MediaRotationCode, VideoOrientation, VideoProbe } from "./media.ts";
export { MEDIA_SHIM_SOURCE } from "./media-shim.ts";
export { PREVIEW_UI_SOURCE } from "./preview-ui.ts";
export { PREVIEW_AUDIO_SOURCE } from "./preview-audio.ts";
export { DEFAULT_BATCH_SIZE, captureFramesInParallel, defaultWorkerCount, orderedFeeder, planWorkers, reorderWindow, splitIntoBatches } from "./parallel.ts";
export type { OrderedFeeder } from "./parallel.ts";
export type { ParallelCaptureOptions, WorkerPlan } from "./parallel.ts";
export { BrowserError, FAILURE_ERROR_CODES, classifyFailure, retryOnceIfTransient } from "./failures.ts";
export type { BrowserErrorCode, ClassifiedFailure, FailureKind } from "./failures.ts";
export { openSession, openSessionFor } from "./capture.ts";
export { browserSignalOptions, setHostOwnsSignals } from "./signals.ts";
export type { Session, SessionOptions, SessionTimeouts } from "./capture.ts";
export { cleanupWarning, removeOrWarn, removeTree, warnCleanup } from "./cleanup.ts";
export { hasShaderFailure } from "./shader-errors.ts";
