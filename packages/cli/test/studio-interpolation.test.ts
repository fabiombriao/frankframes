// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import type { RenderOptions } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

const segment = (id: string, start: number, duration: number, offset: number, rate: number, interpolation = "") =>
  '<video data-clip-id="' + id + '" src="source.mp4" data-start="' + start + '" data-duration="' + duration +
  '" data-offset="' + offset + '" data-playback-rate="' + rate + '" ' + interpolation +
  ' style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video>';
const entryHtml = (a: string, b = "") => '<main data-composition-id="test" data-width="256" data-height="256" data-fps="24" data-duration="3">' + a + b + '</main>';

test("qualidade de câmera lenta grava no clip e recusa taxa fora da faixa", async () => {
  for (const value of ["fast", "medium", "slow"]) {
    const draft = loadComposition(entryHtml(segment("a", 0, 2, 0, 0.25, 'data-frame-interpolation="' + value + '"')));
    assert.equal(draft.ok, true);
    assert.equal(draft.clips[0]?.frameInterpolation, value);
  }
  for (const [rate, quality] of [[0.2, "fast"], [1, "slow"], [0.5, "outro"]] as const) {
    assert.ok(loadComposition(entryHtml(segment("a", 0, 2, 0, rate, 'data-frame-interpolation="' + quality + '"'))).diagnostics.some(d => d.code === "E_FRAME_INTERPOLATION_INVALID"));
  }
  await withTempDir("ff-interpolation-edit-", async dir => {
    const entry = join(dir, "index.html");
    const source = entryHtml(segment("a", 0, 2, 0, 0.5));
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    try {
      const url = new URL("/api/clips/a", studio.url);
      const patch = (attributes: Record<string, string | null>) => fetch(url, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes }) });
      assert.equal((await patch({ "data-frame-interpolation": "medium" })).status, 200);
      const enabled = await readFile(entry, "utf8");
      assert.equal(loadComposition(enabled).clips[0]?.frameInterpolation, "medium");
      const invalid = await patch({ "data-playback-rate": "1" });
      assert.equal(invalid.status, 400);
      assert.equal(await readFile(entry, "utf8"), enabled);
      assert.equal((await patch({ "data-playback-rate": "1", "data-frame-interpolation": null })).status, 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.frameInterpolation, undefined);
    } finally { await studio.close(); }
  });
});

test("inspetor salva e reabre a qualidade de interpolação do clip de vídeo", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-interpolation-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, entryHtml(segment("a", 0, 2, 0, 0.5), '<div data-clip-id="b" data-start="2" data-duration="1">Texto</div>'));
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on("request", req => {
        if (new URL(req.url()).pathname === "/preview") void req.respond({ status: 200, contentType: "text/html", body: "<!doctype html>" });
        else void req.continue();
      });
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="a"]').click();
      await page.waitForSelector("#fieldInterpolation", { visible: true });
      await page.select("#fieldInterpolation", "slow");
      const saved = page.waitForResponse(res => res.url().endsWith("/api/clips/a") && res.request().method() === "POST");
      await page.locator("#applyButton").click();
      assert.equal((await saved).status(), 200);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips[0]?.frameInterpolation, "slow");
      await page.reload();
      await page.locator('.clip-bar[data-clip-id="a"]').click();
      assert.equal(await page.$eval("#fieldInterpolation", input => (input as HTMLSelectElement).value), "slow");
      await page.locator('.clip-bar[data-clip-id="b"]').click();
      await page.waitForSelector("#fieldInterpolation", { hidden: true });
    } finally { await browser.close(); await studio.close(); }
  });
});

