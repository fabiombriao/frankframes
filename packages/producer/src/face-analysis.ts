// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { dirname, extname, join } from "node:path";
import { assetPath, resolveChrome } from "@frankframes/engine";
import puppeteer, { type Browser } from "puppeteer-core";
import type { FaceSample } from "./face-tracks.ts";
import { BrowserDecoderEvidence } from "./browser-decoder-evidence.ts";
import { batchFaceVideoPackets, indexFaceVideo, type FaceVideoPackets } from "./face-video-packets.ts";
import { resolveFfmpeg } from "./ffmpeg.ts";
import { withExclusiveVideoWork, withVideoGpuSlot } from "./gpu-slot.ts";

const MODEL = "blaze_face_full_range.tflite";
const MODEL_URL = "https://huggingface.co/litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range/resolve/6bc74b6a14695b84caafcfb763b14ee633f02f60/" + MODEL;
const MODEL_SHA256 = "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b";
const hash = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
type FaceApi = Pick<typeof import("@mediapipe/tasks-vision"), "FaceDetector" | "FilesetResolver">;

const ANALYSIS_HTML = `<!doctype html><title>FrankFrames</title>
<script type="module">
import { FaceDetector, FilesetResolver } from "/vision.mjs";
globalThis.__ffFaceApi = { FaceDetector, FilesetResolver };
</script>`;

async function loadModel(signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const file = assetPath("models", "face", MODEL);
  try {
    const data = await readFile(file);
    if (hash(data) === MODEL_SHA256) return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const timeout = AbortSignal.timeout(60_000);
  const response = await fetch(MODEL_URL, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error("modelo BlazeFace: HTTP " + response.status);
  const data = Buffer.from(await response.arrayBuffer());
  if (hash(data) !== MODEL_SHA256) throw new Error("SHA-256 do modelo BlazeFace não confere");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
  return data;
}

export async function serveVisionAnalysis(input: string, model: Buffer, html: string) {
  const module = createRequire(import.meta.url).resolve("@mediapipe/tasks-vision");
  const base = dirname(module);
  const wasm = join(base, "wasm");
  const routes = new Map((await readdir(wasm)).map((name) => ["/wasm/" + name, join(wasm, name)]));
  routes.set("/vision.mjs", join(base, "vision_bundle.mjs"));
  routes.set("/video", input);
  const files = new Map(await Promise.all([...routes].map(async ([key, path]) => [key, {
    path,
    size: (await stat(path)).size,
    mime: key === "/video" ? (extname(path).toLowerCase() === ".webm" ? "video/webm" : "video/mp4")
      : path.endsWith(".wasm") ? "application/wasm" : "text/javascript",
  }] as const)));
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    if (request.url === "/model") {
      response.writeHead(200, { "Content-Type": "application/octet-stream" }).end(model);
      return;
    }
    const file = files.get(request.url ?? "");
    if (file === undefined) { response.writeHead(404).end(); return; }
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
    const start = range === null ? 0 : Number(range[1]);
    const end = range === null || !range[2] ? file.size - 1 : Math.min(file.size - 1, Number(range[2]));
    if (start > end || (request.headers.range !== undefined && range === null)) {
      response.writeHead(416, { "Content-Range": "bytes */" + file.size }).end();
      return;
    }
    response.writeHead(range === null ? 200 : 206, {
      "Content-Type": file.mime, "Accept-Ranges": "bytes", "Content-Length": end - start + 1,
      ...(range === null ? {} : { "Content-Range": "bytes " + start + "-" + end + "/" + file.size }),
    });
    if (request.method === "HEAD") { response.end(); return; }
    const stream = createReadStream(file.path, { start, end });
    response.on("close", () => stream.destroy());
    stream.on("error", (error) => response.destroy(error));
    stream.pipe(response);
  });
  await new Promise<void>((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("servidor de análise sem porta");
  return {
    url: "http://127.0.0.1:" + address.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((accept, reject) => server.close((error) => error == null ? accept() : reject(error)));
    },
  };
}

export interface FaceAnalysis {
  aspect: number;
  duration: number;
  adapter: string;
  videoDecoder?: string;
  samples: FaceSample[];
}

const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_MAX_BYTES = 16 * 1024 * 1024;

function validAnalysis(value: unknown): value is FaceAnalysis {
  if (typeof value !== "object" || value === null) return false;
  const item = value as FaceAnalysis;
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  return finite(item.aspect) && item.aspect > 1 && finite(item.duration) && item.duration > 0 &&
    typeof item.adapter === "string" && item.adapter.length > 0 && Array.isArray(item.samples) && item.samples.length === Math.ceil(item.duration / 0.25) &&
    item.samples.every((sample, index) => sample !== null && typeof sample === "object" && finite(sample.time) &&
      sample.time === index * 0.25 && Array.isArray(sample.faces) && sample.faces.every((face) =>
        face !== null && typeof face === "object" && finite(face.x) && finite(face.y) &&
        finite(face.width) && face.width > 0 && finite(face.height) && face.height > 0 &&
        finite(face.score) && face.score >= 0 && face.score <= 1));
}

// Amostras limitam o I/O; metadados conferidos nas duas pontas detectam corridas observáveis.
export async function identifyFaceSource(input: string): Promise<string> {
  const path = await realpath(input);
  const handle = await open(path, "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error("fonte da análise precisa ser um arquivo");
    const metadata = (info: typeof before) => JSON.stringify([String(info.dev), String(info.ino), String(info.size), String(info.mtimeNs), String(info.ctimeNs)]);
    const size = Number(before.size);
    if (!Number.isSafeInteger(size)) throw new Error("fonte da análise é grande demais");
    const length = Math.min(size, 64 * 1024);
    const positions = [...new Set([0, Math.floor((size - length) / 2), size - length])];
    const digest = createHash("sha256");
    for (const position of positions) {
      const buffer = Buffer.alloc(length);
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
        if (bytesRead === 0) throw new Error("fonte mudou durante análise facial");
        offset += bytesRead;
      }
      digest.update(buffer);
    }
    const after = await handle.stat({ bigint: true });
    const current = await stat(path, { bigint: true });
    if (metadata(before) !== metadata(after) || metadata(before) !== metadata(current) || await realpath(input) !== path) {
      throw new Error("fonte mudou durante análise facial");
    }
    return JSON.stringify([path, metadata(before), digest.digest("hex")]);
  } finally { await handle.close(); }
}

