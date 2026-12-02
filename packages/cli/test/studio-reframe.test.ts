import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, copyFile, access } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { loadComposition } from "@frankframes/contract";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { trackFaces, faceComposition } from "../../producer/src/face-tracks.ts";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const tracks = trackFaces([0, 1].map(time => ({time, faces: [{x: .1 + time * .02, y: .2, width: .15, height: .2, score: .9}, {x: .7, y: .3 + time * .02, width: .15, height: .2, score: .9}]})), 16/9);
const original = faceComposition("synthetic.mp4", 0, 2, tracks);
const swapped = faceComposition("synthetic.mp4", 0, 2, tracks, true);
const singleVideo = '<main data-composition-id="base" data-width="1920" data-height="1080" data-fps="30" data-duration="24"><video data-clip-id="interview" src="interview.mp4" data-start="2" data-duration="20" data-offset="10" data-volume="0.75"></video></main>';

function trackedInterval(duration: number) {
  return {
    adapter: "NVIDIA teste", videoDecoder: "D3D11VideoDecoder", aspect: 16 / 9, duration,
    samples: Array.from({ length: Math.ceil(duration * 4) }, (_, index) => ({
      time: index / 4,
      faces: [
        { x: .16, y: .2, width: .12, height: .2, score: .9 },
        { x: .72, y: .3, width: .12, height: .2, score: .9 },
      ],
    })),
  };
}

test("EDT-132: análise não grava e aplicação do intervalo escolhido é reversível", async () => {
  await withTempDir("ff-reframe-apply-", async dir => {
    const entry = join(dir, "index.html");
    const originalMedia = Buffer.from("mídia de teste");
    await writeFile(entry, singleVideo);
    await writeFile(join(dir, "interview.mp4"), originalMedia);
    const intervals: number[][] = [];
    const studio = await startStudio({ entry, reframeAnalyze: async (_file, start, duration) => {
      intervals.push([start, duration!]);
      return trackedInterval(duration!);
    } });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const revision = (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
      const analyze = (end: number) => post("/api/reframe/analyze", { clipId: "interview", start: 3, end, revision });
      assert.equal((await analyze(21)).status, 400);
      const response = await analyze(4.5);
      assert.equal(response.status, 200);
      assert.deepEqual(intervals, [[13, 1.5]]);
      const { token, left, right } = await response.json() as { token: string; left: number; right: number };
      assert.equal(left, 6);
      assert.equal(right, 6);
      assert.equal(await readFile(entry, "utf8"), singleVideo);
      const applied = await post("/api/reframe/apply", { token, swap: true });
      assert.equal(applied.status, 200, await applied.text());
      const result = await readFile(entry, "utf8");
      const project = loadComposition(result);
      assert.equal(project.ok, true);
      assert.equal(project.width, 1080);
      assert.equal(project.height, 1920);
      assert.deepEqual(project.clips.map(clip => [clip.start, clip.end, clip.offset, clip.hasAudio]), [[0, 1.5, 13, true], [0, 1.5, 13, false]]);
      assert.equal(project.clips[0]!.volume, .75);
      assert.match(result, /data-portrait-panel="superior" data-clip-id="rosto-superior" data-ff-link-group="paineis-podcast".*object-position:100% 50%/);
      assert.deepEqual(await readFile(join(dir, "interview.mp4")), originalMedia);
      assert.equal((await post("/api/reframe/apply", { token, swap: false })).status, 409);
      assert.equal((await post("/api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), singleVideo);
      assert.equal((await post("/api/redo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), result);
      assert.equal((await post("/api/undo", {})).status, 200);
      const old = await (await analyze(4.5)).json() as { token: string };
      const edited = singleVideo.replace('data-volume="0.75"', 'data-volume="0.5"');
      await writeFile(entry, edited);
      assert.equal((await post("/api/reframe/apply", { token: old.token, swap: false })).status, 409);
      assert.equal(await readFile(entry, "utf8"), edited);
      await writeFile(entry, singleVideo);
      const pending = await (await analyze(4.5)).json() as { token: string };
      await writeFile(join(dir, "interview.mp4"), "mídia alterada");
      assert.equal((await post("/api/reframe/apply", { token: pending.token, swap: false })).status, 409);
      assert.equal(await readFile(entry, "utf8"), singleVideo);
    } finally {
      await studio.close();
    }
  });
});

test("EDT-132: desconectar a análise libera a vaga sem gravar", async () => {
  await withTempDir("ff-reframe-abort-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, singleVideo);
    await writeFile(join(dir, "interview.mp4"), "mídia de teste");
    const entered = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const studio = await startStudio({ entry, reframeAnalyze: async (_file, _start, _duration, signal) => {
      entered.resolve();
      await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), { once: true }));
      cancelled.resolve();
      throw signal!.reason;
    } });
    try {
      const revision = (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
      const controller = new AbortController();
      const pending = fetch(new URL("/api/reframe/analyze", studio.url), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ clipId: "interview", start: 0, end: 1, revision }), signal: controller.signal,
      });
      const rejected = assert.rejects(pending, { name: "AbortError" });
      await entered.promise;
      controller.abort();
      await Promise.all([rejected, cancelled.promise]);
      assert.equal(await readFile(entry, "utf8"), singleVideo);
    } finally {
      await studio.close();
    }
  });
});

