// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import puppeteer from "puppeteer-core";
import type { Page } from "puppeteer-core";
import { assetHome, chromeArgs, resolveChrome } from "@frankframes/engine";
import type { ExportJob } from "../../packages/cli/src/studio-export.ts";
import { withTempDir } from "../test-support/temp.ts";

const run = promisify(execFile);
const fps = 30;
const seeks = 32;
const playFrames = 120;

function percentile(samples: number[], p: number): number {
  return Number([...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1]!.toFixed(2));
}

async function measure(page: Page, totalFrames: number, seed: number) {
  const result = await page.evaluate(async ({ fps, totalFrames, seeks, playFrames, seed }) => {
    type Engine = {
      seek: (ms: number) => Promise<unknown>;
      startLive: (ms: number) => void;
      stopLive: () => void;
      liveErrors: string[];
    };
    const player = document.querySelector<HTMLIFrameElement>("#player")!;
    const win = player.contentWindow as Window & { __ff: Engine };
    const engine = win.__ff, doc = player.contentDocument!;
    const frameMs = 1000 / fps;
    const paint = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const images = Array.from(doc.querySelectorAll<HTMLImageElement>("img[data-ff-media]"));
    const frameIndex = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
      ? Number(/\/(\d+)\.jpg$/.exec(img.currentSrc)?.[1] ?? -1) : -1;
    if (images.length !== 2) throw new Error("A prévia deve mostrar dois painéis.");
    const frames = images.map(img => ({ width: img.naturalWidth, height: img.naturalHeight }));
    const decode: number[] = [], ready: number[] = [];
    engine.stopLive();
    for (let i = 0; i < seeks; i++) {
      const frame = 1 + ((i * 71 + seed) % (totalFrames - 2));
      const start = performance.now();
      await engine.seek(frame * 1000 / fps);
      decode.push(performance.now() - start);
      await paint();
      if (images.some(img => frameIndex(img) !== frame)) throw new Error("Quadro incorreto no seek " + frame);
      ready.push(performance.now() - start);
    }
    const first = Math.min(totalFrames - playFrames - 1, seed * 3);
    const last = first + playFrames - 1;
    const shown = images.map(() => new Set<number>());
    const paired = new Set<number>();
    await engine.seek(first * 1000 / fps);
    engine.startLive(first * 1000 / fps);
    const start = performance.now();
    await new Promise<void>(resolve => {
      const tick = () => {
        const visible = images.map(frameIndex);
        visible.forEach((index, panel) => { if (index >= first && index <= last) shown[panel]!.add(index); });
        if (visible[0] === visible[1] && visible[0]! >= first && visible[0]! <= last) paired.add(visible[0]!);
        if (performance.now() - start < frameMs * playFrames) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    engine.stopLive();
    if (engine.liveErrors.length) throw new Error(engine.liveErrors.join("\n"));
    return { frames, decode, ready, dropped: shown.map(panel => playFrames - panel.size), droppedPair: playFrames - paired.size };
  }, { fps, totalFrames, seeks, playFrames, seed });
  return { seekSamples: seeks, seekDecodeP50Ms: percentile(result.decode, .5), seekDecodeP95Ms: percentile(result.decode, .95),
    seekPaintP95Ms: percentile(result.ready, .95), panels: result.frames, playFrames, droppedByPanel: result.dropped, droppedBothPanels: result.droppedPair };
}

async function studioState(url: string): Promise<ExportJob> {
  const response = await fetch(new URL("api/export", url));
  if (!response.ok) throw new Error(await response.text());
  return (await response.json() as { job: ExportJob }).job;
}

async function waitExport(url: string, accept: (job: ExportJob) => boolean): Promise<ExportJob> {
  for (let n = 0; n < 1800; n++) {
    const job = await studioState(url);
    if (accept(job)) return job;
    if (job.status !== "running" && job.status !== "queued") throw new Error(JSON.stringify(job));
    await delay(100);
  }
  throw new Error("Exportação não chegou à etapa esperada.");
}

async function deviceMemory(): Promise<number> {
  const { stdout } = await run("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { windowsHide: true, timeout: 2000 });
  return stdout.trim().split(/\s+/).map(Number).reduce((total, value) => total + value, 0);
}

async function underLoad(page: Page, totalFrames: number) {
  const samples: number[] = [];
  const started = performance.now();
  let stopped: number | undefined;
  const observation = measure(page, totalFrames, 27);
  void observation.finally(() => { stopped = performance.now(); }).catch(() => {}); // ignora-erro: o erro da observação é relido em observation abaixo
  while (stopped === undefined) {
    samples.push(await deviceMemory());
    if (stopped === undefined) await delay(250);
  }
  return { metrics: await observation, started, stopped, peakVramMiB: Math.max(...samples) };
}

const { values } = parseArgs({ options: { source: { type: "string" }, out: { type: "string" },
  faces: { type: "string" }, "face-seconds": { type: "string" }, seconds: { type: "string", default: "20" } } });
const seconds = Number(values.seconds);
const faceSeconds = Number(values["face-seconds"] ?? seconds);
if (!values.source || !values.out || !Number.isInteger(seconds) || seconds < 8 || seconds > 60 ||
    !Number.isFinite(faceSeconds) || faceSeconds <= 0) {
  throw new Error("Uso: --source VÍDEO --out JSON_NOVO [--seconds 8 a 60] [--faces MP4_HORIZONTAL --face-seconds N]. A fonte do player deve cobrir seconds + 2 s.");
}
const home = assetHome(), input = resolve(values.source), output = resolve(values.out);
const faces = values.faces ? resolve(values.faces) : undefined;
const report = await withTempDir("ff-bench-studio-proxy-", async dir => {
  const labHome = join(dir, "home");
  await mkdir(labHome);
  for (const folder of ["browsers", "cef", "ffmpeg", "fonts", ...(faces ? ["models"] : [])]) {
    await symlink(join(home, folder), join(labHome, folder), process.platform === "win32" ? "junction" : "dir");
  }
  process.env.FRANKFRAMES_HOME = labHome;
  const [{ startStudio }, { analyzeFaces, resolveFfmpeg }, { compareA001Quality }] = await Promise.all([
    import("../../packages/cli/src/studio-server.ts"), import("@frankframes/producer"), import("./a001-quality.ts"),
  ]);
  const ext = extname(input).toLowerCase();
  if (![".mp4", ".mov"].includes(ext)) throw new Error("Use MP4 ou MOV.");
  const src = "assets/source" + ext, source = join(dir, src), entry = join(dir, "index.html");
  await mkdir(join(dir, "assets"));
  await copyFile(input, source);
  const html = `<!doctype html><html><head><meta charset="utf-8">
  <style>@keyframes progresso{from{transform:scaleX(.05)}to{transform:scaleX(1)}}</style></head><body style="margin:0;background:black">
  <main data-composition-id="benchmark-proxy" data-portrait-stack data-duration="${seconds}" data-fps="${fps}" data-width="1080" data-height="1920">
    ${[0, 1].map((n) => `<video src="${src}" data-clip-id="painel-${n}" data-start="0" data-duration="${seconds}" data-offset="${n * 2}" data-has-audio="false" style="position:fixed;left:0;top:${960 * n}px;width:1080px;height:960px;object-fit:cover"></video>`).join("")}
    <div data-clip-id="barra" data-start="0" data-duration="${seconds}" style="position:fixed;z-index:2;left:32px;top:32px;width:1016px;height:5px;background:#f2c66e;transform-origin:left;animation:progresso ${seconds}s linear both"></div>
  </main></body></html>`;
  await writeFile(entry, html);
  const pair = await resolveFfmpeg();
  const { stdout } = await run(pair.ffprobe, ["-v", "error", "-nofind_stream_info", "-select_streams", "v:0", "-show_entries",
    "stream=duration", "-of", "default=nw=1:nk=1", source], { windowsHide: true });
  if (Number(stdout.trim()) < seconds + 2) throw new Error("Fonte curta para os dois painéis.");
  const chrome = await resolveChrome();
  const viewport = { width: 1440, height: 950 };
  const gpuArgs = chromeArgs({ viewport, gpu: "hardware" }).filter(flag => flag !== "--disable-gpu-compositing");
  const browser = await puppeteer.launch({ executablePath: chrome.path, args: [...gpuArgs, "--enable-gpu"],
    headless: true, defaultViewport: viewport, protocolTimeout: 180_000 });
  try {
    const debug = await browser.target().createCDPSession();
    const { gpu } = await debug.send("SystemInfo.getInfo");
    await debug.detach();
    const results = [];
    const masters: string[] = [];
    for (const mode of ["originalCuda", "proxyCuda"] as const) {
      // No controle, usa a mesma extração CUDA com o original, sem passar pelo decoder de software do preview legado.
      const studio = await startStudio({ entry, rememberProject: false, ...(mode === "originalCuda" ? {
        proxyGenerate: async () => ({ file: source, key: "controle-resolucao-original", route: "nvidia", cached: true }),
      } : {}) });
      const post = (path: string, body: object) => fetch(new URL(path, studio.url), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      try {
        const selection = await post("api/library/proxy", { src, enabled: true });
        const selected = await selection.json() as { proxy?: { route: string } };
        if (!selection.ok || selected.proxy?.route !== "nvidia") throw new Error(JSON.stringify(selected));
        const begin = performance.now();
        const warm = await fetch(new URL("preview", studio.url));
        const markup = await warm.text();
        if (!warm.ok) throw new Error(markup);
        const prepSeconds = (performance.now() - begin) / 1000;
        process.stderr.write(`${mode}: prévia preparada em ${prepSeconds.toFixed(2)} s\n`);
        const page = await browser.newPage();
        try {
          await page.goto(studio.url, { timeout: 90_000 });
          await page.waitForFunction(() => {
            const doc = document.querySelector<HTMLIFrameElement>("#player")?.contentDocument;
            return Array.from(doc?.querySelectorAll<HTMLImageElement>("img[data-ff-media]") ?? []).filter(img => img.complete && img.naturalWidth > 0).length === 2;
          }, { timeout: 90_000 });
          const idleVramMiB = await deviceMemory();
          const idle = await measure(page, seconds * fps, 13);
          if (faces) {
            const analysisDir = join(dir, mode);
            await mkdir(analysisDir);
            await copyFile(faces, join(analysisDir, "faces.mp4"));
            const analysisEntry = join(analysisDir, "index.html");
            await writeFile(analysisEntry, `<html><body><main data-composition-id="analysis" data-width="720" data-height="640" data-fps="30" data-duration="${faceSeconds}"><video src="faces.mp4" data-clip-id="faces" data-start="0" data-duration="${faceSeconds}"></video></main></body></html>`);
            const entered = Promise.withResolvers<number>();
            let finishedAt = 0;
            const vision = await startStudio({ entry: analysisEntry, rememberProject: false, reframeAnalyze: async (...args) => {
              entered.resolve(performance.now());
              try { return await analyzeFaces(...args); }
              finally { finishedAt = performance.now(); }
            } });
            try {
              const { revision } = await (await fetch(new URL("api/composition", vision.url))).json() as { revision: string };
              const analysis = fetch(new URL("api/reframe/analyze", vision.url), {
                method: "POST", headers: { "content-type": "application/json" },
                body: JSON.stringify({ clipId: "faces", revision, start: 0, end: faceSeconds }),
              }).then(async response => {
                const result = await response.json() as { decoder: string; adapter: string; samples: number; left: number; right: number };
                if (!response.ok || result.decoder !== "D3D11VideoDecoder" || !result.adapter?.includes("NVIDIA")) {
                  throw new Error(JSON.stringify(result));
                }
                return { decoder: result.decoder, adapter: result.adapter, samples: result.samples, left: result.left, right: result.right };
              });
              const analysisStartedAt = await Promise.race([entered.promise, analysis.then(() => { throw new Error("O Studio não executou a análise."); })]);
              const observed = await underLoad(page, seconds * fps);
              const result = await analysis;
              results.push({ mode, prepSeconds, idleVramMiB, loadedPeakVramMiB: observed.peakVramMiB, idle, loaded: observed.metrics,
                analysis: { ...result, seconds: (finishedAt - analysisStartedAt) / 1000,
                  observationSeconds: (observed.stopped - observed.started) / 1000,
                  overlappingSeconds: Math.max(0, Math.min(observed.stopped, finishedAt) - observed.started) / 1000,
                  throughout: finishedAt >= observed.stopped } });
              process.stderr.write(`${mode}: análise concluída, seek p95 ${observed.metrics.seekPaintP95Ms} ms\n`);
            } finally { await vision.close(); }
            continue;
          }
          const started = await post("api/export", { preset: "draft", strictVram: true, vram: true, output: `${mode}-master.mp4` });
          if (started.status !== 202) throw new Error(await started.text());
          const loadStart = await waitExport(studio.url, job => job.stage === "capture" && job.percent >= 50 && job.percent < 74);
          const observed = await underLoad(page, seconds * fps);
          const metrics = observed.metrics;
          const loadEnd = await studioState(studio.url);
          const exported = await waitExport(studio.url, job => job.status === "done");
          if (exported.result?.videoRoute !== "cef-vulkan") throw new Error(JSON.stringify(exported));
          if (await readFile(entry, "utf8") !== html) throw new Error("A sessão alterou a composição do teste.");
          const { stdout } = await run(pair.ffprobe, ["-v", "error", "-nofind_stream_info", "-select_streams", "v:0", "-show_entries",
            "stream=codec_name,width,height,nb_frames", "-of", "json", exported.output], { windowsHide: true });
          const { streams: [master] } = JSON.parse(stdout) as { streams: Array<{ codec_name: string; width: number; height: number; nb_frames: string }> };
          if (master?.codec_name !== "av1" || master.width !== 1080 || master.height !== 1920 || Number(master.nb_frames) !== seconds * fps) {
            throw new Error("O arquivo final não corresponde à composição: " + stdout);
          }
          masters.push(exported.output);
          process.stderr.write(`${mode}: exportação concluída, seek p95 ${metrics.seekPaintP95Ms} ms sob carga\n`);
          results.push({ mode, prepSeconds, idleVramMiB, loadedPeakVramMiB: observed.peakVramMiB,
            idle, loaded: metrics, export: { route: exported.result.videoRoute, width: master.width,
              height: master.height, frames: Number(master.nb_frames),
              beginStage: loadStart.stage, beginPercent: loadStart.percent, endStage: loadEnd.stage, endPercent: loadEnd.percent,
              captureThroughout: loadEnd.status === "running" && loadEnd.stage === "capture" && loadEnd.percent < 75 } });
        } finally { await page.close(); }
      } finally { await studio.close(); }
    }
    const comparison = faces ? undefined : await compareA001Quality({ candidate: masters[1]!, comparison: masters[0]!, sceneStarts: [0] }, pair);
    return { build: chrome.version, browserGpu: {
      devices: gpu.devices.map(device => device.deviceString),
      compositing: gpu.featureStatus?.gpu_compositing,
      rasterization: gpu.featureStatus?.rasterization,
    }, compositionSeconds: seconds, fps, load: faces ? "face-analysis" : "export", gpuDriverMemoryMiB: "total de todos os processos", results,
    ...(comparison ? { masterComparison: { frames: comparison.frames, psnrDb: comparison.psnrDb, worstFrameDb: comparison.minimumFrameDb,
      readbackBytes: comparison.videoReadbackBytes } } : {}) };
  } finally {
    await browser.close();
    process.env.FRANKFRAMES_HOME = home;
  }
});
await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