export function createFaceAnalyzer(deps: {
  modelId: string;
  analyze: (input: string, start: number, duration?: number, signal?: AbortSignal) => Promise<FaceAnalysis>;
  checkGpu: (signal?: AbortSignal) => Promise<string>;
  cacheDir?: string;
}) {
  const pending = new Map<string, { promise: Promise<FaceAnalysis>; controller: AbortController; users: number; settled: boolean }>();
  const cacheDir = deps.cacheDir ?? assetPath("cache", "face-analysis");
  return async (input: string, start: number, requestedDuration?: number, signal?: AbortSignal): Promise<FaceAnalysis> => {
    signal?.throwIfAborted();
    if (!Number.isFinite(start) || (requestedDuration !== undefined && !Number.isFinite(requestedDuration))) {
      throw new Error("início e duração precisam ser finitos");
    }
    const identity = await identifyFaceSource(input);
    signal?.throwIfAborted();
    const key = hash(Buffer.from(JSON.stringify(["face-v3", identity, extname(input).toLowerCase(), start, requestedDuration ?? null, deps.modelId])));
    const file = join(cacheDir, key + ".json");
    let cached: FaceAnalysis | undefined;
    try {
      const info = await stat(file);
      if (info.size <= CACHE_MAX_BYTES && Date.now() - info.mtimeMs <= CACHE_MAX_AGE_MS) {
        const value: unknown = JSON.parse(await readFile(file, "utf8"));
        if (validAnalysis(value)) cached = value;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    signal?.throwIfAborted();
    if (cached !== undefined) {
      const adapter = await deps.checkGpu(signal);
      signal?.throwIfAborted();
      if (await identifyFaceSource(input) !== identity) throw new Error("fonte mudou durante análise facial");
      signal?.throwIfAborted();
      return { ...cached, adapter };
    }
    let work = pending.get(key);
    if (work === undefined) {
      const controller = new AbortController();
      const promise = (async () => {
        const result = await deps.analyze(input, start, requestedDuration, controller.signal);
        controller.signal.throwIfAborted();
        if (await identifyFaceSource(input) !== identity) throw new Error("fonte mudou durante análise facial");
        controller.signal.throwIfAborted();
        await mkdir(cacheDir, { recursive: true });
        const temporary = join(cacheDir, key + "." + randomUUID() + ".tmp");
        try {
          await writeFile(temporary, JSON.stringify(result), { flag: "wx" });
          controller.signal.throwIfAborted();
          await rename(temporary, file);
        } finally { await rm(temporary, { force: true }); }
        return result;
      })();
      work = { promise, controller, users: 0, settled: false };
      pending.set(key, work);
      const finished = work;
      void promise.then(() => { finished.settled = true; if (pending.get(key) === finished) pending.delete(key); }, () => { finished.settled = true; if (pending.get(key) === finished) pending.delete(key); });
    }
    const selected = work;
    selected.users++;
    let result: FaceAnalysis;
    try {
      result = signal === undefined ? await selected.promise : await new Promise<FaceAnalysis>((resolve, reject) => {
        const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
        if (signal.aborted) { abort(); return; }
        signal.addEventListener("abort", abort, { once: true });
        void selected.promise.then(value => { signal.removeEventListener("abort", abort); resolve(value); }, error => { signal.removeEventListener("abort", abort); reject(error); });
      });
    } finally {
      selected.users--;
      if (selected.users === 0 && !selected.settled) {
        if (pending.get(key) === selected) pending.delete(key);
        selected.controller.abort();
        // O último solicitante só retorna depois que o trabalho liberar browser e servidor.
        try { await selected.promise; } catch { /* ignora-erro: o erro original ou o cancelamento já foi entregue ao solicitante */ }
      }
    }
    signal?.throwIfAborted();
    if (await identifyFaceSource(input) !== identity) throw new Error("fonte mudou durante análise facial");
    signal?.throwIfAborted();
    return structuredClone(result);
  };
}

const analyzeFacesWithHardware = createFaceAnalyzer({
  modelId: MODEL_SHA256 + ":webcodecs-v1",
  analyze: analyzeHardwareSnapshot,
  checkGpu: checkHardwareGpu,
});

export async function analyzeFaces(input: string, start: number, duration?: number, signal?: AbortSignal): Promise<FaceAnalysis & { videoDecoder: string }> {
  return withVideoGpuSlot(() => withExclusiveVideoWork(async () => {
    const result = await analyzeFacesWithHardware(input, start, duration, signal);
    if (typeof result.videoDecoder !== "string" || !result.videoDecoder) throw new Error("decodificação de hardware sem evidência");
    return { ...result, videoDecoder: result.videoDecoder };
  }, signal), signal);
}

export function closeBrowserOnAbort(browser: Browser, signal?: AbortSignal): () => Promise<void> {
  let closing: Promise<void> | undefined;
  const close = () => closing ??= browser.close();
  const abort = () => { void close().catch(() => undefined); }; // ignora-erro: fechar o browser no aborto não tem como reportar ao chamador
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  return async () => {
    signal?.removeEventListener("abort", abort);
    if (closing !== undefined) await closing;
    else if (browser.connected) await close();
  };
}

async function checkHardwareGpu(signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const chrome = await resolveChrome();
  if (!chrome.pinned) throw new Error("rastreio acelerado exige o Chrome pinado do FrankFrames");
  const browser = await puppeteer.launch({
    executablePath: chrome.path, headless: "shell",
    args: ["--disable-software-rasterizer", "--disable-background-networking",
      ...(process.platform === "win32" ? ["--use-angle=d3d11"] : ["--enable-gpu"])],
  });
  const close = closeBrowserOnAbort(browser, signal);
  try {
    signal?.throwIfAborted();
    const page = await browser.newPage();
    return await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const debug = gl?.getExtension("WEBGL_debug_renderer_info");
      const adapter = debug == null ? "" : String(gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL));
      if (!adapter || /swiftshader|llvmpipe|software|basic render/i.test(adapter)) {
        throw new Error("rastreio precisa de WebGL2 com GPU de hardware");
      }
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      return adapter;
    });
  } finally {
    await close();
  }
}