test("EDT-133: Studio gera trecho de 80 segundos e permite inserir um ponto de foco", async () => {
  await withTempDir("ff-reframe-long-", async dir => {
    const entry = join(dir, "index.html");
    const input = singleVideo.replace('data-duration="24"', 'data-duration="185"').replace('data-duration="20"', 'data-duration="180"');
    await writeFile(entry, input);
    await writeFile(join(dir, "interview.mp4"), "mídia de teste");
    const studio = await startStudio({ entry, reframeAnalyze: async (_file, _start, duration) => trackedInterval(duration!) });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const { revision } = await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string };
      const analyzed = await post("/api/reframe/analyze", { clipId: "interview", start: 3, end: 83, revision });
      const analysis = await analyzed.json() as { token: string; samples: number };
      assert.equal(analyzed.status, 200, JSON.stringify(analysis));
      assert.equal(analysis.samples, 320);
      const applied = await post("/api/reframe/apply", { token: analysis.token, swap: false });
      assert.equal(applied.status, 200, await applied.text());
      const result = await readFile(entry, "utf8");
      assert.deepEqual(loadComposition(result).clips.map(clip => [clip.offset, clip.end]), [[13, 80], [13, 80]]);
      const edited = await post("/api/clips/rosto-superior/keyframes", { op: "add", time: 70, prop: "focusX", value: .44 });
      assert.equal(edited.status, 200, await edited.text());
      assert.match(await readFile(entry, "utf8"), /"time":70,"focusX":0\.44/);
    } finally {
      await studio.close();
    }
  });
});

test("EDT-132: diálogo usa marcas da timeline e aplica painéis", { timeout: 45_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-reframe-dialog-", async dir => {
    const entry = join(dir, "index.html");
    const input = singleVideo.replace("<main ", '<main data-ff-frame-range=\'{"in":150,"out":179}\' ');
    await writeFile(entry, input);
    await writeFile(join(dir, "interview.mp4"), "mídia de teste");
    const studio = await startStudio({ entry, reframeAnalyze: async (_file, start, duration) => {
      assert.equal(start, 13);
      assert.equal(duration, 1);
      const analysis = trackedInterval(duration);
      analysis.samples[1]!.faces = analysis.samples[1]!.faces.filter(face => face.x > .5);
      return analysis;
    } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: "shell", defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="interview"]');
      await page.focus('.clip-bar[data-clip-id="interview"]');
      await page.keyboard.press("Enter");
      await page.waitForSelector("#reframeButton:not([disabled])");
      await page.click("#reframeButton");
      await page.waitForSelector("#reframeDialog[open]");
      assert.equal(await page.$eval("#reframeStart", field => (field as HTMLInputElement).valueAsNumber), 3);
      assert.equal(await page.$eval("#reframeEnd", field => (field as HTMLInputElement).valueAsNumber), 4);
      await page.click("#reframeAnalyze");
      await page.waitForSelector("#reframeApply:not([disabled])");
      assert.match(await page.$eval('#reframeStatus', el => el.textContent ?? ''), /esquerda.*3[,.]25\s*s/i);
      assert.equal(await readFile(entry, "utf8"), input);
      await page.click("#reframeApply");
      await page.waitForSelector('.clip-bar[data-clip-id="rosto-superior"]');
      await page.waitForSelector('.clip-bar[data-clip-id="rosto-inferior"]');
      await page.waitForSelector("#reframeDialog[open]", { hidden: true });
      await page.waitForSelector("#undoButton:not([disabled])");
      await page.click("#undoButton");
      await page.waitForSelector('.clip-bar[data-clip-id="interview"]');
      assert.equal(await readFile(entry, "utf8"), input);
    } finally {
      await browser.close();
      await studio.close();
    }
  });
});

