// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { assetPath, resolveChrome } from "@frankframes/engine";
import type { Fps } from "@frankframes/contract";
import puppeteer from "puppeteer-core";
import { BrowserDecoderEvidence } from "./browser-decoder-evidence.ts";
import { closeBrowserOnAbort, serveVisionAnalysis } from "./face-analysis.ts";
import { batchFaceVideoPackets, indexFaceVideo } from "./face-video-packets.ts";

const modelName = "selfie_segmenter.tflite";
const modelHash = "191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b";
const modelSource = "https://huggingface.co/litert-community/MediaPipe-ImageSegmenter-Selfie-Square/resolve/051d3732aad8fd018433520029e00ade7463aaea/" + modelName;
const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
const html = '<!doctype html><script type="module">import {ImageSegmenter,FilesetResolver} from "/vision.mjs";window.ffVision={ImageSegmenter,FilesetResolver};</script>';

async function loadMaskModel(signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const file = assetPath("models", "segmentation", modelName);
  try {
    const saved = await readFile(file);
    if (hash(saved) === modelHash) return saved;
    throw new Error("SHA-256 do modelo local de remoção de fundo não confere");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const timeout = AbortSignal.timeout(45_000);
  const response = await fetch(modelSource, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error("download do segmentador retornou HTTP " + response.status);
  const model = Buffer.from(await response.arrayBuffer());
  if (hash(model) !== modelHash) throw new Error("SHA-256 do modelo de remoção de fundo não confere");
  const temporary = file + "-" + randomUUID();
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(temporary, model, { flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  return model;
}

interface MaskInput {
  batches: ReturnType<typeof batchFaceVideoPackets>;
  config: VideoDecoderConfig;
  description?: number[];
  fps: number;
  count: number;
}

interface MaskPacket { index: number; data: number[] }

export function matteHeader(fps: Fps, count: number): Buffer {
  const header = Buffer.alloc(32);
  header.write("DKIF");
  header.writeUInt16LE(32, 6);
  header.write("AV01", 8);
  header.writeUInt16LE(256, 12);
  header.writeUInt16LE(256, 14);
  header.writeUInt32LE(fps.num, 16);
  header.writeUInt32LE(fps.den, 20);
  header.writeUInt32LE(count, 24);
  return header;
}

async function segmentFrames(source: MaskInput): Promise<void> {
  const env = globalThis as typeof globalThis & {
    ffVision?: Pick<typeof import("@mediapipe/tasks-vision"), "ImageSegmenter" | "FilesetResolver">;
    ffWriteMask?: (packets: MaskPacket[]) => Promise<void>;
  };
  const runtime = env.ffVision;
  const writeMask = env.ffWriteMask;
  if (runtime === undefined || writeMask === undefined) throw new Error("runtime local do segmentador indisponível");
  const canvas = new OffscreenCanvas(256, 256);
  const gl = canvas.getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const adapter = info ? String(gl?.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  if (!gl || !adapter.includes("NVIDIA") || /swiftshader|llvmpipe|software|basic render/i.test(adapter)) {
    throw new Error("remoção de fundo exige WebGL2 de hardware");
  }
  const program = gl.createProgram();
  const vertex = "#version 300 es\nout vec2 uv;\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);uv=p;gl_Position=vec4(2.0*p-1.0,0.0,1.0);}";
  const fragment = "#version 300 es\nprecision highp float;\nin vec2 uv;uniform sampler2D matte;out vec4 color;\nvoid main(){float v=texture(matte,uv).r;color=vec4(v,v,v,1.0);}";
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("não foi possível criar o shader da máscara");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader da máscara inválido");
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "programa da máscara inválido");
  const sampler = gl.getUniformLocation(program, "matte");
  const segmenter = await runtime.ImageSegmenter.createFromOptions(await runtime.FilesetResolver.forVisionTasks("/wasm"), {
    baseOptions: { delegate: "GPU", modelAssetPath: "/model" }, canvas, runningMode: "VIDEO",
    outputCategoryMask: false, outputConfidenceMasks: true,
  });
  let submitted = 0;
  let encoded = 0;
  let writing = 0;
  let failure: unknown;
  let resume: (() => void) | undefined;
  let queue = Promise.resolve();
  const onError = (error: unknown) => { failure ??= error; resume?.(); };
  const notify = () => resume?.();
  const pending: MaskPacket[] = [];
  const flushPackets = () => {
    if (!pending.length) return;
    const batch = pending.splice(0, pending.length);
    writing += batch.length;
    queue = queue.then(async () => {
      if (failure === undefined) await writeMask(batch);
    }).catch(onError).finally(() => { writing -= batch.length; notify(); });
  };
  const encoder = new VideoEncoder({
    error: onError,
    output: chunk => {
      const index = Math.round(chunk.timestamp * source.fps / 1e6);
      if (index !== encoded++) { onError(new Error("ordem inesperada dos quadros da máscara")); return; }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      pending.push({ index, data: Array.from(data) });
      if (pending.length >= 8) flushPackets();
    },
  });
  const decoder = new VideoDecoder({
    error: onError,
    output: frame => {
      try {
        if (failure !== undefined) return;
        if (submitted >= source.count) throw new Error("a fonte da máscara tem mais quadros que o intervalo");
        // A fonte temporária é CFR. Cada saída ocupa a mesma posição no ramo de vídeo.
        const index = submitted;
        segmenter.segmentForVideo(frame, index * 1000 / source.fps, result => {
          const mask = result.confidenceMasks?.[0];
          if (!mask?.hasWebGLTexture() || mask.hasFloat32Array() || mask.hasUint8Array()) {
            throw new Error("a máscara do segmentador não ficou na GPU");
          }
          // O segmentador pode ajustar o framebuffer ao tamanho do vídeo.
          if (canvas.width !== 256) canvas.width = 256;
          if (canvas.height !== 256) canvas.height = 256;
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, 256, 256);
          gl.disable(gl.SCISSOR_TEST);
          gl.disable(gl.BLEND);
          gl.useProgram(program);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, mask.getAsWebGLTexture());
          gl.uniform1i(sampler, 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          if (gl.getError() !== gl.NO_ERROR) throw new Error("falha ao compor a máscara WebGL");
          const packet = new VideoFrame(canvas, { timestamp: Math.round(index * 1e6 / source.fps) });
          try { encoder.encode(packet, { keyFrame: index === 0 }); } finally { packet.close(); }
          submitted++;
        });
      } catch (error) { onError(error); }
      finally { frame.close(); }
    },
  });
  decoder.addEventListener("dequeue", notify);
  encoder.addEventListener("dequeue", notify);
  try {
    const config: VideoEncoderConfig = {
      codec: "av01.0.04M.08", width: 256, height: 256, bitrate: 1_000_000, framerate: source.fps,
      hardwareAcceleration: "prefer-hardware", latencyMode: "realtime",
    };
    encoder.configure(config);
    decoder.configure({ ...source.config, ...(source.description === undefined ? {} : { description: Uint8Array.from(source.description) }) });
    for (const batch of source.batches) {
      if (failure !== undefined) throw failure;
      const response = await fetch("/video", { headers: { Range: "bytes=" + batch.offset + "-" + (batch.end - 1) } });
      const data = await response.arrayBuffer();
      if (response.status !== 206 || data.byteLength !== batch.end - batch.offset) throw new Error("leitura incompleta dos pacotes para segmentação");
      for (const packet of batch.packets) {
        while (failure === undefined && (decoder.decodeQueueSize >= 8 || encoder.encodeQueueSize >= 8 || writing >= 32)) {
          await new Promise<void>(resolve => { resume = resolve; });
          resume = undefined;
        }
        if (failure !== undefined) throw failure;
        decoder.decode(new EncodedVideoChunk({ type: packet.type, timestamp: packet.timestamp, data: new Uint8Array(data, packet.offset - batch.offset, packet.size) }));
      }
    }
    await decoder.flush();
    if (failure !== undefined) throw failure;
    await encoder.flush();
    flushPackets();
    await queue;
    if (failure !== undefined) throw failure;
    if (submitted !== source.count || encoded !== source.count) throw new Error("a máscara não tem a mesma quantidade de quadros do vídeo");
  } finally {
    if (decoder.state !== "closed") decoder.close();
    if (encoder.state !== "closed") encoder.close();
    segmenter.close();
  }
}

export async function generatePersonMatte(ffprobe: string, input: string, output: string, fps: Fps, count: number, signal?: AbortSignal): Promise<void> {
  const chrome = await resolveChrome();
  if (!chrome.pinned) throw new Error("remoção de fundo acelerada exige o Chromium pinado do FrankFrames");
  const source = await indexFaceVideo(ffprobe, input, 0, undefined, signal, true);
  const model = await loadMaskModel(signal);
  const server = await serveVisionAnalysis(input, model, html);
  try {
    signal?.throwIfAborted();
    const browser = await puppeteer.launch({
      executablePath: chrome.path, headless: "shell", args: ["--disable-software-rasterizer", "--disable-background-networking", "--use-angle=d3d11"],
      ...(signal ? { signal } : {}),
    });
    const close = closeBrowserOnAbort(browser, signal);
    try {
      const page = await browser.newPage();
      const session = await page.createCDPSession();
      const decoders = new Map<string, BrowserDecoderEvidence>();
      const encoders = new Map<string, { name?: string; platform?: boolean; software?: boolean }>();
      session.on("Media.playerPropertiesChanged", event => {
        const decoder = decoders.get(event.playerId) ?? new BrowserDecoderEvidence(event.playerId);
        decoder.observe(event);
        decoders.set(event.playerId, decoder);
        const encoder = encoders.get(event.playerId) ?? {};
        for (const property of event.properties) {
          if (property.name === "kVideoEncoderName") encoder.name = property.value.replace(/^"|"$/g, "");
          if (property.name === "kIsPlatformVideoEncoder") {
            encoder.platform = property.value === "true";
            if (!encoder.platform) encoder.software = true;
          }
        }
        encoders.set(event.playerId, encoder);
      });
      await session.send("Media.enable");
      const file = await open(output, "wx");
      try {
        await file.writeFile(matteHeader(fps, count));
        let frames = 0;
        await page.exposeFunction("ffWriteMask", async (packets: MaskPacket[]) => {
          signal?.throwIfAborted();
          const chunk = packets.flatMap(({ index, data }) => {
            if (index !== frames++ || index >= count || !data.length) throw new Error("stream da máscara inválido");
            const header = Buffer.alloc(12);
            header.writeUInt32LE(data.length);
            header.writeBigUInt64LE(BigInt(index), 4);
            return [header, Buffer.from(data)];
          });
          await file.writeFile(Buffer.concat(chunk));
        });
        await page.goto(server.url);
        await page.waitForFunction(() => "ffVision" in globalThis, { signal });
        const { description, ...config } = source.config;
        await page.evaluate(segmentFrames, {
          batches: batchFaceVideoPackets(source.packets), config,
          ...(description instanceof Uint8Array ? { description: Array.from(description) } : {}),
          fps: fps.num / fps.den, count,
        });
        const timeLimit = Date.now() + 2000;
        const hardwareEncoder = () => [...encoders.values()].some(e => e.platform && e.name === "D3D12VideoEncodeAccelerator");
        const hardwareDecoder = () => [...decoders.values()].some(d => d.result().state === "hardware");
        while ((!hardwareEncoder() || !hardwareDecoder()) && Date.now() < timeLimit) await setTimeout(30, undefined, { signal });
        if (frames !== count || !hardwareEncoder() || !hardwareDecoder() || [...encoders.values()].some(e => e.software) ||
            [...decoders.values()].some(d => d.result().state === "software")) {
          throw new Error("decodificação e codificação de hardware da máscara não comprovadas");
        }
      } finally { await file.close(); }
    } finally { await close(); }
  } finally { await server.close(); }
}

export function matteCompositeShader(strength: number, overlay: boolean): string {
  const level = (strength / 100).toFixed(6);
  return [
    "//!HOOK MAIN", "//!BIND HOOKED",
    "vec4 hook() {",
    "    vec2 p = HOOKED_pos;",
    "    vec4 color = HOOKED_tex(vec2(0.5 * p.x, p.y));",
    "    float matte = HOOKED_tex(vec2(0.5 + 0.5 * p.x, p.y)).r;",
    "    float coverage = mix(1.0, smoothstep(0.28, 0.72, matte), " + level + ");",
    "    return " + (overlay ? "vec4(color.rgb, color.a * coverage);" : "vec4(color.rgb * coverage, color.a);"),
    "}", "",
  ].join("\n");
}