async function analyzeHardwareSnapshot(input: string, start: number, duration?: number, signal?: AbortSignal): Promise<FaceAnalysis> {
  const chrome = await resolveChrome();
  if (!chrome.pinned) throw new Error("rastreio acelerado exige o Chrome pinado do FrankFrames");
  const { ffprobe } = await resolveFfmpeg();
  const source = await indexFaceVideo(ffprobe, input, start, duration, signal);
  const { description, ...config } = source.config;
  const bytes = description instanceof Uint8Array ? Array.from(description) : undefined;
  const model = await loadModel(signal);
  signal?.throwIfAborted();
  const server = await serveVisionAnalysis(input, model, ANALYSIS_HTML);
  try {
    signal?.throwIfAborted();
    const browser = await puppeteer.launch({
      executablePath: chrome.path, headless: "shell",
      args: ["--disable-software-rasterizer", "--disable-background-networking",
        ...(process.platform === "win32" ? ["--use-angle=d3d11"] : ["--enable-gpu"])],
    });
    const close = closeBrowserOnAbort(browser, signal);
    try {
      signal?.throwIfAborted();
      const page = await browser.newPage();
      await page.goto(server.url);
      const session = await page.createCDPSession();
      const players = new Map<string, BrowserDecoderEvidence>();
      session.on("Media.playerPropertiesChanged", event => {
        let evidence = players.get(event.playerId);
        if (!evidence) {
          evidence = new BrowserDecoderEvidence(event.playerId);
          players.set(event.playerId, evidence);
        }
        evidence.observe(event);
      });
      await session.send("Media.enable");
      const { packets, ...metadata } = source;
      const batches = batchFaceVideoPackets(packets);
      const result = await page.evaluate(detectHardwareFrames, { ...metadata, config, batches }, bytes);
      signal?.throwIfAborted();
      const decoders = [...players.values()].map(player => player.result()).filter(evidence => evidence.state !== "unknown" || evidence.decoder);
      if (decoders.length !== 1 || decoders[0]!.state !== "hardware" || !decoders[0]!.decoder) {
        throw new Error("decodificação de hardware sem evidência no player: " + JSON.stringify(decoders));
      }
      return { ...result, videoDecoder: decoders[0]!.decoder };
    } finally {
      await close();
    }
  } finally {
    await server.close();
  }
}