test("EDT-132: navegar à perda respeita início do clipe e intervalo analisado", {timeout:45000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const media = process.env.FRANKFRAMES_TEST_VIDEO ?? join(homedir(), "Downloads", "video-teste.mp4");
  if (!await access(media).then(() => true, () => false)) return t.skip("mídia de teste indisponível");
  await withTempDir('ff-reframe-gap-seek-', async dir => {
    const entry = join(dir,'index.html');
    const source = '<main data-composition-id="base" data-width="640" data-height="360" data-fps="30" data-duration="8" data-ff-frame-range=\'{"in":90,"out":179}\'><video data-clip-id="interview" src="interview.mp4" data-start="2" data-duration="6" data-offset="0"></video></main>';
    await writeFile(entry,source); await copyFile(media,join(dir,'interview.mp4'));
    const studio = await startStudio({entry,rememberProject:false,reframeAnalyze:async (_file,_start,duration) => {
      const analysis = trackedInterval(duration!); for (const [index,sample] of analysis.samples.entries()) if(index%2) sample.faces=sample.faces.filter(face=>face.x>.5); return analysis;
    }});
    const browser = await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox','--enable-gpu'],defaultViewport:{width:1600,height:900}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(6000); await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="interview"]');
      const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame); await frame.waitForSelector('[data-ff-scrub]');
      await page.focus('.clip-bar[data-clip-id="interview"]'); await page.keyboard.press('Enter'); await page.waitForSelector('#reframeButton:not([disabled])');
      await page.click('#reframeButton'); await page.click('#reframeAnalyze'); await page.waitForSelector('#reframeApply:not([disabled])');
      const button = await page.waitForSelector('#reframeGaps [data-reframe-gap]'); assert.ok(button);
      assert.match(await button.evaluate(el=>el.textContent ?? ''), /esquerda.*1[,.]25/i);
      assert.equal(await page.$$eval('#reframeGaps [data-reframe-gap]', items=>items.length),4);
      await page.click('#reframeGaps [data-reframe-more]');
      assert.equal(await page.$$eval('#reframeGaps [data-reframe-gap]', items=>items.length),6);
      await button.click();
      await frame.waitForFunction(() => (document.querySelector<HTMLInputElement>('[data-ff-scrub]'))?.value === '98');
      assert.equal(await readFile(entry,'utf8'),source);
      await page.$eval('#reframeStart', el => { (el as HTMLInputElement).value='0.5'; el.dispatchEvent(new Event('input',{bubbles:true})); });
      assert.equal(await page.$$eval('#reframeGaps button', buttons=>buttons.length),0);
      assert.equal(await page.$eval('#reframeApply', el=>(el as HTMLButtonElement).disabled),true);
    } finally { await browser.close(); await studio.close(); }
  });
});

