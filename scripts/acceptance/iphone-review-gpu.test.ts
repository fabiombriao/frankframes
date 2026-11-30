import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, readdir, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createIphoneReview } from "../../packages/producer/src/iphone-review.ts";
import { resolveFfmpeg } from "../../packages/producer/src/ffmpeg.ts";
import { tempDir } from "../test-support/temp.ts";
const run = promisify(execFile);

test("revisão iPhone CUDA: publicação, política e falhas", { timeout: 120000 }, async t => {
  const master = process.env.FF_IPHONE_REVIEW_MASTER;
  if (!master) return t.skip("defina FF_IPHONE_REVIEW_MASTER para um master AV1 com áudio");
  const pair = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-review-test-");
  const input = join(dir, "master.mp4"), output = join(dir, "review.mp4");
  await run(pair.ffmpeg, ["-v", "error", "-xerror", "-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-nofind_stream_info", "-i", master, "-t", "1", "-map", "0:v:0", "-map", "0:a:0", "-vf", "scale_cuda=256:256:format=nv12", "-c:v", "av1_nvenc", "-c:a", "aac", "-y", input]);
  const hash = async () => createHash("sha256").update(await readFile(input)).digest("hex");
  const before = await hash();
  const options = { input, output, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe, allowH264: true };
  await assert.rejects(createIphoneReview({ ...options, allowH264: false }), /E_H264|opt-in/);
  await assert.rejects(createIphoneReview({ ...options, output: input }), /E_REVIEW_DESTINATION/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(createIphoneReview({ ...options, signal: controller.signal }));
  await createIphoneReview(options);
  const probe = JSON.parse((await run(pair.ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries", "stream=codec_name,duration,width,height", "-of", "json", output])).stdout);
  assert.equal(probe.streams[0].codec_name, "h264"); assert.equal(probe.streams[1].codec_name, "aac");
  assert.deepEqual([probe.streams[0].width, probe.streams[0].height], [256, 256]);
  assert.equal(probe.streams.length, 2); assert.ok(Math.abs(Number(probe.streams[0].duration) - 1) < 0.25);
  const bytes = await readFile(output); assert.ok(bytes.indexOf("moov") < bytes.indexOf("mdat"));
  await assert.rejects(createIphoneReview(options));
  assert.deepEqual(await readFile(output), bytes);
  const invalid = join(dir, "invalid.mp4"); await writeFile(invalid, "invalid");
  await assert.rejects(createIphoneReview({ ...options, input: invalid, output: join(dir, "failed.mp4") }));
  const opus = join(dir, "opus.mp4"), converted = join(dir, "converted.mp4");
  await run(pair.ffmpeg, ["-v", "error", "-nofind_stream_info", "-i", input, "-c:v", "copy", "-c:a", "libopus", "-y", opus]);
  await createIphoneReview({ ...options, input: opus, output: converted });
  const convertedProbe = JSON.parse((await run(pair.ffprobe, ["-v", "error", "-nofind_stream_info", "-select_streams", "a:0", "-show_entries", "stream=codec_name", "-of", "json", converted])).stdout);
  assert.equal(convertedProbe.streams[0].codec_name, "aac");
  const oldDevice = process.env.CUDA_VISIBLE_DEVICES;
  process.env.CUDA_VISIBLE_DEVICES = "-1";
  try {
    await assert.rejects(createIphoneReview({ ...options, output: join(dir, "cuda-failed.mp4") }));
  } finally {
    if (oldDevice === undefined) delete process.env.CUDA_VISIBLE_DEVICES;
    else process.env.CUDA_VISIBLE_DEVICES = oldDevice;
  }
  await assert.rejects(createIphoneReview({ ...options, output: join(dir, "wrong-codec.mp4") }, {
    encode: async (_file, args) => { await copyFile(input, args[args.length - 1]!); },
  }), /E_REVIEW_OUTPUT/);
  const raceOutput = join(dir, "race.mp4");
  const race = await Promise.allSettled([createIphoneReview({ ...options, output: raceOutput }), createIphoneReview({ ...options, output: raceOutput })]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(race.filter(r => r.status === "rejected").length, 1);
  assert.ok((await readFile(raceOutput)).length > 0);
  const cliOutput = join(dir, "cli-review.mp4");
  await run(process.execPath, ["packages/cli/src/cli.ts", "iphone-review", input, "-o", cliOutput, "--allow-h264"]);
  const cliProbe = JSON.parse((await run(pair.ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries", "stream=codec_name", "-of", "json", cliOutput])).stdout);
  assert.deepEqual(cliProbe.streams.map((s: { codec_name: string }) => s.codec_name), ["h264", "aac"]);
  const changedInput = join(dir, "changing.mp4");
  await copyFile(input, changedInput);
  await assert.rejects(createIphoneReview({ ...options, input: changedInput, output: join(dir, "changed-output.mp4") }, {
    encode: async (...args) => { const result = await run(...args); await writeFile(changedInput, "changed"); return result; },
  }), /E_REVIEW_SOURCE_CHANGED/);
  const concurrentInput = join(dir, "concurrent.mp4"), concurrentOutput = join(dir, "concurrent-review.mp4");
  await copyFile(input, concurrentInput);
  await assert.rejects(createIphoneReview({ ...options, input: concurrentInput, output: concurrentOutput }, {
    encode: async (...args) => {
      const encoding = run(...args);
      await run(process.execPath, ["-e", "require('node:fs').writeFileSync(process.argv[1], 'alterado por outro processo')", concurrentInput]);
      return encoding;
    },
  }), /E_REVIEW_SOURCE_CHANGED/);
  await assert.rejects(readFile(concurrentOutput), { code: "ENOENT" });
  // A restauração entre verificações é indistinguível de uma origem que nunca mudou.
  const restored = join(dir, "restored.mp4"), restoredOutput = join(dir, "restored-review.mp4");
  await copyFile(input, restored);
  await createIphoneReview({ ...options, input: restored, output: restoredOutput }, {
    encode: async (...args) => {
      await writeFile(restored, "alterado temporariamente");
      await copyFile(input, restored);
      return run(...args);
    },
  });
  assert.deepEqual(await readFile(restored), await readFile(input));
  assert.ok((await readFile(restoredOutput)).length > 0);
  for (const stage of ["input", "output"] as const) for (const mode of ["timeout", "abort"] as const) {
    const probeOutput = join(dir, `probe-${stage}-${mode}.mp4`);
    await writeFile(probeOutput, "saída anterior");
    const abortProbe = new AbortController();
    let startedProbe!: () => void;
    const probeReady = new Promise<void>(resolve => { startedProbe = resolve; });
    let probeCalls = 0;
    const pending = createIphoneReview({ ...options, output: probeOutput, signal: abortProbe.signal }, {
      probeTimeout: 1000,
      probe: (_file, _args, opts) => {
        if (++probeCalls === 1 && stage === "output") return run(_file, _args, opts);
        const child = run(process.execPath, ["-e", "process.stdout.write('ready'); setInterval(() => {}, 1000)"], opts);
        child.child.stdout!.once("data", startedProbe);
        return child;
      },
    });
    await probeReady;
    if (mode === "abort") abortProbe.abort();
    await assert.rejects(pending, error => mode === "abort" ? (error as Error).name === "AbortError" : Boolean((error as { killed?: boolean }).killed));
    assert.equal(await readFile(probeOutput, "utf8"), "saída anterior");
  }
  const controllerRunning = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const canceledOutput = join(dir, "canceled.mp4");
  const job = createIphoneReview({ ...options, output: canceledOutput, signal: controllerRunning.signal }, {
    encode: async (_file, _args, opts) => {
      const child = run(process.execPath, ["-e", "process.stdout.write('started'); setInterval(() => {}, 1000)"], { ...opts });
      child.child.stdout!.once("data", started);
      return child;
    },
  });
  await ready; controllerRunning.abort();
  await assert.rejects(job, { name: "AbortError" });
  await assert.rejects(readFile(canceledOutput), { code: "ENOENT" });
  const cleanupOutput = join(dir, "cleanup.mp4");
  await assert.rejects(createIphoneReview({ ...options, output: cleanupOutput }, {
    cleanup: async () => { throw new Error("limpeza simulada"); },
  }), /E_REVIEW_CLEANUP: publicado/);
  assert.ok((await readFile(cleanupOutput)).length > 0);
  assert.equal(await hash(), before);
  assert.equal((await readdir(dir)).filter(x => x.startsWith(".ff-review-")).length, 1);
});

