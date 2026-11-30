// FrankFrames — proprietário. Ver LICENSE na raiz.
// Experimento: não integra o Studio nem altera a rota de áudio existente.
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { resolveFfmpeg } from "@frankframes/producer";
import { peaksFromPcm } from "../packages/cli/src/studio-waveform.ts";

const input = process.argv[2];
if (!input) throw new Error("Uso: node scripts/bench-waveform-webgpu.ts <mídia>");
const start = performance.now();
const { ffmpeg } = await resolveFfmpeg();
const decoded = spawnSync(ffmpeg, ["-v", "error", "-nostdin", "-i", resolve(input), "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
if (decoded.status !== 0) throw new Error("Falha ao decodificar o áudio para o experimento.");
const pcm = decoded.stdout;
const decodedAt = performance.now();
const reference = peaksFromPcm(pcm, 80);
if (!reference.length) throw new Error("Áudio curto demais para produzir um pico de 10 ms.");
if (reference.length > 65535 * 64) throw new Error("Áudio excede o limite do experimento WebGPU em uma única execução.");
const referenceAt = performance.now();
const server = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end("<!doctype html><title>Experimento local</title>"); });
await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", () => done()); });
let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
try {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Porta local indisponível.");
  browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true,
    args: ["--no-sandbox", "--enable-unsafe-webgpu", "--use-angle=d3d11", "--ignore-gpu-blocklist"] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${address.port}/`);
  const setupAt = performance.now();
  const result = await page.evaluate(async ({ encoded, count }) => {
    const gpu = (navigator as any).gpu;
    if (!gpu) throw new Error("WebGPU indisponível.");
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("Adaptador WebGPU indisponível.");
    const info = adapter.info;
    const name = [info?.vendor, info?.architecture, info?.device, info?.description].filter(Boolean).join(" ");
    if (!/nvidia/i.test(name) || /swiftshader|software/i.test(name) || adapter.isFallbackAdapter === true) throw new Error("NVIDIA física não comprovada: " + name);
    const device = await adapter.requestDevice();
    device.pushErrorScope("validation");
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const size = Math.max(4, Math.ceil(bytes.length / 4) * 4);
    const data = new Uint8Array(size); data.set(bytes);
    const source = device.createBuffer({ size, usage: 128 | 8 });
    const output = device.createBuffer({ size: Math.max(4, count * 4), usage: 128 | 4 });
    const result = device.createBuffer({ size: Math.max(4, count * 4), usage: 1 | 8 });
    const shader = device.createShaderModule({ code: `
      @group(0) @binding(0) var<storage,read> pcm: array<u32>;
      @group(0) @binding(1) var<storage,read_write> peaks: array<u32>;
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
        let peak = id.x; if (peak >= arrayLength(&peaks)) { return; }
        var maxv = 0u;
        for (var i=0u; i<80u; i++) {
          let n=peak*80u+i; let packed=pcm[n/2u];
          let sample=select(i32(packed << 16u) >> 16, i32(packed) >> 16, (n & 1u)==1u);
          maxv=max(maxv,u32(abs(sample)));
        }
        peaks[peak]=min(255u,(maxv*255u+16383u)/32767u);
      }` });
    const pipeline = await device.createComputePipelineAsync({ layout: "auto", compute: { module: shader, entryPoint: "main" } });
    const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: source } }, { binding: 1, resource: { buffer: output } }] });
    const started = performance.now();
    device.queue.writeBuffer(source, 0, data);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass(); pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(Math.ceil(count / 64)); pass.end();
    encoder.copyBufferToBuffer(output, 0, result, 0, count * 4); device.queue.submit([encoder.finish()]);
    await result.mapAsync(1);
    const peaks = Array.from(new Uint32Array(result.getMappedRange().slice(0, count * 4)));
    const elapsedMs = performance.now() - started;
    const validationError = await device.popErrorScope();
    if (validationError) throw new Error("WebGPU recusou o cálculo: " + validationError.message);
    result.unmap(); source.destroy(); output.destroy(); result.destroy(); device.destroy();
    return { name, peaks, elapsedMs };
  }, { encoded: pcm.toString("base64"), count: reference.length });
  const mismatches = reference.reduce((n, value, i) => n + Number(value !== result.peaks[i]), 0);
  console.log(JSON.stringify({ adapter: result.name, audioBytes: pcm.length, peaks: reference.length, mismatches,
    decodeMs: Math.round(decodedAt - start), cpuReferenceMs: Math.round(referenceAt - decodedAt),
    browserSetupMs: Math.round(setupAt - referenceAt), gpuUploadComputeReadbackMs: Math.round(result.elapsedMs),
    totalMs: Math.round(performance.now() - start), note: "Protótipo: PCM foi decodificado na CPU, serializado e enviado ao navegador; não mede VRAM ou CPU do FFmpeg." }));
  if (mismatches) throw new Error("Picos GPU diferem da referência.");
} finally {
  if (browser) await browser.close();
  await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()));
}