for (const codec of ["h264", "av1"]) test(`EDT-132: Studio rastreia e exporta dois painéis na GPU com fonte ${codec}`, { timeout: 120_000 }, async t => {
  const portrait = process.env.FRANKFRAMES_FACE_TEST_PORTRAIT;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !portrait) {
    return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_FACE_TEST_PORTRAIT");
  }
  await withTempDir("ff-reframe-hardware-", async dir => {
    const entry = join(dir, "index.html");
    const media = join(dir, "two-panels.mp4");
    const output = join(dir, "vertical.mp4");
    const { ffmpeg, ffprobe } = await resolveFfmpeg();
    const run = promisify(execFile);
    // Cria uma cena horizontal com dois rostos a partir de uma única fonte de teste.
    const graph = "[0:v]split[left][right];[left][right]libplacebo=inputs=2:w=720:h=640:pos_x='idx*360':pos_y=0:pos_w=360:pos_h=640:format=nv12,format=vulkan[out]";
    await run(ffmpeg, ["-nostdin", "-v", "error", "-xerror", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk",
      "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-ss", "3", "-i", portrait,
      "-t", "2", "-filter_complex", graph, "-map", "[out]", "-map", "0:a:0", "-c:a", "copy",
      "-c:v", `${codec}_vulkan`, "-b:v", "3M", media], { windowsHide: true });
    const source = '<main data-composition-id="base" data-width="720" data-height="640" data-fps="30" data-duration="2"><video data-clip-id="interview" src="two-panels.mp4" data-start="0" data-duration="2"></video></main>';
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const { revision } = await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string };
      const analysis = await post("/api/reframe/analyze", { clipId: "interview", start: .25, end: 1.25, revision });
      const result = await analysis.json() as { token: string; decoder: string; adapter: string; left: number; right: number };
      assert.equal(analysis.status, 200, JSON.stringify(result));
      assert.equal(result.decoder, "D3D11VideoDecoder");
      assert.match(result.adapter, /NVIDIA/);
      assert.ok(result.left >= 2 && result.right >= 2);
      assert.equal(await readFile(entry, "utf8"), source);
      const applied = await post("/api/reframe/apply", { token: result.token, swap: false });
      assert.equal(applied.status, 200, await applied.text());
      const beforeSwap = await readFile(entry, "utf8");
      const originalPanels = loadComposition(beforeSwap).clips;
      assert.equal(originalPanels.length, 2);
      assert.equal(originalPanels.filter(clip => clip.hasAudio).length, 1);
      const currentRevision = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as {revision:string}).revision;
      const firstSwap = await post("/api/reframe/swap", {revision:await currentRevision()});
      assert.equal(firstSwap.status, 200, await firstSwap.text());
      const swappedPanels = loadComposition(await readFile(entry, "utf8")).clips;
      assert.deepEqual(swappedPanels[0]!.keyframes, originalPanels[1]!.keyframes);
      assert.deepEqual(swappedPanels[1]!.keyframes, originalPanels[0]!.keyframes);
      assert.equal(swappedPanels.filter(clip => clip.hasAudio).length, 1);
      const secondSwap = await post("/api/reframe/swap", {revision:await currentRevision()});
      assert.equal(secondSwap.status, 200, await secondSwap.text());
      assert.equal(await readFile(entry, "utf8"), beforeSwap);
      const render = await renderComposition({
        entry, outPath: output, gpu: "hardware", vram: true, strictVram: true,
        codec: "av1", preset: "draft", loudness: false, workers: 1,
        frameRange: { startFrame: 0, endFrame: 15 },
      });
      assert.equal(render.videoRoute, "cef-vulkan");
      assert.equal(render.frames, 15);
      const { stdout } = await run(ffprobe, ["-v", "error", "-nofind_stream_info",
        "-show_entries", "stream=codec_type,width,height", "-of", "json", output], { windowsHide: true });
      const { streams } = JSON.parse(stdout) as { streams: unknown[] };
      assert.deepEqual(streams, [{ codec_type: "video", width: 1080, height: 1920 }, { codec_type: "audio" }]);
    } finally {
      await studio.close();
    }
  });
});

