// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import { buildCaptionComposition, renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

test("fila do Studio exporta em CEF/Vulkan com legendas opcionais e preserva destino ocupado durante o render", { timeout: 180000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || !process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  await withTempDir("ff-queue-gpu-", async dir => {
    const entry = join(dir, "index.html");
    await copyFile(media, join(dir, "source.mp4"));
    await writeFile(join(dir, "captions.html"), buildCaptionComposition([{ start: 0, end: 2, text: "Teste" }], { width: 256, height: 256, fps: 12 }));
    const html = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="12" data-duration="2"><video data-clip-id="video" src="source.mp4" data-start="0" data-duration="2" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><div data-clip-id="graphic" data-start="0" data-duration="2" data-track="1" style="position:absolute;left:90px;top:86px;width:64px;height:64px;background:#00ff00;z-index:1"></div><div data-clip-id="captions" data-composition-src="captions.html" data-start="0" data-duration="2" data-track="2" style="position:absolute;left:90px;top:86px;width:64px;height:64px;background:#ff00ff;z-index:2"></div></main>`;
    await writeFile(entry, html);
    const release = Promise.withResolvers<void>();
    let running = 0;
    const server = await startStudio({ entry, exportOptions: {
      render: async options => {
        assert.equal(running++, 0, "a fila não sobrepõe renders");
        try {
          if (options.outPath === join(dir, "master.mp4")) await release.promise;
          return await renderComposition({ ...options, workers: 1, onProgress: (stage, percent, message) => {
            if (options.outPath === join(dir, "ocupado.mp4") && stage === "assemble" && percent === 92) {
              writeFileSync(options.outPath, "publicado externamente", { flag: "wx" });
            }
            options.onProgress?.(stage, percent, message);
          } });
        } finally { running--; }
      },
    } });
    const state = async () => (await (await fetch(new URL("/api/export", server.url))).json() as { jobs: ExportJob[] }).jobs;
    const start = async (output: string, frameRange?: { startFrame: number; endFrame: number }, omitCaptions = false) => {
      const response = await fetch(new URL("/api/export", server.url), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ preset: "draft", strictVram: true, vram: true, output, omitCaptions, ...(frameRange ? { enqueue: true, frameRange, targetVideoBitrate: 900_000 } : {}), ...(omitCaptions ? { outputSize: { width: 384, height: 256 } } : {}) }),
      });
      const body = await response.json();
      assert.equal(response.status, 202, JSON.stringify(body));
    };
    try {
      await start("master.mp4");
      await start("trecho.mp4", { startFrame: 6, endFrame: 10 }, true);
      await start("ocupado.mp4", { startFrame: 10, endFrame: 11 });
      assert.deepEqual((await state()).map(job => job.status), ["running", "queued", "queued"]);
      release.resolve();
      const deadline = Date.now() + 120_000;
      let jobs = await state();
      while (jobs.some(job => job.status === "queued" || job.status === "running")) {
        assert.ok(Date.now() < deadline, JSON.stringify(jobs));
        await setTimeout(250);
        jobs = await state();
      }
      assert.deepEqual(jobs.map(job => job.status), ["done", "done", "failed"], JSON.stringify(jobs));
      assert.deepEqual(jobs.slice(0, 2).map(job => [job.result?.videoRoute, job.result?.frames]), [["cef-vulkan", 24], ["cef-vulkan", 4]]);
      assert.equal(jobs[1]?.omitCaptions, true);
      assert.equal(jobs[1]?.targetVideoBitrate, 900_000);
      assert.deepEqual(jobs[1]?.result?.outputSize, { width: 384, height: 256 });
      assert.equal(jobs[2]?.error?.code, "E_EXPORT_EXISTS");
      assert.equal(await readFile(join(dir, "ocupado.mp4"), "utf8"), "publicado externamente");
      assert.equal(await readFile(entry, "utf8"), html);
      assert.equal((await readdir(dir)).some(name => name.includes(".partial")), false);
      const { ffmpeg, ffprobe } = await resolveFfmpeg();
      const dimensions = (name: string) => execFileSync(ffprobe, ["-v", "error", "-nofind_stream_info", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,sample_aspect_ratio", "-of", "json", join(dir, name)], { encoding: "utf8" });
      assert.deepEqual(JSON.parse(dimensions("trecho.mp4")).streams[0], { width: 384, height: 256, sample_aspect_ratio: "1:1" });
      const sample = (name: string, second: string, x: number) => execFileSync(ffmpeg, [
        "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan",
        "-ss", second, "-i", join(dir, name), "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=108:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`,
        "-frames:v", "1", "-f", "rawvideo", "pipe:1",
      ], { maxBuffer: 1024 });
      const burned = sample("master.mp4", "0.5", 118);
      const clean = sample("trecho.mp4", "0", 182);
      const border = sample("trecho.mp4", "0", 8);
      assert.equal(burned.length, 16);
      assert.equal(clean.length, 16);
      const [r, g, b] = burned;
      const [cr, cg, cb] = clean;
      assert.ok(Math.min(r!, b!) > 60 && g! * 4 < Math.min(r!, b!), `camada de legenda esperada no master: ${[...burned]}`);
      assert.ok(cg! > 60 && Math.max(cr!, cb!) * 4 < cg!, `camada gráfica preservada no trecho sem legenda: ${[...clean]}`);
      assert.equal(border.length, 16);
      assert.ok(border.filter((_, index) => index % 4 !== 3).every(channel => channel < 14), `barras laterais esperadas: ${[...border]}`);
    } finally { release.resolve(); await server.close(); }
  });
});