/** Esta função roda isoladamente no Chromium e deve manter todas as dependências no seu próprio escopo. */
async function detectHardwareFrames(source: Omit<FaceVideoPackets, "packets"> & {
  batches: ReturnType<typeof batchFaceVideoPackets>;
}, description?: number[]): Promise<FaceAnalysis> {
  const gl = document.createElement("canvas").getContext("webgl2");
  const debug = gl?.getExtension("WEBGL_debug_renderer_info");
  const adapter = debug ? String(gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : "";
  if (!adapter || /swiftshader|llvmpipe|software|basic render/i.test(adapter)) throw new Error("rastreio precisa de WebGL2 com GPU de hardware");
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  const config: VideoDecoderConfig = {
    ...source.config,
    hardwareAcceleration: "prefer-hardware",
    ...(description ? { description: Uint8Array.from(description) } : {}),
  };
  if (typeof VideoDecoder === "undefined" || !(await VideoDecoder.isConfigSupported(config)).supported) {
    throw new Error("o Chromium não oferece decodificação de hardware para " + config.codec);
  }
  const api = (globalThis as typeof globalThis & { __ffFaceApi?: FaceApi }).__ffFaceApi;
  if (!api) throw new Error("não foi possível carregar o módulo local de detecção");
  const detector = await api.FaceDetector.createFromOptions(await api.FilesetResolver.forVisionTasks("/wasm"), {
    baseOptions: { delegate: "GPU", modelAssetPath: "/model" },
    runningMode: "VIDEO", minDetectionConfidence: 0.45, minSuppressionThreshold: 0.3,
  });
  const samples: FaceSample[] = [];
  const expected = Math.ceil(source.duration / 0.25);
  let previous: VideoFrame | undefined;
  let aspect = 0;
  let failure: unknown;
  let resume: (() => void) | undefined;
  const sample = (frame: VideoFrame) => {
    const index = samples.length;
    aspect = frame.displayWidth / frame.displayHeight;
    const detections = detector.detectForVideo(frame, index * 250).detections;
    const faces = detections.flatMap(({ boundingBox: box, categories }) => !box ? [] : [{
      x: box.originX / frame.displayWidth, y: box.originY / frame.displayHeight,
      width: box.width / frame.displayWidth, height: box.height / frame.displayHeight,
      score: categories[0]?.score ?? 0,
    }]);
    samples.push({ time: index * 0.25, faces });
  };
  const decoder = new VideoDecoder({
    error: error => {
      failure ??= error;
      resume?.();
    },
    output: frame => {
      try {
        if (failure === undefined) {
          while (samples.length < expected && source.firstTimestamp + samples.length * 250_000 < frame.timestamp) {
            sample(previous ?? frame);
          }
        }
      } catch (error) {
        failure ??= error;
        resume?.();
      } finally {
        previous?.close();
        previous = frame;
      }
    },
  });
  const dequeued = () => resume?.();
  decoder.addEventListener("dequeue", dequeued);
  try {
    decoder.configure(config);
    for (const batch of source.batches) {
      if (failure !== undefined) throw failure;
      if (samples.length === expected) break;
      const response = await fetch("/video", { headers: { Range: `bytes=${batch.offset}-${batch.end - 1}` } });
      const data = await response.arrayBuffer();
      if (response.status !== 206 || data.byteLength !== batch.end - batch.offset) {
        throw new Error("leitura incompleta dos pacotes de vídeo");
      }
      for (const packet of batch.packets) {
        while (decoder.decodeQueueSize >= 12 && failure === undefined) {
          await new Promise<void>(resolve => { resume = resolve; });
          resume = undefined;
        }
        if (failure !== undefined) throw failure;
        if (samples.length === expected) break;
        const bytes = new Uint8Array(data, packet.offset - batch.offset, packet.size);
        decoder.decode(new EncodedVideoChunk({ type: packet.type, timestamp: packet.timestamp, data: bytes }));
      }
    }
    await decoder.flush();
    if (failure !== undefined) throw failure;
    if (!previous) throw new Error("o decoder de hardware não produziu quadros");
    while (samples.length < expected) sample(previous);
    return { aspect, duration: source.duration, adapter, samples };
  } finally {
    decoder.removeEventListener("dequeue", dequeued);
    previous?.close();
    if (decoder.state !== "closed") decoder.close();
    detector.close();
  }
}