test("EDT-132: API preserva trajetórias e áudio, desfaz, refaz e reabre", async () => {
  await withTempDir("ff-faces-", async dir => {
    const entry = join(dir, "index.html"); await writeFile(entry, original);
    let studio = await startStudio({entry});
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
    const revision = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as {revision:string}).revision;
    try {
      const rev = await revision();
      assert.equal((await post("/api/reframe/swap", {revision:rev})).status, 200);
      assert.equal(await readFile(entry, "utf8"), swapped);
      assert.equal((await post("/api/reframe/swap", {revision:rev})).status, 409);
      assert.equal((await post("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), original);
      assert.equal((await post("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), swapped);
      await studio.close(); studio = await startStudio({entry}); assert.equal(await readFile(entry, "utf8"), swapped);
      assert.equal((await post("/api/reframe/swap", {revision:await revision()})).status, 200); assert.equal(await readFile(entry, "utf8"), original);
      const modified = original.replace("object-position:0% 50%", "object-position:0% 50%;opacity:.5");
      await writeFile(entry, modified);
      assert.equal((await post("/api/reframe/swap", {revision:await revision()})).status, 400);
      assert.equal(await readFile(entry, "utf8"), modified);
      const extra = original.replace('"zoom":', '"opacity":0.5,"zoom":');
      await writeFile(entry, extra);
      assert.equal((await post("/api/reframe/swap", {revision:await revision()})).status, 400);
      assert.equal(await readFile(entry, "utf8"), extra);
    } finally { await studio.close(); }
  });
});

test("EDT-132: botão do Studio inverte e desfaz", {timeout:45000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-faces-ui-", async dir => {
    const entry = join(dir, "index.html"); await writeFile(entry, original); const studio = await startStudio({entry});
    const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox", "--disable-gpu"], defaultViewport:{width:1600,height:900}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.waitForSelector('.clip-bar');
      assert.equal(await page.$eval('#trackingReview', el => (el as HTMLElement).hidden), true);
      const response = page.waitForResponse(r => r.url().endsWith('/api/reframe/swap')); await page.click('#swapFaces'); assert.equal((await response).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), swapped);
      await page.waitForSelector('#undoButton:not([disabled])'); const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); assert.equal(await readFile(entry, 'utf8'), original);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-121: geração vincula os painéis e permite inverter todos os trechos depois de dividir", async () => {
  await withTempDir("ff-face-split-swap-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, original);
    const studio = await startStudio({ entry, rememberProject: false });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const revision = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
    try {
      const cut = await post("/api/clips/rosto-superior/split", { at: 0.75, revision: await revision() });
      assert.equal(cut.status, 200, await cut.text());
      const split = await readFile(entry, "utf8");
      const anchors = loadComposition(split).clips.map(clip => [clip.start, clip.end, clip.offset, clip.animationElapsed, clip.hasAudio]);
      assert.deepEqual(anchors, [[0, .75, 0, 0, true], [.75, 2, .75, .75, true],
        [0, .75, 0, 0, false], [.75, 2, .75, .75, false]]);
      const swap = await post("/api/reframe/swap", { revision: await revision() });
      assert.equal(swap.status, 200, await swap.text());
      const changed = await readFile(entry, "utf8");
      for (const [, panel, position] of changed.matchAll(/<video data-portrait-panel="([^"]+)"[^>]*object-position:(0|100)%/g)) {
        assert.equal(position, panel === "superior" ? "100" : "0");
      }
      const a = loadComposition(split), b = loadComposition(changed);
      assert.deepEqual(b.clips.map(clip => [clip.start, clip.end, clip.offset, clip.animationElapsed, clip.hasAudio]), anchors);
      assert.deepEqual(b.clips[3]!.keyframes, a.clips[1]!.keyframes);
      assert.deepEqual(b.clips[1]!.keyframes, a.clips[3]!.keyframes);
      assert.equal((await post("/api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), split);
      assert.equal((await post("/api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await studio.close(); }
  });
});

test("EDT-133: revisão de foco após oclusão continua invertível e reversível", async () => {
  const face = (x: number) => ({x, y:.2, width:.12, height:.25, score:.9});
  const tracked = trackFaces([{time:0, faces:[face(.2),face(.7)]}, ...[.25,.5,.75].map(time => ({time, faces:[{...face(.2), y:.6},face(.7)]}))], 16/9);
  assert.equal(tracked.left.recovered, true);
  assert.equal(tracks.left.recovered, false);
  assert.equal(tracked.left.keys[0]!.focusY, tracked.left.keys[1]!.focusY);
  assert.notEqual(tracked.left.keys[0]!.focusY, tracked.left.keys[3]!.focusY);
  await withTempDir("ff-review-", async dir => {
    const entry = join(dir, "index.html");
    const initial = faceComposition("synthetic.mp4", 12, 2, tracked);
    await writeFile(entry, initial);
    let studio = await startStudio({entry});
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
    const revision = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as {revision:string}).revision;
    try {
      assert.equal((await (await fetch(new URL("/api/composition", studio.url))).json() as {trackingReview:boolean}).trackingReview, true);
      assert.equal((await post("/api/clips/rosto-superior/keyframes", {op:"add", time:1, prop:"focusX", value:.4, curve:"suave"})).status, 200);
      const corrected = await readFile(entry, "utf8");
      assert.equal((await post("/api/reframe/swap", {revision:await revision()})).status, 200);
      const inverted = await readFile(entry, "utf8");
      assert.notEqual(inverted, corrected);
      assert.equal((inverted.match(/data-has-audio="false"/g) ?? []).length, 1);
      assert.equal((inverted.match(/data-offset="12"/g) ?? []).length, 2);
      assert.equal((await post("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), corrected);
      assert.equal((await post("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), inverted);
      await studio.close(); studio = await startStudio({entry});
      assert.equal((await post("/api/reframe/swap", {revision:await revision()})).status, 200);
      assert.equal(await readFile(entry, "utf8"), corrected);
    } finally { await studio.close(); }
  });
});

test("EDT-133: selecionar foco navega ao quadro e permite corrigir com histórico e reabertura", {timeout:45000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const media = process.env.FRANKFRAMES_TEST_VIDEO ?? join(homedir(), "Downloads", "video-teste.mp4");
  if (!await access(media).then(() => true, () => false)) return t.skip("mídia de aceite indisponível");
  const face = (x: number, y: number) => ({x, y, width:.12, height:.25, score:.9});
  const recovered = trackFaces([{time:0, faces:[face(.2,.2), face(.7,.2)]}, ...[.25,.5,.75,1].map(time => ({time, faces:[face(.2,.6), face(.7,.2)]}))], 16/9);
  const initial = faceComposition("synthetic.mp4", 0, 2, recovered);
  await withTempDir("ff-focus-ui-", async dir => {
    const entry = join(dir, "index.html"); await writeFile(entry, initial);
    await copyFile(media, join(dir, "synthetic.mp4"));
    let studio = await startStudio({entry});
    const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox", "--disable-gpu"], defaultViewport:{width:1600,height:900}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForFunction(() => !!document.querySelector<HTMLIFrameElement>("#player")?.contentDocument?.querySelector("[data-ff-scrub]"));
      await page.waitForSelector('#trackingReview:not([hidden])');
      assert.match(await page.$eval('#trackingReview', el => el.textContent ?? ''), /outra pessoa.*keyframes/);
      await page.waitForSelector('.clip-bar[data-clip-id="rosto-superior"]');
      await page.focus('.clip-bar[data-clip-id="rosto-superior"]'); await page.keyboard.press('Enter');
      await page.waitForSelector('.kf-item[data-time="1"]'); await page.click('.kf-item[data-time="1"]');
      await page.waitForFunction(() => (document.querySelector<HTMLIFrameElement>('#player')?.contentDocument?.querySelector<HTMLInputElement>('[data-ff-scrub]'))?.value === '30', {timeout:3000});
      const focus = await page.evaluateHandle(() => Array.from(document.querySelectorAll('.kf-detail label')).find(el => el.textContent?.includes('Foco X'))?.querySelector('input'));
      const field = focus.asElement() as import("puppeteer-core").ElementHandle<HTMLInputElement> | null; assert.ok(field); await field.click({count:3}); await field.type('0.4');
      const edit = page.waitForResponse(r => r.url().endsWith('/keyframes')); await field.press('Enter'); assert.equal((await edit).status(), 200);
      const corrected = await readFile(entry, 'utf8'); assert.notEqual(corrected, initial); assert.match(corrected, /"focusX":0\.4/);
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); assert.equal(await readFile(entry, 'utf8'), initial);
      const redo = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await redo).status(), 200); assert.equal(await readFile(entry, 'utf8'), corrected);
      await studio.close(); studio = await startStudio({entry}); assert.equal(await readFile(entry, 'utf8'), corrected);
      await page.goto(studio.url); await page.waitForSelector('#trackingReview:not([hidden])');
      const reopened = await (await fetch(new URL('/api/composition', studio.url))).json() as {clips: {id:string; keyframes: {time:number; focusX?:number}[]}[]};
      assert.equal(reopened.clips.find(c => c.id === 'rosto-superior')?.keyframes.find(k => k.time === 1)?.focusX, .4);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-131: inversão recusa painéis com velocidades diferentes sem gravar", async () => {
  await withTempDir("ff-face-rate-", async dir => {
    const entry = join(dir, "index.html");
    const changed = original.replace('data-clip-id="rosto-inferior"', 'data-clip-id="rosto-inferior" data-playback-rate="2"');
    await writeFile(entry, changed);
    const studio = await startStudio({entry});
    try {
      const composition = await (await fetch(new URL('/api/composition', studio.url))).json() as {revision:string};
      const response = await fetch(new URL('/api/reframe/swap', studio.url), {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({revision:composition.revision})});
      assert.equal(response.status, 400);
      assert.equal(await readFile(entry, 'utf8'), changed);
    } finally { await studio.close(); }
  });
});
