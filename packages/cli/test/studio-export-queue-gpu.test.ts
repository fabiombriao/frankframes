// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i",
      "aevalsrc=if(lt(t\\,0.49)\\,0\\,0.25*sin(2*PI*440*t)):s=48000:d=2", join(dir, "tone.wav")]);
    await writeFile(join(dir, "captions.html"), buildCaptionComposition([{ start: 0, end: 2, text: "Teste" }], { width: 256, height: 256, fps: 12 }));
    const html = `<main data-composition-id="test" data-width="256" data-height="256" data-fps="12" data-duration="2" data-audio-normalization="false"><video data-clip-id="video" src="source.mp4" data-start="0" data-duration="2" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><div data-clip-id="graphic" data-start="0.49" data-duration="0.025" data-track="1" style="position:absolute;left:90px;top:86px;width:64px;height:64px;background:#00ff00;z-index:1"></div><div data-clip-id="captions" data-composition-src="captions.html" data-start="0" data-duration="2" data-track="2" style="position:absolute;left:90px;top:86px;width:64px;height:64px;background:#ff00ff;z-index:2"></div><audio data-clip-id="tone" src="tone.wav" data-start="0" data-duration="2" data-track="3"></audio></main>`;
    const withColor = html.replace("</main>", '<div data-clip-id="color" data-start="0" data-duration="2" data-track="4" style="position:absolute;left:20px;top:20px;width:30px;height:30px;background:#df5324;z-index:4"></div></main>');
    await writeFile(entry, withColor);
    const alternate = withColor.replace('data-composition-id="test"', 'data-composition-id="alternate" data-ff-frame-range=\'{ "in": 6, "out": 6 }\'').replace("background:#df5324", "background:#226afd");
    await writeFile(join(dir, "alternativa.html"), alternate);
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
    const start = async (output: string, settings: {
      frameRange?: { startFrame: number; endFrame: number };
      omitCaptions?: boolean;
      outputSize?: { width: number; height: number };
      outputFps?: { num: number; den: number };
      outputColorProfile?: "rec709";
      coverFrame?: number;
      targetVideoBitrate?: number;
    } = {}) => {
      const response = await fetch(new URL("/api/export", server.url), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ preset: "draft", strictVram: output !== "master.mp4", vram: output !== "master.mp4", output, ...(settings.frameRange ? { enqueue: true, targetVideoBitrate: 900_000 } : {}),
          ...(settings.coverFrame === undefined ? {} : { enqueue: true }), ...settings }),
      });
      const body = await response.json();
      assert.equal(response.status, 202, JSON.stringify(body));
      return body as { id: string; output: string };
    };
    try {
      const hashSource = async () => { const hash = createHash("sha256"); for await (const chunk of createReadStream(join(dir, "source.mp4"))) hash.update(chunk as Buffer); return hash.digest("hex"); };
      const originalHash = await hashSource();
      const sourceAttempt = await fetch(new URL("/api/export", server.url), { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ preset: "draft", strictVram: true, vram: true, output: "source.mp4", overwrite: true }) });
      assert.equal(sourceAttempt.status, 400, await sourceAttempt.text());
      assert.equal((await state()).length, 0);
      await start("master.mp4", { targetVideoBitrate: 900_000 });
      await start("trecho.mp4", { frameRange: { startFrame: 6, endFrame: 10 }, omitCaptions: true, outputSize: { width: 384, height: 256 }, outputFps: { num: 15, den: 1 } });
      await start("ocupado.mp4", { frameRange: { startFrame: 10, endFrame: 11 } });
      await start("ntsc.mp4", { frameRange: { startFrame: 5, endFrame: 9 }, outputFps: { num: 30000, den: 1001 }, outputColorProfile: "rec709" });
      await start("capa.avif", { coverFrame: 6, omitCaptions: true });
      const batchResponse = await fetch(new URL("/api/export/batch", server.url), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ options: { preset: "draft" }, items: [
          { sequence: "alternativa.html", output: "dois.mp4", useSelection: true },
          { sequence: "index.html", output: "um.mp4", frameRange: { startFrame: 6, endFrame: 7 } },
        ] }),
      });
      const batch = await batchResponse.json();
      assert.equal(batchResponse.status, 202, JSON.stringify(batch));
      assert.ok(batch.results.every((item: { id?: string }) => item.id), JSON.stringify(batch));
      await start("paridade.mp4", { frameRange: { startFrame: 6, endFrame: 10 } });
      const canceled = await start("cancelada.mp4", { frameRange: { startFrame: 6, endFrame: 7 } });
      assert.deepEqual((await state()).map(job => job.status), ["running", "queued", "queued", "queued", "queued", "queued", "queued", "queued", "queued"]);
      const cancel = await fetch(new URL("/api/export/cancel", server.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: canceled.id }) });
      assert.equal(cancel.status, 200, await cancel.text());
      assert.equal((await state()).at(-1)?.status, "canceled");
      release.resolve();
      const deadline = Date.now() + 120_000;
      let jobs = await state();
      while (jobs.some(job => job.status === "queued" || job.status === "running")) {
        assert.ok(Date.now() < deadline, JSON.stringify(jobs));
        await setTimeout(250);
        jobs = await state();
      }
      assert.deepEqual(jobs.map(job => job.status), ["done", "done", "failed", "done", "done", "done", "done", "done", "canceled"], JSON.stringify(jobs));
      assert.deepEqual(jobs.slice(0, 2).map(job => [job.result?.videoRoute, job.result?.frames]), [["cef-vulkan", 24], ["cef-vulkan", 5]]);
      assert.equal(jobs[1]?.omitCaptions, true);
      assert.equal(jobs[1]?.targetVideoBitrate, 900_000);
      assert.deepEqual(jobs[1]?.result?.outputSize, { width: 384, height: 256 });
      assert.deepEqual(jobs[1]?.result?.outputFps, { num: 15, den: 1 });
      assert.equal(jobs[1]?.result?.durationSeconds, 1 / 3);
      assert.equal(jobs[1]?.result?.hasAudio, true);
      assert.equal(jobs[2]?.error?.code, "E_EXPORT_EXISTS");
      assert.equal(jobs[3]?.result?.videoRoute, "cef-vulkan");
      assert.equal(jobs[3]?.result?.outputColorProfile, "rec709");
      assert.deepEqual([jobs[4]?.kind, jobs[4]?.coverFrame, jobs[4]?.result?.videoRoute, jobs[4]?.result?.frames, jobs[4]?.result?.hasAudio], ["cover", 6, "cef-vulkan", 1, false]);
      assert.deepEqual(jobs.slice(5, 7).map(job => [job.sequence, job.result?.videoRoute, job.result?.frames]), [["alternativa.html", "cef-vulkan", 1], ["index.html", "cef-vulkan", 1]]);
      assert.deepEqual([jobs[7]?.result?.videoRoute, jobs[7]?.result?.frames], ["cef-vulkan", 4]);
      assert.equal(jobs.at(-1)?.result, null);
      assert.equal(await readFile(join(dir, "ocupado.mp4"), "utf8"), "publicado externamente");
      assert.equal(await readFile(entry, "utf8"), withColor);
      assert.equal(await readFile(join(dir, "alternativa.html"), "utf8"), alternate);
      assert.equal(await hashSource(), originalHash);
      assert.equal((await readdir(dir)).some(name => name.includes(".partial") || name === "cancelada.mp4"), false);
      const tracks = (name: string): Array<Record<string, number | string>> => JSON.parse(execFileSync(ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries",
        "stream=codec_type,width,height,sample_aspect_ratio,avg_frame_rate,duration,nb_frames,color_space,color_transfer,color_primaries,color_range", "-of", "json", join(dir, name)], { encoding: "utf8" })).streams;
      const video = tracks("trecho.mp4").find(stream => stream.codec_type === "video")!;
      const audio = tracks("trecho.mp4").find(stream => stream.codec_type === "audio")!;
      const ntsc = tracks("ntsc.mp4").find(stream => stream.codec_type === "video")!;
      assert.deepEqual([video.width, video.height, video.sample_aspect_ratio, video.avg_frame_rate, Number(video.nb_frames)], [384, 256, "1:1", "15/1", 5]);
      assert.ok(Math.abs(Number(audio.duration) - 1 / 3) < 0.002, JSON.stringify(audio));
      assert.deepEqual([ntsc.avg_frame_rate, Number(ntsc.nb_frames)], ["30000/1001", 10]);
      assert.deepEqual([ntsc.color_space, ntsc.color_transfer, ntsc.color_primaries, ntsc.color_range], ["bt709", "bt709", "bt709", "tv"]);
      const legacy = tracks("master.mp4").find(stream => stream.codec_type === "video")!;
      assert.deepEqual([legacy.color_space, legacy.color_transfer], ["smpte170m", "iec61966-2-1"]);
      const headers = spawnSync(ffmpeg, ["-v", "info", "-nofind_stream_info", "-i", join(dir, "ntsc.mp4"), "-map", "0:v:0",
        "-c:v", "copy", "-bsf:v", "trace_headers", "-frames:v", "1", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 1 << 20 });
      assert.equal(headers.status, 0, headers.stderr);
      for (const field of ["color_primaries", "transfer_characteristics", "matrix_coefficients"]) {
        assert.match(headers.stderr, new RegExp(`\\b${field}\\b[^\\r\\n]*= 1\\r?$`, "m"));
      }
      const pcm = execFileSync(ffmpeg, ["-v", "error", "-nofind_stream_info", "-i", join(dir, "trecho.mp4"), "-map", "0:a:0", "-vn",
        "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 20 });
      assert.ok(pcm.length >= 4800 * 4);
      let peak = 0;
      for (let i = 0; i < 4800; i++) peak = Math.max(peak, Math.abs(pcm.readFloatLE(i * 4)));
      assert.ok(peak > 0.1, "o áudio do trecho começa no sinal que toca a partir de 0,49 s");
      const sample = (name: string, second: string, x: number, y = 108, srgb = false) => execFileSync(ffmpeg, [
        "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan",
        "-ss", second, "-i", join(dir, name), "-vf", `libplacebo=w=2:h=2:crop_x=${x}:crop_y=${y}:crop_w=2:crop_h=2:format=rgba${srgb ? ":colorspace=gbr:color_trc=iec61966-2-1:color_primaries=bt709:range=pc" : ""},hwdownload,format=rgba`,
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
      const defaultColor = sample("master.mp4", "0.416666", 30, 30, true);
      const rec709Color = sample("ntsc.mp4", "0", 30, 30, true);
      assert.equal(defaultColor.length, 16);
      assert.equal(rec709Color.length, 16);
      assert.ok(defaultColor[0]! > 100 && rec709Color[0]! > 100);
      assert.ok(defaultColor.every((channel, i) => Math.abs(channel - rec709Color[i]!) < 22), `cor em sRGB ${[...defaultColor]} × ${[...rec709Color]}`);
      const still = tracks("capa.avif");
      assert.deepEqual(still.map(stream => [stream.codec_type, stream.width, stream.height]), [["video", 256, 256]]);
      const packets = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-nofind_stream_info", "-show_packets", "-show_entries",
        "packet=size", "-of", "json", join(dir, "capa.avif")], { encoding: "utf8" })).packets;
      assert.equal(packets.length, 1);
      const cover = sample("capa.avif", "0", 118);
      assert.equal(cover.length, 16);
      assert.ok(cover[1]! > 60 && Math.max(cover[0]!, cover[2]!) * 4 < cover[1]!, `quadro da capa: ${[...cover]}`);
      const orange = sample("um.mp4", "0", 30, 30, true);
      const blue = sample("dois.mp4", "0", 30, 30, true);
      assert.ok(orange[0]! > orange[2]! + 60 && blue[2]! > blue[0]! + 60, `saídas de sequências distintas: ${[...orange]} × ${[...blue]}`);
      for (const [master, excerpt] of [["0.5", "0"], ["0.75", "0.25"]] as const) {
        for (const [x, y] of [[30, 30], [118, 108], [196, 174]]) {
          const reference = sample("master.mp4", master, x!, y!, true);
          const exported = sample("paridade.mp4", excerpt, x!, y!, true);
          assert.equal(reference.length, 16);
          assert.equal(exported.length, 16);
          assert.ok(reference.every((value, i) => Math.abs(value - exported[i]!) <= 15), JSON.stringify({ master, excerpt, x, y, reference: [...reference], exported: [...exported] }));
        }
      }
      const pcmOf = (name: string) => execFileSync(ffmpeg, ["-v", "error", "-nofind_stream_info", "-i", join(dir, name), "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 20 });
      const masterAudio = pcmOf("master.mp4"), excerptAudio = pcmOf("paridade.mp4");
      const rangeTracks = tracks("paridade.mp4");
      assert.ok(Math.abs(Number(rangeTracks.find(track => track.codec_type === "audio")?.duration) - 1 / 3) < 0.002);
      for (const first of [256, 13440]) {
        let cross = 0, inputPower = 0, outputPower = 0;
        for (let i = first; i < first + 2048; i++) {
          const input = masterAudio.readFloatLE((24000 + i) * 4), output = excerptAudio.readFloatLE(i * 4);
          cross += input * output; inputPower += input ** 2; outputPower += output ** 2;
        }
        assert.ok(cross / Math.sqrt(inputPower * outputPower) > 0.98, `sincronismo do trecho na amostra ${first}`);
      }
    } finally { release.resolve(); await server.close(); }
  });
});