test("fluxo óptico CEF/Vulkan cria quadros em câmera lenta e conserva a emenda e o áudio", { timeout: 180_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE em uma GPU com fluxo óptico Vulkan");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  await withTempDir("ff-interpolation-gpu-", async dir => {
    const entry = join(dir, "index.html");
    const video = join(dir, "source.mp4");
    const hw = ["-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk"];
    const luma = "if(between(Y,80,140),if(between(X,25+6*N,65+6*N),222,if(between(X,200-4*N,240-4*N),140,32)),32)";
    execFileSync(ffmpeg, ["-v", "error", ...hw, "-f", "lavfi", "-i", "color=s=256x256:r=24:d=2.2,geq=lum='" + luma + "':cb=128:cr=128",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.2", "-map", "0:v", "-map", "1:a",
      "-vf", "format=nv12,hwupload", "-c:v", "av1_vulkan", "-c:a", "aac", video], { stdio: "pipe" });
    const render = async (name: string, interpolation: string, profile: Pick<RenderOptions, "frameRange" | "outputFps"> = {}) => {
      const outPath = join(dir, name + ".mp4");
      await writeFile(entry, entryHtml(segment("slow", 0, 2, 0, 0.5, interpolation), segment("normal", 2, 1, 1, 1)));
      const capture: string[] = [];
      const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "draft",
        workers: 1, loudness: false, onProgress: (_, __, message) => { if (message) capture.push(message); }, ...profile });
      assert.equal(result.videoRoute, "cef-vulkan");
      t.diagnostic(name + ": " + capture.filter(line => /callback|software|Vram|Vulkan/.test(line)).at(-2));
      return { outPath, result };
    };
    const unfiltered = await render("repetido", "");
    const filtered = await render("interpolado", 'data-frame-interpolation="medium"');
    for (const { outPath, result } of [unfiltered, filtered]) {
      assert.equal(result.frames, 72);
      const info = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,duration,avg_frame_rate", "-of", "json", outPath], { encoding: "utf8" }));
      assert.equal(info.streams[0].avg_frame_rate, "24/1");
      for (const stream of info.streams) assert.ok(Math.abs(Number(stream.duration) - 3) < 1 / 24, JSON.stringify(stream));
    }
    const audioHash = (outPath: string) => execFileSync(ffmpeg, ["-v", "error", "-i", outPath, "-map", "0:a:0", "-c:a", "copy", "-f", "md5", "-"], { encoding: "utf8" });
    assert.equal(audioHash(unfiltered.outPath), audioHash(filtered.outPath), "a faixa AAC e sua janela precisam permanecer idênticas");

    const sample = (outPath: string, frame: number, count = 3) => execFileSync(ffmpeg, ["-v", "error", ...hw,
      "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", String(frame / 24 - 0.0001), "-i", outPath,
      "-map", "0:v:0", "-vf", "scale_vulkan=w=64:h=64,hwdownload,format=nv12", "-frames:v", String(count), "-f", "rawvideo", "-"], { maxBuffer: count * 6144 });
    const difference = (a: Buffer, b: Buffer) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
    const a = sample(unfiltered.outPath, 14), b = sample(filtered.outPath, 14);
    const lumas = (buf: Buffer, i: number) => buf.subarray(i * 6144, i * 6144 + 4096);
    const originalChange = difference(lumas(a, 0), lumas(a, 1));
    const interpolatedChange = difference(lumas(b, 0), lumas(b, 1));
    const nextChange = difference(lumas(b, 1), lumas(b, 2));
    t.diagnostic("diferença média de luma nas transições: repetido=" + originalChange + " interpolado=" + interpolatedChange + " seguinte=" + nextChange);
    assert.ok(interpolatedChange > originalChange + 0.1 && nextChange > 0.1, "o quadro intermediário deve ter movimento em ambas as transições");
    const normalA = sample(unfiltered.outPath, 48);
    const normalB = sample(filtered.outPath, 48);
    for (let i = 0; i < 3; i++) assert.ok(difference(lumas(normalB, i), lumas(normalA, i)) < 1.5, "interpolação vazou para o trecho normal");
    const crossing = sample(filtered.outPath, 33, 6);
    t.diagnostic("variação média de luma no cruzamento: " + Array.from({ length: 5 }, (_, i) => difference(lumas(crossing, i), lumas(crossing, i + 1)).toFixed(3)).join(", "));
    assert.ok(Array.from({ length: 5 }, (_, i) => difference(lumas(crossing, i), lumas(crossing, i + 1))).every(delta => delta < 8), "cruzamento com salto grosseiro entre quadros");
    const selected = await render("emenda-a-30fps", 'data-frame-interpolation="fast"', {
      frameRange: { startFrame: 47, endFrame: 59 }, outputFps: { num: 30, den: 1 },
    });
    assert.equal(selected.result.frames, 15);
    assert.equal(selected.result.durationSeconds, 0.5);
    assert.deepEqual(selected.result.outputFps, { num: 30, den: 1 });
    const clock = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,start_time,duration,avg_frame_rate", "-of", "json", selected.outPath], { encoding: "utf8" }));
    assert.equal(clock.streams[0].avg_frame_rate, "30/1");
    for (const stream of clock.streams) {
      assert.ok(Math.abs(Number(stream.duration) - 0.5) < 1 / 30, JSON.stringify(stream));
      assert.ok(Math.abs(Number(stream.start_time)) < 1 / 30, JSON.stringify(stream));
    }
    await assert.rejects(renderComposition({ entry, ffmpeg, ffprobe, outPath: join(dir, "sem-interpolacao.mp4"), codec: "h264", gpu: "software" }),
      /câmera lenta interpolada exige exportação AV1 com CEF\/Vulkan/);
  });
});
