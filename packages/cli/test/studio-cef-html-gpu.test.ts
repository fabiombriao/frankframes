// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

test("Studio captura composição gráfica sem fonte de vídeo diretamente em CEF/Vulkan", { timeout: 180_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE com helper atualizado e GPU Vulkan");
  await withTempDir("ff-cef-html-", async dir => {
    const entry = join(dir, "index.html");
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(dir, "tone.wav")]);
    const source = `<!doctype html><html><head><style>html,body{margin:0;background:transparent}.art{position:absolute;left:80px;top:80px;width:96px;height:96px}</style></head><body>
      <main data-composition-id="graphic" data-width="256" data-height="256" data-fps="12" data-duration="1" data-audio-normalization="false">
        <div data-clip-id="scene-a" data-start="0" data-duration="0.5" class="art" style="background:#00ff00"></div>
        <div data-clip-id="scene-b" data-start="0.5" data-duration="0.5" class="art" style="background:#ff00ff"></div>
        <audio data-clip-id="tone" data-start="0" data-duration="1" src="tone.wav"></audio>
      </main></body></html>`;
    await writeFile(entry, source);
    const progress: string[] = [];
    const studio = await startStudio({ entry, exportOptions: { render: options => renderComposition({
      ...options, workers: 1, onProgress: (stage, percent, message) => {
        if (message) progress.push(message);
        options.onProgress?.(stage, percent, message);
      },
    }) } });
    const post = (path: string, payload: unknown) => fetch(new URL(path, studio.url), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const waitForJob = async (id: string): Promise<ExportJob> => {
      const deadline = Date.now() + 60_000;
      for (;;) {
        const { jobs } = await (await fetch(new URL("/api/export", studio.url))).json() as { jobs: ExportJob[] };
        const job = jobs.find(item => item.id === id);
        if (job && job.status !== "queued" && job.status !== "running") return job;
        assert.ok(Date.now() < deadline, `job ${id} ainda em execução`);
        await setTimeout(150);
      }
    };
    try {
      const frameRange = { startFrame: 3, endFrame: 7 };
      const options = { codec: "av1", preset: "draft", vram: true, strictVram: true };
      const preflight = await post("/api/export/preflight", { ...options, frameRange });
      assert.equal(preflight.status, 200);
      const availability = await preflight.json();
      assert.equal(availability.available, true, JSON.stringify(availability));
      const response = await post("/api/export", { ...options, frameRange, output: "grafico.mp4" });
      const started = await response.json();
      assert.equal(response.status, 202, JSON.stringify(started));
      const film = await waitForJob(started.id);
      assert.equal(film.status, "done", JSON.stringify(film));
      assert.deepEqual([film.result?.videoRoute, film.result?.frames, film.result?.hasAudio], ["cef-vulkan", 4, true]);
      assert.ok(progress.some(message => /CEF em VRAM: 4 frames, .*0 software/.test(message)), JSON.stringify(progress));
      assert.ok(progress.every(message => !message.includes("geometria")), JSON.stringify(progress));
      const stillResponse = await post("/api/export", { ...options, coverFrame: 6, output: "grafico.avif" });
      const stillStart = await stillResponse.json();
      assert.equal(stillResponse.status, 202, JSON.stringify(stillStart));
      const still = await waitForJob(stillStart.id);
      assert.equal(still.status, "done", JSON.stringify(still));
      assert.deepEqual([still.result?.videoRoute, still.result?.frames, still.result?.hasAudio], ["cef-vulkan", 1, false]);
      const encoded = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries",
        "stream=codec_type,codec_name,nb_frames", "-of", "json", join(dir, "grafico.mp4")], { encoding: "utf8" })).streams;
      assert.deepEqual(encoded.map((stream: { codec_name: string }) => stream.codec_name), ["av1", "aac"]);
      const sample = (name: string, time: string, x: number, y: number) => execFileSync(ffmpeg, [
        "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan",
        "-ss", time, "-i", join(dir, name), "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba`,
        "-frames:v", "1", "-f", "rawvideo", "pipe:1",
      ], { maxBuffer: 1024 });
      const green = sample("grafico.mp4", "0", 100, 100);
      const magenta = sample("grafico.mp4", "0.25", 100, 100);
      const cover = sample("grafico.avif", "0", 100, 100);
      const white = sample("grafico.mp4", "0", 20, 20);
      for (const pixel of [green, magenta, cover, white]) assert.equal(pixel.length, 16);
      assert.ok(green[1]! > 60 && Math.max(green[0]!, green[2]!) * 4 < green[1]!, `verde: ${[...green]}`);
      for (const pixel of [magenta, cover]) {
        assert.ok(Math.min(pixel[0]!, pixel[2]!) > 60 && pixel[1]! * 4 < Math.min(pixel[0]!, pixel[2]!), `magenta: ${[...pixel]}`);
      }
      assert.ok(Math.min(white[0]!, white[1]!, white[2]!) > 215, `fundo: ${[...white]}`);
      assert.equal(await readFile(entry, "utf8"), source);

      await writeFile(entry, source.replace("</main>", '<iframe src="embed.html"></iframe></main>'));
      const unsupported = await post("/api/export/preflight", options);
      assert.equal(unsupported.status, 200);
      const result = await unsupported.json();
      assert.equal(result.available, false);
      assert.match(result.reason, /mídia incorporada fora da timeline/);
    } finally { await studio.close(); }
  });
});
