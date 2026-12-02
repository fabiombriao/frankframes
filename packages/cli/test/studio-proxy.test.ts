// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { jpegSize } from "../../engine/src/media.ts";
import { resolveFfmpeg } from "@frankframes/producer";
import type { RenderResult } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import { runStudioPreviewExtraction, runStudioPrimary } from "../src/studio-proxy.ts";
import { withStudioGpuSlot } from "../src/studio-gpu-slot.ts";

const src = "assets/video.mov";
const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"></head><body>
<div data-composition-id="teste" data-width="540" data-height="960" data-fps="30" data-duration="1">
<video data-clip-id="video" data-start="0" data-duration="1" src="${src}"></video>
</div></body></html>`;

async function prepareProject(dir: string) {
  const entry = join(dir, "index.html");
  await mkdir(join(dir, "assets"));
  await writeFile(entry, html);
  return { entry, source: join(dir, src) };
}

function post(url: string, path: string, body: object) {
  return fetch(new URL(path, url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

const enable = (url: string, enabled: boolean, file = src) => post(url, "api/library/proxy", { src: file, enabled });
const library = async (url: string) => (await fetch(new URL("api/library", url))).json() as Promise<Array<{ src: string; proxy?: { key: string; route: string } }>>;
const previewUrl = (url: string, key?: string) => new URL("api/library/preview?" + new URLSearchParams(key ? { src, proxy: key } : { src }), url);
const thumbnailUrl = (url: string, t = "0", source = src) => new URL("api/library/thumbnail?" + new URLSearchParams({ src: source, t }), url);

test("proxy aguardando GPU continua ocupado mesmo após pedido duplicado", {timeout:15000}, () =>
  withTempDir("ff-proxy-wait-disable-", async dir => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = join(dir, "coordination");
    const {entry,source} = await prepareProject(dir), proxy = join(dir,"proxy.mp4");
    await writeFile(source,"original"); await writeFile(proxy,"proxy");
    const occupied = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const holder = withStudioGpuSlot(async () => { occupied.resolve(); await release.promise; }); await occupied.promise;
    let calls = 0; const queued = Promise.withResolvers<void>();
    const studio = await startStudio({entry,rememberProject:false,onProxyQueued:() => queued.resolve(),proxyGenerate:async () => { calls++; return {file:proxy,key:"v1",route:"nvidia",cached:false}; }});
    let settled = false;
    const pending = enable(studio.url,true).finally(() => { settled = true; });
    try {
      await queued.promise; assert.equal(settled,false); assert.equal(calls,0);
      assert.equal((await enable(studio.url,true)).status,409, "pedido duplicado deve ser recusado");
      assert.equal((await enable(studio.url,false)).status,409, "não pode desativar enquanto a geração espera GPU");
      release.resolve(); await holder; assert.equal((await pending).status,200); assert.equal(calls,1);
      assert.equal((await enable(studio.url,false)).status,200);
      assert.equal((await library(studio.url))[0]?.proxy,undefined);
    } finally {
      release.resolve(); await Promise.allSettled([holder,pending]); await studio.close();
      if(previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  }));

test("mídia trocada enquanto proxy espera GPU é recusada antes de gerar", {timeout:15000}, () =>
  withTempDir("ff-proxy-wait-source-", async dir => {
    const previous = process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR;
    process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = join(dir,"coordination");
    const {entry,source} = await prepareProject(dir), proxy = join(dir,"proxy.mp4"); await writeFile(proxy,"proxy");
    let queued = Promise.withResolvers<void>(), calls = 0;
    const studio = await startStudio({entry,rememberProject:false,onProxyQueued:() => queued.resolve(),proxyGenerate:async () => { calls++; return {file:proxy,key:"v1",route:"nvidia",cached:false}; }});
    try {
      for (const mode of ["trocar", "remover"]) {
        await writeFile(source,"original"); queued = Promise.withResolvers<void>();
        const occupied = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
        const holder = withStudioGpuSlot(async () => { occupied.resolve(); await release.promise; }); await occupied.promise;
        const pending = enable(studio.url,true);
        try {
          await queued.promise;
          if (mode === "trocar") await writeFile(source,"alterado"); else await unlink(source);
          release.resolve(); await holder;
          const response = await pending; assert.equal(response.status,409,mode);
          assert.equal(((await response.json()) as {diagnostics:{code:string}[]}).diagnostics[0]?.code,"E_PROXY_CHANGED");
          assert.equal(calls,0,`gerador não deve rodar após ${mode}`);
        } finally { release.resolve(); await Promise.allSettled([holder,pending]); }
      }
      await writeFile(source,"restaurado"); assert.equal((await enable(studio.url,true)).status,200); assert.equal(calls,1);
    } finally {
      await studio.close();
      if(previous === undefined) delete process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR; else process.env.FRANKFRAMES_STUDIO_COORDINATION_DIR = previous;
    }
  }));

test("proxy da Biblioteca alterna, invalida fonte substituída e deixa referência original para exportação", { timeout: 15000 }, () =>
  withTempDir("ff-studio-proxy-", async dir => {
    const { entry, source } = await prepareProject(dir);
    const proxy = join(dir, "proxy.mp4");
    await writeFile(source, "original");
    await writeFile(proxy, "proxy");
    const master = Promise.withResolvers<string>();
    const studio = await startStudio({
      entry, rememberProject: false,
      proxyGenerate: async file => {
        assert.equal(file, source);
        return { file: proxy, key: "v1", route: "nvidia", cached: false };
      },
      exportOptions: {
        resolveFfmpeg: async () => ({ ffmpeg: "ffmpeg", ffprobe: "ffprobe", warnings: [], source: "path" }),
        guard: async () => {},
        render: async options => {
          try {
            assert.equal(options.entry, entry);
            assert.equal(await (options.readSource?.(entry) ?? readFile(entry, "utf8")), html);
            master.resolve(await readFile(source, "utf8"));
          } catch (error) { master.reject(error); throw error; }
          const result: RenderResult = { outPath: options.outPath, frames: 30, durationSeconds: 1, codec: "av1",
            preset: "draft", hasAudio: false, warnings: [], hashes: new Map(), workDir: dir };
          return result;
        },
      },
    });
    try {
      assert.equal((await enable(studio.url, true, "../video.mov")).status, 404);
      assert.equal((await fetch(thumbnailUrl(studio.url, "0", "../video.mov"))).status, 404);
      assert.equal((await fetch(thumbnailUrl(studio.url, "-1"))).status, 400);
      assert.equal((await enable(studio.url, true)).status, 200);
      assert.deepEqual((await library(studio.url))[0]?.proxy, { key: "v1", route: "nvidia" });
      assert.equal(await (await fetch(previewUrl(studio.url))).text(), "original");
      const range = await fetch(previewUrl(studio.url, "v1"), { headers: { range: "bytes=1-3" } });
      assert.equal(range.status, 206);
      assert.equal(await range.text(), "rox");
      assert.equal((await enable(studio.url, false)).status, 200);
      assert.equal((await fetch(previewUrl(studio.url, "v1"))).status, 409);

      assert.equal((await enable(studio.url, true)).status, 200);
      await writeFile(source, "master atualizado");
      assert.equal((await library(studio.url))[0]?.proxy, undefined);
      assert.equal((await fetch(previewUrl(studio.url, "v1"))).status, 409);
      assert.equal(await (await fetch(previewUrl(studio.url))).text(), "master atualizado");

      // Mesmo com um proxy ativo para o novo arquivo, o export usa a referência autoral.
      assert.equal((await enable(studio.url, true)).status, 200);
      assert.equal((await post(studio.url, "api/export", { preset: "draft", output: "final.mp4" })).status, 202);
      assert.equal(await master.promise, "master atualizado");
      assert.equal(await readFile(entry, "utf8"), html);
    } finally { await studio.close(); }
  }));

test("proxy em um projeto libera sua tarefa antes do export de outro projeto", { timeout: 15000 }, () =>
  withTempDir("ff-studio-proxy-budget-", async dir => {
    const editorDir = join(dir, "editor");
    const exportDir = join(dir, "export");
    await mkdir(editorDir);
    await mkdir(exportDir);
    const { entry, source } = await prepareProject(editorDir);
    await writeFile(source, "original");
    const started = Promise.withResolvers<void>();
    const rendering = Promise.withResolvers<boolean>();
    const finish = Promise.withResolvers<void>();
    let proxyStopped = false;
    const editor = await startStudio({ entry, rememberProject: false, proxyGenerate: async (_file, signal) => {
      const canceled = new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      started.resolve();
      await canceled;
      proxyStopped = true;
      signal.throwIfAborted();
      assert.fail("proxy deveria ter sido cancelado");
    } });
    try {
      const project = await prepareProject(exportDir);
      const exporter = await startStudio({ entry: project.entry, rememberProject: false, exportOptions: {
        resolveFfmpeg: async () => ({ ffmpeg: "ffmpeg", ffprobe: "ffprobe", warnings: [], source: "path" }),
        guard: async () => {},
        render: async options => {
          rendering.resolve(proxyStopped);
          await finish.promise;
          return { outPath: options.outPath, frames: 30, durationSeconds: 1, codec: "av1", preset: "draft",
            hasAudio: false, warnings: [], hashes: new Map(), workDir: dir };
        },
      } });
      try {
        const pending = enable(editor.url, true);
        await started.promise;
        assert.equal((await enable(editor.url, true)).status, 409);
        assert.equal((await post(exporter.url, "api/export", { preset: "draft", output: "final.mp4" })).status, 202);
        const interrupted = await pending;
        assert.equal(interrupted.status, 409);
        const body = await interrupted.json() as { diagnostics: Array<{ code: string }> };
        assert.equal(body.diagnostics[0]?.code, "E_STUDIO_PROXY_PREEMPTED");
        assert.equal(await rendering.promise, true);
        assert.equal((await enable(editor.url, true)).status, 409);
        assert.equal((await library(editor.url))[0]?.proxy, undefined);
      } finally { finish.resolve(); await exporter.close(); }
    } finally { await editor.close(); }
  }));

test("timeline retoma extração preemptada e aguarda limpeza antes de liberar o export", { timeout: 5000 }, async () => {
  const started = Promise.withResolvers<void>();
  const rendering = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const lifetime = new AbortController();
  const calls: string[] = [];
  const extraction = runStudioPreviewExtraction(async signal => {
    if (calls.length) {
      calls.push("preview retomado");
      return "quadros prontos";
    }
    calls.push("preview começou");
    started.resolve();
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    calls.push("preview limpo");
    signal.throwIfAborted();
    assert.fail("a primeira extração deveria ceder lugar");
  }, lifetime.signal);
  await started.promise;
  const exported = runStudioPrimary(async () => {
    calls.push("export começou");
    rendering.resolve();
    await finish.promise;
    calls.push("export terminou");
  });
  try {
    await rendering.promise;
    assert.deepEqual(calls, ["preview começou", "preview limpo", "export começou"]);
    const revoked = new AbortController();
    const waiting = runStudioPreviewExtraction(async () => assert.fail("preview cancelado abriu FFmpeg"), revoked.signal);
    revoked.abort();
    await assert.rejects(waiting, { name: "AbortError" });
    finish.resolve();
    assert.equal(await extraction, "quadros prontos");
    assert.deepEqual(calls, ["preview começou", "preview limpo", "export começou", "export terminou", "preview retomado"]);
  } finally { finish.resolve(); lifetime.abort(); await Promise.allSettled([exported, extraction]); }
});

test("EDT-127: exportação e análise locais usam a GPU principal em ordem", { timeout: 5000 }, async () => {
  const start = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const calls: string[] = [];
  const first = runStudioPrimary(async () => { calls.push("export começou"); start.resolve(); await release.promise; calls.push("export terminou"); });
  await start.promise;
  const second = runStudioPrimary(async () => { calls.push("análise começou"); });
  try {
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(calls, ["export começou"]);
    release.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(calls, ["export começou", "export terminou", "análise começou"]);
  } finally { release.resolve(); await Promise.allSettled([first, second]); }
});

test("EDT-127: cancelar trabalho que aguarda GPU não executa nem bloqueia o próximo", { timeout: 5000 }, async () => {
  const start = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const controller = new AbortController(), calls: string[] = [];
  const first = runStudioPrimary(async () => { calls.push("primeiro"); start.resolve(); await release.promise; });
  await start.promise;
  const canceled = runStudioPrimary(async () => { calls.push("cancelado executou"); }, controller.signal);
  const last = runStudioPrimary(async () => { calls.push("último"); });
  try {
    controller.abort();
    await assert.rejects(canceled, { name: "AbortError" });
    assert.deepEqual(calls, ["primeiro"]);
    release.resolve();
    await Promise.all([first, last]);
    assert.deepEqual(calls, ["primeiro", "último"]);
  } finally { release.resolve(); await Promise.allSettled([first, canceled, last]); }
});

test("EDT-127: erro de trabalho principal libera o próximo", { timeout: 5000 }, async () => {
  const first = runStudioPrimary(async () => { throw new Error("falha de análise"); });
  let ran = false;
  const second = runStudioPrimary(async () => { ran = true; });
  await assert.rejects(first, /falha de análise/);
  await second;
  assert.equal(ran, true);
});

test("EDT-127: exportação cancelada enquanto aguarda GPU não inicia o render", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  return (
  withTempDir("ff-export-wait-cancel-", async dir => {
    const { entry, source } = await prepareProject(dir); await writeFile(source, "original");
    await writeFile(entry, '<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="1"><div data-clip-id="a" data-start="0" data-duration="1">Teste</div></main>');
    const start = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const busy = runStudioPrimary(async () => { start.resolve(); await release.promise; });
    await start.promise;
    let rendered = false;
    const studio = await startStudio({ entry, rememberProject: false, exportOptions: {
      resolveFfmpeg: async () => ({ ffmpeg: "ffmpeg", ffprobe: "ffprobe", warnings: [], source: "path" }),
      guard: async () => {},
      render: async () => { rendered = true; throw new Error("render não deveria iniciar"); },
    } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1500, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton'); await page.select('#exportAcceleration', 'standard');
      await page.$eval('#exportOutput', el => { (el as HTMLInputElement).value = 'final.mp4'; });
      const pending = page.waitForResponse(r => r.url().endsWith('/api/export') && r.request().method() === 'POST');
      await page.click('#exportStart');
      const response = await pending;
      assert.equal(response.status(), 202, await response.text());
      await page.waitForFunction(() => document.querySelector('#exportMessage')?.textContent?.includes('Aguardando recursos de vídeo e IA'));
      const waiting = await (await fetch(new URL("api/export", studio.url))).json() as { job: { status: string; waitingResources?: boolean } };
      assert.deepEqual([waiting.job.status, waiting.job.waitingResources], ["running", true]);
      const cancel = page.waitForResponse(r => r.url().endsWith('/api/export/cancel') && r.request().method() === 'POST');
      await page.click('#exportCancel'); assert.equal((await cancel).status(), 200);
      await page.waitForFunction(() => document.querySelector('#exportMessage')?.textContent === 'Export cancelado.');
      const { job } = await (await fetch(new URL("api/export", studio.url))).json() as { job: { status: string; waitingResources?: boolean } };
      assert.equal(job.status, "canceled"); assert.equal(job.waitingResources, false); assert.equal(rendered, false);
      release.resolve(); await busy;
      assert.equal(rendered, false);
    } finally { release.resolve(); await busy; await browser.close(); await studio.close(); }
  }));
});

test("interface da Biblioteca alterna o endereço da prévia pelo botão de proxy", { timeout: 30000 }, async t => {
  let executablePath: string;
  try { executablePath = (await resolveChrome()).path; }
  catch { return t.skip("Chrome headless indisponível"); }
  await withTempDir("ff-studio-proxy-ui-", async dir => {
    const { entry, source } = await prepareProject(dir);
    // Exercita somente as interações da Biblioteca. O aceite CUDA qualifica os bytes da mídia.
    await writeFile(entry, html.replace(/<video.*?<\/video>/, ""));
    await writeFile(source, "original");
    const proxy = join(dir, "proxy.mp4");
    await writeFile(proxy, "proxy");
    const studio = await startStudio({ entry, rememberProject: false, proxyGenerate: async () => ({
      file: proxy, key: "v1", route: "nvidia", cached: false,
    }) });
    try {
      const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        await page.goto(studio.url);
        await page.click("#libraryButton");
        await page.waitForSelector("#libraryProxy", { visible: true });
        await page.click("#libraryProxy");
        await page.waitForFunction(() => document.querySelector("#libraryProxy")?.textContent === "Usar original" &&
          document.querySelector("#libraryPreview video")?.getAttribute("src")?.includes("proxy=v1"));
        assert.equal(await page.$eval("#libraryProxy", button => button.textContent), "Usar original");
        assert.match(await page.$eval("#libraryProxyStatus", status => status.textContent ?? ""), /CUDA/);
        await page.click("#libraryProxy");
        await page.waitForFunction(() => document.querySelector("#libraryProxy")?.textContent === "Gerar proxy");
        assert.equal(await page.$eval("#libraryPreview video", video => new URL(video.src).searchParams.has("proxy")), false);
      } finally { await browser.close(); }
    } finally { await studio.close(); }
  });
});

test("aceite CUDA: Biblioteca e timeline mostram proxy de um MOV real", { timeout: 90000 }, async t => {
  const fixture = process.env.FRANKFRAMES_PROXY_SOURCE_VIDEO;
  if (!fixture) return t.skip("defina FRANKFRAMES_PROXY_SOURCE_VIDEO");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-studio-proxy-nvidia-", async dir => {
    const { entry, source } = await prepareProject(dir);
    await writeFile(entry, html.replace('data-duration="1" src=', 'data-duration="0.3" data-offset="0.325" src='));
    execFileSync(pair.ffmpeg, ["-v", "error", "-xerror", "-nofind_stream_info", "-i", fixture, "-map", "0:v:0",
      "-map", "0:a:0", "-t", "2", "-c", "copy", source], { windowsHide: true });
    const original = await readFile(source);
    const studio = await startStudio({ entry, proxyCacheDir: join(dir, "cache"), thumbnailCacheDir: join(dir, "thumbs"), rememberProject: false });
    try {
      const firstThumb = await fetch(thumbnailUrl(studio.url, "0.325"));
      assert.equal(firstThumb.status, 200, firstThumb.ok ? "" : await firstThumb.text());
      assert.equal(firstThumb.headers.get("x-frankframes-video-route"), "nvidia");
      assert.equal(firstThumb.headers.get("content-type"), "image/jpeg");
      const firstSize = jpegSize(Buffer.from(await firstThumb.arrayBuffer()));
      assert.equal(Math.max(firstSize.width, firstSize.height), 256);
      const tag = firstThumb.headers.get("etag");
      assert.ok(tag);
      const cached = await fetch(thumbnailUrl(studio.url, "0.325"), { headers: { "If-None-Match": tag } });
      assert.equal(cached.status, 304);
      const response = await enable(studio.url, true);
      const result = await response.json() as { proxy?: { key: string; route: string }; cached?: boolean };
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(result.proxy?.route, "nvidia");
      const delivered = new Uint8Array(await (await fetch(previewUrl(studio.url, result.proxy!.key))).arrayBuffer());
      const file = join(dir, "delivered.mp4");
      await writeFile(file, delivered);
      const probeTracks = (media: string) => JSON.parse(execFileSync(pair.ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries",
        "stream=codec_name,width,height:stream_side_data=rotation", "-of", "json", media], { encoding: "utf8", windowsHide: true })).streams;
      const tracks = probeTracks(file);
      const sourceTrack = probeTracks(source)[0];
      assert.equal(tracks[0]?.codec_name, "av1");
      assert.equal(Math.max(tracks[0]?.width, tracks[0]?.height), 960);
      const rotation = (track: typeof sourceTrack) => track.side_data_list?.find((side: { rotation?: number }) => side.rotation !== undefined)?.rotation ?? 0;
      assert.equal(rotation(tracks[0]), rotation(sourceTrack));
      assert.ok(Math.abs(tracks[0].width / tracks[0].height - sourceTrack.width / sourceTrack.height) < 0.01);
      assert.equal(tracks[1]?.codec_name, "aac");
      const proxyThumb = await fetch(thumbnailUrl(studio.url, "0.325"), { headers: { "If-None-Match": tag } });
      assert.equal(proxyThumb.status, 200);
      assert.notEqual(proxyThumb.headers.get("etag"), tag);
      assert.deepEqual(jpegSize(Buffer.from(await proxyThumb.arrayBuffer())), firstSize);
      assert.equal(firstSize.height > firstSize.width, (rotation(sourceTrack) % 180 !== 0
        ? sourceTrack.width > sourceTrack.height : sourceTrack.height > sourceTrack.width));
      const timeline = await fetch(new URL("preview", studio.url));
      const markup = await timeline.text();
      assert.equal(timeline.status, 200, markup.slice(0, 500));
      const match = /window\.__ffMedia=(.+?);<\/script>/.exec(markup);
      assert.ok(match);
      const { clips: [clip] } = JSON.parse(match[1]!);
      assert.equal(clip.offset, 0.325);
      assert.equal(clip.frameCount, 9);
      const jpeg = await fetch(new URL(`__ff_media/${clip.dir}/000000.jpg`, studio.url));
      assert.equal(jpeg.status, 200);
      const size = jpegSize(Buffer.from(await jpeg.arrayBuffer()));
      assert.equal(Math.max(size.width, size.height), 960);
      assert.equal(Math.max(clip.orientation.displayWidth, clip.orientation.displayHeight), Math.max(sourceTrack.width, sourceTrack.height));
      const chrome = await resolveChrome();
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"],
        defaultViewport: { width: 1400, height: 900 } });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        const diagnostics: string[] = [];
        page.on("pageerror", error => diagnostics.push(String(error)));
        page.on("response", response => {
          if (response.url().includes("/thumbnail?")) diagnostics.push(response.status() + " " + response.url());
        });
        await page.goto(studio.url);
        await page.waitForSelector('[data-clip-id="video"] .clip-thumb.is-ready', { timeout: 10000 }).catch(async error => {
          const timeline = await page.$eval("#timelineScroll", element => element.textContent?.trim());
          throw new Error(JSON.stringify({ diagnostics, timeline }), { cause: error });
        });
        assert.equal(await page.$eval("img.clip-thumb.is-ready", image => Math.max(image.naturalWidth, image.naturalHeight)), 256);
        await page.click("#libraryButton");
        await page.waitForFunction(() => document.querySelector<HTMLVideoElement>("#libraryPreview video")?.poster.includes("/api/library/thumbnail?"));
      } finally { await browser.close(); }
      assert.deepEqual(await readFile(source), original);
      assert.equal((await enable(studio.url, false)).status, 200);
      assert.equal((await (await enable(studio.url, true)).json() as { cached?: boolean }).cached, true);
    } finally { await studio.close(); }
  });
});

test("aceite GPU: Biblioteca serve miniatura espelhada de vídeo real", { timeout: 90000 }, async t => {
  const fixture = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !fixture) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-studio-thumb-mirror-", async dir => {
    const { entry, source } = await prepareProject(dir);
    execFileSync(pair.ffmpeg, ["-v", "error", "-display_rotation", "0", "-display_vflip", "-i", fixture, "-map", "0:v:0", "-t", "1", "-c", "copy", "-y", source], { windowsHide: true });
    const studio = await startStudio({ entry, thumbnailCacheDir: join(dir, "thumbs"), rememberProject: false });
    try {
      const response = await fetch(thumbnailUrl(studio.url));
      assert.equal(response.status, 200, response.ok ? "" : await response.text());
      assert.equal(response.headers.get("x-frankframes-video-route"), "nvidia");
      assert.equal(response.headers.get("content-type"), "image/jpeg");
      const size = jpegSize(Buffer.from(await response.arrayBuffer()));
      assert.equal(Math.max(size.width, size.height), 256);
      const tag = response.headers.get("etag"); assert.ok(tag);
      assert.equal((await fetch(thumbnailUrl(studio.url), { headers: { "If-None-Match": tag } })).status, 304);
    } finally { await studio.close(); }
  });
});

test("aceite GPU: master CEF/Vulkan usa o novo original após trocar a mídia pelo mesmo nome", { timeout: 120000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("ative FRANKFRAMES_GPU_ACCEPTANCE=1");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-studio-proxy-master-", async dir => {
    const { entry, source } = await prepareProject(dir);
    const replacement = join(dir, "blue.mov");
    await writeFile(entry, html.replace('data-width="540" data-height="960"', 'data-width="1280" data-height="720"')
      .replace(`src="${src}"`, `src="${src}" style="position:fixed;left:0;top:0;width:1280px;height:720px;object-fit:cover" data-has-audio="false"`));
    const fixture = (color: string, file: string) => execFileSync(pair.ffmpeg, ["-v", "error", "-xerror",
      "-init_hw_device", "cuda=source", "-filter_hw_device", "source", "-f", "lavfi", "-i", `color=c=${color}:s=1280x720:r=30:d=1`,
      "-vf", "format=nv12,hwupload", "-c:v", "av1_nvenc", "-f", "mp4", file], { windowsHide: true });
    fixture("red", source);
    fixture("blue", replacement);
    const studio = await startStudio({ entry, proxyCacheDir: join(dir, "cache"), thumbnailCacheDir: join(dir, "thumbs"), rememberProject: false });
    try {
      const redThumbnail = await fetch(thumbnailUrl(studio.url));
      assert.equal(redThumbnail.status, 200);
      const redEtag = redThumbnail.headers.get("etag");
      assert.ok(redEtag);
      const redImage = Buffer.from(await redThumbnail.arrayBuffer());
      const initial = await enable(studio.url, true);
      const before = (await initial.json() as { proxy?: { key: string } }).proxy?.key;
      assert.equal(initial.status, 200);
      assert.ok(before);
      await rename(replacement, source);
      assert.equal((await fetch(previewUrl(studio.url, before))).status, 409);
      assert.equal((await library(studio.url))[0]?.proxy, undefined);
      const blueThumbnail = await fetch(thumbnailUrl(studio.url), { headers: { "If-None-Match": redEtag } });
      assert.equal(blueThumbnail.status, 200);
      assert.notEqual(blueThumbnail.headers.get("etag"), redEtag);
      assert.notDeepEqual(Buffer.from(await blueThumbnail.arrayBuffer()), redImage);

      const generated = await enable(studio.url, true);
      assert.equal(generated.status, 200);
      assert.notEqual((await library(studio.url))[0]?.proxy?.key, before);
      const output = join(dir, "master.mp4");
      const started = await post(studio.url, "api/export", { preset: "draft", vram: true, strictVram: true, output });
      assert.equal(started.status, 202, await started.text());
      let completed = false;
      for (let n = 0; n < 400; n++) {
        const response = await fetch(new URL("api/export", studio.url));
        const { job } = await response.json() as { job: { status: string; result?: { videoRoute: string; frames: number }; error?: unknown } };
        if (job.status === "done") {
          assert.equal(job.result?.videoRoute, "cef-vulkan");
          assert.equal(job.result?.frames, 30);
          completed = true;
          break;
        }
        assert.ok(job.status === "running" || job.status === "queued", JSON.stringify(job.error));
        await delay(100);
      }
      assert.ok(completed, "exportação não concluiu");
      const pixel = execFileSync(pair.ffmpeg, ["-v", "error", "-xerror", "-init_hw_device", "vulkan=qa:NVIDIA",
        "-filter_hw_device", "qa", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-nofind_stream_info", "-i", output,
        "-vf", "format=vulkan,libplacebo=w=2:h=2:format=rgba,hwdownload,format=rgba", "-frames:v", "1",
        "-an", "-c:v", "rawvideo", "-f", "rawvideo", "pipe:1"], { windowsHide: true });
      assert.equal(pixel.length, 16);
      assert.ok(pixel[2]! >= 220 && pixel[0]! < 30, `master leu a cor anterior: ${pixel.toString("hex")}`);
    } finally { await studio.close(); }
  });
});
