import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile, readdir, symlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { AsyncLocalStorage } from "node:async_hooks";
const testStudio: typeof startStudio = options => { const offsets = new AsyncLocalStorage<number>(); return startStudio({ ...options, transcribeMeasure: async () => 100000, transcribeProvider: options.transcribeProvider && (async config => { const provider = await options.transcribeProvider!(config); return { ...provider, transcribe: async (file, opts) => { const result = await provider.transcribe(file, opts); const offset = offsets.getStore() ?? 0; return { ...result, segments: result.segments.map(s => ({ ...s, start: s.start - offset, end: s.end - offset })), words: result.words?.map(w => ({ ...w, start: w.start - offset, end: w.end - offset })) }; } }; }), transcribeExtract: async (source, offset, duration, signal, run) => { signal.throwIfAborted(); await offsets.run(offset, () => run(source)); } }); };
import puppeteer, { type Browser } from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { TranscribeError } from "@frankframes/transcribe";
import { loadComposition } from "@frankframes/contract";
import { buildCaptionComposition, clipLinkGroups, readCaptionFile } from "@frankframes/producer";

function testWave(seconds: number): Buffer {
  const samples = seconds * 16_000;
  const wave = Buffer.alloc(44 + samples * 2);
  wave.write("RIFF", 0); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(16_000, 24); wave.writeUInt32LE(32_000, 28); wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34); wave.write("data", 36); wave.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wave.writeInt16LE(Math.round(1000 * Math.sin(i * Math.PI / 20)), 44 + i * 2);
  return wave;
}

test("EDT-130 recusa aplicar legenda se mídia muda antes da fila", { timeout: 30000 }, async t => {
  const dir = await tempDir(t, "ff-transcribe-queue-stale-"), entry = join(dir, "index.html"), audio = join(dir, "a.wav");
  const html = '<main data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="3" src="a.wav"></audio></main>';
  const initial = testWave(4); await writeFile(entry, html); await writeFile(audio, initial);
  const reached = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const studio = await testStudio({ entry, beforeTranscriptionQueue: async () => { reached.resolve(); await resume.promise; }, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", text: "olá", segments: [], words: [{ word: "olá", start: .2, end: .5 }] }) }) });
  const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const transcribed = await post("api/transcribe", { clipId: "a", provider: "local" }); assert.equal(transcribed.status, 200);
    const token = await transcribed.json() as object, history = await (await fetch(studio.url + "api/history")).text();
    const applying = post("api/transcribe/apply", token);
    await reached.promise;
    const changed = Buffer.from(initial); changed[50] = changed[50]! ^ 1; await writeFile(audio, changed);
    resume.resolve();
    const response = await applying;
    assert.equal(response.status, 409, await response.clone().text()); assert.match(await response.text(), /E_SOURCE_STALE/);
    assert.equal(await readFile(entry, "utf8"), html); assert.equal(await (await fetch(studio.url + "api/history")).text(), history);
    assert.deepEqual(await readFile(audio), changed);
    assert.deepEqual((await readdir(join(dir, "compositions"))).filter(name => name.startsWith("srt-")), []);
  } finally { resume.resolve(); await studio.close(); }
});

test("EDT-131 legenda bilíngue mantém cues, escapa texto e só grava após tradução completa", { timeout: 30000 }, async t => {
  let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
  let browser: Browser | undefined;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await studio?.close(); }
  });
  const dir = await tempDir(t, "ff-caption-translation-");
  const entry = join(dir, "index.html");
  const html = '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="7"><audio data-clip-id="a" data-start="2" data-duration="3" data-offset="1" src="a.wav"></audio></div>';
  await writeFile(entry, html);
  await writeFile(join(dir, "a.wav"), testWave(4));
  const words = [
    { word: "Olá", start: 1.2, end: 1.4 },
    { word: "mundo.", start: 1.4, end: 1.8 },
    { word: "Vamos", start: 2.6, end: 2.8 },
    { word: "editar.", start: 2.8, end: 3.1 },
  ];
  let mode = "fail";
  let calls = 0;
  const start = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<void>();
  studio = await testStudio({ entry, transcribeProvider: async config => ({
    name: "fake",
    transcribe: async () => ({ provider: "fake", text: "Olá mundo. Vamos editar.", segments: [], words }),
    ...(config?.provider === "groq" ? { translate: async (texts: readonly string[], options: { to: string }) => {
      calls++;
      assert.deepEqual(texts, ["Olá mundo.", "Vamos editar."]);
      assert.equal(options.to, "en-US");
      if (mode === "fail") throw new Error("privado");
      if (mode === "wait") { start.resolve(); await allow.promise; }
      return ["Hello <world>.", "Let's edit."];
    } } : {}),
  }) });
  const base = studio.url;
  const post = (route: string, body: object) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const transcribe = async (provider: string) => {
    const response = await post("api/transcribe", { clipId: "a", provider });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json() as Promise<{ canTranslate: boolean; token: string; revision: string; clipId: string }>;
  };
  const local = await transcribe("local");
  assert.equal(local.canTranslate, false);
  assert.equal((await post("api/transcribe/apply", { ...local, translateTo: "en-US" })).status, 400);
  const session = await transcribe("groq");
  assert.equal(session.canTranslate, true);
  assert.equal((await post("api/transcribe/apply", { ...session, translateTo: "not a locale" })).status, 400);
  const failure = await post("api/transcribe/apply", { ...session, translateTo: "en-us" });
  assert.equal(failure.status, 502);
  assert.doesNotMatch(await failure.text(), /privado/);
  assert.equal(await readFile(entry, "utf8"), html);
  assert.equal(calls, 1);
  mode = "wait";
  const delayed = post("api/transcribe/apply", { ...session, translateTo: "en-US" });
  try {
    await start.promise;
    await writeFile(entry, html + "\n<!-- editado -->");
  } finally {
    allow.resolve();
  }
  assert.equal((await delayed).status, 409);
  assert.equal(await readFile(entry, "utf8"), html + "\n<!-- editado -->");
  await writeFile(entry, html);
  mode = "success";
  const success = await post("api/transcribe/apply", { ...await transcribe("groq"), translateTo: "en-US", style: "box" });
  assert.equal(success.status, 200, await success.clone().text());
  const { src } = await success.json() as { src: string };
  const caption = await readFile(join(dir, src), "utf8");
  assert.match(caption, /Olá mundo\.<br>Hello &lt;world&gt;\./);
  assert.deepEqual(readCaptionFile(caption).cues.map(cue => [cue.start, cue.end, cue.text]), [
    [2.2, 2.8, "Olá mundo.\nHello <world>."], [3.6, 4.1, "Vamos editar.\nLet's edit."],
  ]);
  assert.equal((await post("api/undo", {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), html);

  const chrome = await resolveChrome();
  browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, defaultViewport: { width: 1600, height: 900 }, args: ["--no-sandbox"] });
  const page = await browser.newPage(); page.setDefaultTimeout(60_000);
  await page.goto(base);
  const bar = '.clip-bar[data-clip-id="a"]';
  await page.waitForSelector(bar);
  await page.$eval(bar, elem => elem.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await page.select("#transcribeProvider", "local");
  await page.click("#transcribeButton");
  await page.waitForSelector("#transcribeApply", { visible: true });
  assert.equal(await page.$eval("#transcribeTranslation", element => (element as HTMLElement).hidden), true);
  await page.select("#transcribeProvider", "groq");
  await page.click("#transcribeButton");
  await page.waitForSelector("#transcribeTranslation", { visible: true });
  assert.equal(calls, 3);
  await page.type("#transcribeTranslationLanguage", "en-US");
  await page.click("#transcribeTranslate");
  await page.waitForFunction(() => document.querySelector("#transcribeResult")?.textContent === "Legendas bilíngues aplicadas.");
  assert.equal(calls, 4);
  assert.match(await readFile(entry, "utf8"), /data-composition-src=/);
});

test("EDT-131 aplica corte nas faixas vinculadas, preserva mídias e desfaz de uma vez", async t => {
  const dir = await tempDir(t, "ff-transcript-cut-");
  const entry = join(dir, "index.html");
  const html = '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="5" data-ff-markers="1,2,4"><audio data-clip-id="a" data-ff-link-group="g" data-start="1" data-duration="3" src="a.wav"></audio><video data-clip-id="v" data-ff-link-group="g" data-start="1" data-duration="3" data-offset="2" data-playback-rate="2" data-has-audio="false" src="v.mp4"></video><div data-clip-id="legenda" data-start="2.5" data-duration="0.75">Legenda</div><div data-clip-id="karaoke" data-composition-src="caps.html" data-start="1" data-duration="3"></div><div data-clip-id="fim" data-start="a" data-duration="1">Fim</div></div>';
  await writeFile(entry, html);
  await writeFile(join(dir, "a.wav"), "audio original");
  await writeFile(join(dir, "v.mp4"), "video original");
  const words = [
    { word: "vamos", start: 0.35, end: 0.6 },
    { word: "hã", start: 0.9, end: 1.4 },
    { word: "editar", start: 1.65, end: 2.1 },
  ];
  const captionFile = join(dir, "caps.html");
  const captions = buildCaptionComposition([{ start: 0.35, end: 2.1, text: "vamos hã editar", words }], { width: 640, height: 360, style: "karaoke" });
  await writeFile(captionFile, captions);
  const studio = await testStudio({ entry, transcribeProvider: async () => ({
    name: "fake", transcribe: async () => ({ provider: "fake", text: "vamos hã editar", segments: [], words }),
  }) });
  t.after(() => studio.close());
  const post = (route: string, body: object) => fetch(studio.url + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const response = await post("api/transcribe", { clipId: "a", provider: "local" });
  assert.equal(response.status, 200, await response.clone().text());
  const session = await response.json() as object;
  const historyBeforeReview = await (await fetch(studio.url + "api/history")).text();
  const preview = await post("api/transcribe/review", { ...session, selected: [1] });
  assert.equal(preview.status, 200, await preview.clone().text());
  assert.deepEqual((await preview.json() as {cuts: unknown}).cuts, [{startFrame:57,endFrame:72}]);
  assert.equal(await readFile(entry, "utf8"), html);
  assert.equal(await readFile(captionFile, "utf8"), captions);
  assert.equal(await readFile(join(dir, "a.wav"), "utf8"), "audio original");
  assert.equal(await readFile(join(dir, "v.mp4"), "utf8"), "video original");
  assert.equal(await (await fetch(studio.url + "api/history")).text(), historyBeforeReview);
  const applied = await post("api/transcribe/cuts", { ...session, selected: [1] });
  assert.equal(applied.status, 200, await applied.clone().text());
  const changed = await readFile(entry, "utf8");
  const { clips, duration } = loadComposition(changed);
  assert.deepEqual(duration, { kind: "authored", seconds: 4.5 });
  const groups = clipLinkGroups(changed);
  assert.equal(groups.size, 4);
  const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
  const parts = clips.filter(clip => groups.has(clip.id)).map(clip => [clip.tag, round(clip.start!), round(clip.end!), round(clip.offset), clip.playbackRate]).sort();
  assert.deepEqual(parts, [
    ["audio", 1, 1.9, 0, 1], ["audio", 1.9, 3.5, 1.4, 1],
    ["video", 1, 1.9, 2, 2], ["video", 1.9, 3.5, 4.8, 2],
  ]);
  assert.equal(clips.find(clip => clip.id === "legenda")?.start, 2);
  assert.equal(clips.find(clip => clip.id === "fim")?.start, 3.5);
  assert.equal(clips.find(clip => clip.id === "karaoke")?.end, 3.5);
  const changedCaptions = await readFile(captionFile, "utf8");
  assert.deepEqual(readCaptionFile(changedCaptions).cues.flatMap(cue => cue.words), [
    { word: "vamos", start: 0.35, end: 0.9 }, { word: "editar", start: 1.15, end: 1.6 },
  ]);
  assert.equal((await post("api/undo", {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), html);
  assert.equal(await readFile(captionFile, "utf8"), captions);
  assert.equal((await post("api/redo", {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), changed);
  assert.equal(await readFile(captionFile, "utf8"), changedCaptions);
  assert.equal(await readFile(join(dir, "a.wav"), "utf8"), "audio original");
  assert.equal(await readFile(join(dir, "v.mp4"), "utf8"), "video original");
  assert.equal((await post("api/transcribe/cuts", { ...session, selected: [1] })).status, 409);
});

test("EDT-131 recusa corte dentro de transição sem alterar arquivos ou histórico", async t => {
  const dir = await tempDir(t, "ff-transcript-transition-");
  const entry = join(dir, "index.html");
  const html = '<div data-composition-id="x" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="4" src="a.wav"></audio><div data-clip-id="antes" data-start="0" data-duration="2">Antes</div><div data-clip-id="depois" data-start="antes - 0.6" data-duration="2" data-transition="dissolver">Depois</div></div>';
  await writeFile(entry, html);
  await writeFile(join(dir, "a.wav"), "audio original");
  const studio = await testStudio({ entry, transcribeProvider: async () => ({
    name: "fake", transcribe: async () => ({ provider: "fake", text: "ah", segments: [], words: [{ word: "ah", start: 1.5, end: 1.7 }] }),
  }) });
  t.after(() => studio.close());
  const post = (route: string, body: object) => fetch(studio.url + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const transcription = await post("api/transcribe", { clipId: "a", provider: "local" });
  assert.equal(transcription.status, 200, await transcription.clone().text());
  const historyBefore = await (await fetch(studio.url + "api/history")).text();
  const result = await post("api/transcribe/cuts", { ...await transcription.json() as object, selected: [0] });
  assert.equal(result.status, 400, await result.clone().text());
  assert.match(await result.text(), /atravessa a transição/);
  assert.equal(await readFile(entry, "utf8"), html);
  assert.equal(await (await fetch(studio.url + "api/history")).text(), historyBefore);
});

test("EDT-131 recusa abrir revisão quando mídia foi substituída sem mudar nome", async t => {
  const dir = await tempDir(t, "ff-transcript-stale-review-");
  const entry = join(dir, "index.html"), audio = join(dir, "a.wav");
  const html = '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="a" data-start="0" data-duration="2" src="a.wav"></audio></div>';
  await writeFile(entry, html); await writeFile(audio, Buffer.from("original"));
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", text: "fala", segments: [], words: [{ word: "fala", start: 0.2, end: 0.8 }] }) }) });
  const post = (route: string, body: object) => fetch(studio.url + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const session = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as object;
    const history = await (await fetch(studio.url + "api/history")).text();
    assert.equal((await post("api/transcribe/review", { ...session, selected: [] })).status, 200);
    await writeFile(audio, Buffer.from("alterado"));
    const review = await post("api/transcribe/review", { ...session, selected: [] });
    assert.equal(review.status, 409, await review.clone().text());
    assert.match(await review.text(), /E_SOURCE_STALE/);
    assert.equal(await readFile(entry, "utf8"), html);
    assert.equal(await (await fetch(studio.url + "api/history")).text(), history);
  } finally { await studio.close(); }
});

test("EDT-131 revisão salta palavras no player e cancela sem gravar alterações", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
  let browser: Browser | undefined;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await studio?.close(); }
  });
  const dir = await tempDir(t, "ff-transcript-review-");
  const entry = join(dir, "index.html");
  const audio = join(dir, "a.wav");
  const html = '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" data-start="1" data-duration="3" src="a.wav"></audio><div data-clip-id="cue" data-start="1" data-duration="2">Legenda original</div></div>';
  const wave = testWave(3);
  await writeFile(entry, html);
  await writeFile(audio, wave);
  const words = [
    { word: "vamos", start: 0.35, end: 0.6 },
    { word: "hã", start: 0.9, end: 1.4 },
    { word: "editar", start: 1.65, end: 2.1 },
  ];
  studio = await testStudio({ entry, transcribeProvider: async () => ({
    name: "fake", transcribe: async () => ({ provider: "fake", text: "vamos hã editar", segments: [], words }),
  }) });
  browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, defaultViewport: { width: 1600, height: 900 }, args: ["--no-sandbox"] });
  const url = studio.url;
  const post = (route: string, body: object) => fetch(url + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const session = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as object;
  const historyBefore = await (await fetch(studio.url + "api/history")).text();
  const projected = await post("api/transcribe/review", { ...session, selected: [1] });
  assert.equal(projected.status, 200, await projected.clone().text());
  assert.deepEqual((await projected.json() as { cuts: unknown }).cuts, [{ startFrame: 57, endFrame: 72 }]);
  assert.equal((await post("api/transcribe/review", { ...session, selected: [1, 1] })).status, 400);

  const page = await browser.newPage(); page.setDefaultTimeout(60_000);
  await page.goto(studio.url);
  const clip = '.clip-bar[data-clip-id="a"]';
  await page.waitForSelector(clip);
  await page.$eval(clip, elem => elem.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await page.select("#transcribeProvider", "local");
  await page.click("#transcribeButton");
  await page.waitForSelector("#transcriptReviewButton", { visible: true });
  await page.click("#transcriptReviewButton");
  await page.waitForSelector('[data-word-index="1"]');
  assert.equal(await page.$$eval("#transcriptWords input:checked", items => items.length), 0);
  await page.click("#transcriptMarkSuggested");
  assert.deepEqual(await page.$$eval("#transcriptWords input:checked", items => items.map(item => (item as HTMLElement).dataset.wordIndex)), ["1"]);
  const player = await (await page.waitForSelector("#player"))?.contentFrame();
  assert.ok(player);
  await player.waitForFunction("typeof window.__ff?.startLive === 'function'");
  await player.evaluate(`window.__ff.stopLive(); window.__ff.seek(350);
    window.reviewTransport = [];
    window.__ff.transportHooks.push(event => window.reviewTransport.push(event));`);
  await page.click("#transcriptPlayCuts");
  await page.waitForFunction(() => document.querySelector("#transcriptReviewStatus")?.textContent?.includes("Tocando a prévia"));
  try {
    await player.waitForFunction("window.reviewTransport.some(event => event.type === 'start' && Math.abs(event.ms - 2400) < 1)", { timeout: 4000 });
  } catch (error) {
    const transport = await player.evaluate("({ events: window.reviewTransport, now: window.__ff.now(), errors: window.__ff.liveErrors })");
    assert.fail(JSON.stringify(transport) + "\n" + error);
  }
  await page.click("#transcriptCancelReview");
  assert.equal(await player.evaluate("window.__ff.now()"), 350);
  assert.equal(await player.evaluate("window.__ff.playing()"), false);
  assert.equal(await readFile(entry, "utf8"), html);
  assert.deepEqual(await readFile(audio), wave);
  assert.equal(await (await fetch(studio.url + "api/history")).text(), historyBefore);
  await writeFile(audio, Buffer.concat([wave, Buffer.from([0])]));
  assert.equal((await post("api/transcribe/review", { ...session, selected: [1] })).status, 409);
  await writeFile(audio, wave);
  await player.evaluate("window.__ff.startLive(350)");
  await page.click("#transcriptReviewButton");
  await page.waitForSelector('[data-word-index="1"]');
  await page.click("#transcriptMarkSuggested");
  await page.click("#transcriptPlayCuts");
  await page.waitForFunction(() => document.querySelector("#transcriptReviewStatus")?.textContent?.includes("Tocando a prévia"));
  await page.click("#transcriptCancelReview");
  assert.equal(await player.evaluate("window.__ff.playing()"), true);
  const restoredTime = await player.evaluate("window.__ff.now()") as number;
  assert.ok(restoredTime >= 350 && restoredTime < 1900, `tempo restaurado: ${restoredTime}`);
  await player.evaluate("window.__ff.stopLive()");
  assert.equal(await readFile(entry, "utf8"), html);
  assert.deepEqual(await readFile(audio), wave);
  assert.equal(await (await fetch(studio.url + "api/history")).text(), historyBefore);
  await page.click("#transcriptReviewButton");
  await page.waitForSelector('[data-word-index="1"]');
  await page.click("#transcriptMarkSuggested");
  await page.click("#transcriptApplyCuts");
  await page.waitForSelector("#transcriptConfirmCuts", { visible: true });
  await page.click("#transcriptBackToReview");
  assert.equal(await readFile(entry, "utf8"), html);
  await page.click("#transcriptApplyCuts");
  await page.click("#transcriptConfirmApply");
  await page.waitForFunction(() => document.querySelector("#transcribeResult")?.textContent === "Cortes aplicados.");
  assert.deepEqual(loadComposition(await readFile(entry, "utf8")).duration, { kind: "authored", seconds: 4.5 });
});

test("Studio entrega a chave configurada ao provedor sem retorná-la ao navegador", async t => {
  const dir = await tempDir(t, "ff-transcribe-env-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "a");
  const previous = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "credential-for-test-only";
  const studio = await testStudio({ entry, transcribeProvider: async config => {
    assert.equal(config?.apiKey, "credential-for-test-only");
    return { name: "fake", transcribe: async () => ({ provider: "fake", text: "oi", segments: [{ start: 0, end: 1, text: "oi" }] }) };
  } });
  try {
    const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /credential-for-test-only/);
  } finally {
    await studio.close();
    if (previous === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = previous;
  }
});

test("transcrição local orienta sobre executável ausente sem expor o caminho", async (t) => {
  const dir = await tempDir(t, "ff-transcribe-missing-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "a");
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "local", transcribe: async () => { throw new TranscribeError("E_WHISPER_MISSING", "caminho privado"); } }) });
  try {
    const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "local" }) });
    const body = await response.text();
    assert.equal(response.status, 502);
    assert.match(body, /E_WHISPER_MISSING/);
    assert.match(body, /FRANKFRAMES_WHISPER_BIN/);
    assert.match(body, /apenas o modelo/);
    assert.doesNotMatch(body, /caminho privado/);
  } finally { await studio.close(); }
});

test("transcrição seleciona uma fonte e recusa caminhos externos e falhas do provedor", async (t) => {
  const dir = await tempDir(t, "ff-transcribe-");
  const entry = join(dir, "index.html");
  const html = `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio><audio data-clip-id="b" data-start="1" data-duration="1" src="b.wav"></audio><audio data-clip-id="escape" data-start="2" data-duration="1" src="../outside.wav"></audio><audio data-clip-id="link" data-start="2" data-duration="1" src="link.wav"></audio></div></body></html>`;
  await writeFile(entry, html); await writeFile(join(dir, "a.wav"), "a"); await writeFile(join(dir, "b.wav"), "b");
  const outside = join(dirname(dir), `outside-${Date.now()}.wav`); await writeFile(outside, "x");
  let link = true; try { await symlink(outside, join(dir, "link.wav"), "file"); } catch { link = false; }
  let calls = 0; let fail = false;
  const server = await testStudio({ entry, transcribeProvider: async (config) => ({ name: "fake", transcribe: async (file, opts) => { calls++; assert.equal(file, join(dir, "b.wav")); assert.equal(config?.provider, "groq"); assert.equal(opts?.language, "pt"); if (fail) throw new Error("secret-token"); return { text: "oi", segments: [], words: [{ word: "oi", start: 0, end: 1 }], provider: "fake" }; } }) });
  const request = (clipId: string) => fetch(server.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId, provider: "groq", language: "pt" }) });
  try {
    const ok = await request("b"); assert.equal(ok.status, 200); const result = await ok.json() as { clipId: string; words: unknown[] }; assert.equal(result.clipId, "b"); assert.equal(result.words.length, 1);
    assert.equal((await request("escape")).status, 400); if (link) assert.equal((await request("link")).status, 400); assert.equal(calls, 1);
    fail = true; const bad = await request("b"); assert.equal(bad.status, 502); assert.doesNotMatch(await bad.text(), /secret-token/); assert.equal(await readFile(entry, "utf8"), html);
  } finally { await server.close(); await import("node:fs/promises").then(({ rm }) => rm(outside, { force: true })); }
});


test("EDT-130: escolha explícita, áudio e vídeo e interface durante troca", { timeout: 30000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-transcribe-ui-");
  const entry = join(dir, "index.html");
  const html = `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio><video data-clip-id="v" data-start="1" data-duration="1" src="v.mp4"></video><video data-clip-id="silent" data-has-audio="false" data-start="2" data-duration="1" src="v.mp4"></video></div></body></html>`;
  await writeFile(entry, html); await writeFile(join(dir, "a.wav"), "a"); await writeFile(join(dir, "v.mp4"), "v");
  let release!: () => void; const pending = new Promise<void>(resolve => { release = resolve; });
  let calls = 0; let failUi = false;
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async (file, options) => {
    calls++; if (failUi) throw new Error("secret-token");
    if (file.endsWith("a.wav")) {
      const signal = options?.signal; signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const abort = () => { signal?.removeEventListener("abort", abort); reject(signal?.reason); };
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) return abort();
        void pending.then(() => { signal?.removeEventListener("abort", abort); resolve(); });
      });
    }
    return { provider: "fake", text: file.endsWith("a.wav") ? "Áudio antigo" : "Vídeo pronto", segments: [{ text: "Vídeo pronto", start: 0, end: 0.5 }], words: [] };
  } }) });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, defaultViewport: { width: 1600, height: 900 }, args: ["--no-sandbox", "--disable-gpu"] });
  try {
    const post = (body: object) => fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post({ clipId: "a" })).status, 400);
    assert.equal((await post({ clipId: "silent", provider: "local" })).status, 400);
    assert.equal(calls, 0);
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.$eval('.clip-bar[data-clip-id="a"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await page.click('#transcribeButton');
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /Escolha/);
    await page.select('#transcribeProvider', 'faster-whisper'); await page.click('#transcribeButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Transcrevendo'));
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /progresso e o tempo restante não estão disponíveis/);
    await page.click('#cancelTranscription');
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /cancelada/);
    await page.click('#generateCaptionsButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Transcrevendo'));
    await page.$eval('.clip-bar[data-clip-id="v"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await page.click('#transcribeButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Vídeo pronto'));
    release(); await new Promise(resolve => setTimeout(resolve, 200));
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /Vídeo pronto/);
    assert.equal(await readFile(entry, 'utf8'), html);
    assert.match(await page.$eval('#transcribeProvider', e => e.textContent!), /Groq \(remoto\)/);
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /karaokê não terá destaque por palavra/);
    assert.equal(await page.$eval('#transcribeApply', e => (e as HTMLElement).hidden), false);
    await page.click('#transcribeApply');
    await page.waitForFunction(() => /Legendas aplicadas|Falha ao aplicar/.test(document.querySelector('#transcribeResult')?.textContent || ''));
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /Legendas aplicadas.*karaokê não terá destaque por palavra/);
    assert.match(await readFile(entry, 'utf8'), /data-composition-src/);
    await page.reload(); await page.waitForSelector('.clip-bar[data-clip-id="v"]');
    assert.match(await readFile(entry, 'utf8'), /data-composition-src/);
    await page.$eval('.clip-bar[data-clip-id="v"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await page.select('#transcribeProvider', 'faster-whisper');
    assert.equal(await page.$$eval('input[name="captionPreset"]', items => items.length), 5);
    assert.equal(await page.$$eval('.caption-preview-karaoke .caption-preview-active', items => items.length), 1);
    const { CAPTION_STYLES } = await import("@frankframes/producer");
    for (const [name, preset] of Object.entries(CAPTION_STYLES)) {
      const actual = await page.$eval(`.caption-sample-${name}`, e => {
        const css = getComputedStyle(e);
        return [css.backgroundColor, css.textShadow, css.webkitTextStrokeWidth, css.webkitTextStrokeColor];
      });
      const expected = await page.evaluate(preset => {
        const e = document.createElement("span");
        e.style.background = preset.background; e.style.textShadow = preset.shadow; e.style.webkitTextStroke = preset.stroke;
        document.body.append(e); const css = getComputedStyle(e);
        const values = [css.backgroundColor, css.textShadow, css.webkitTextStrokeWidth, css.webkitTextStrokeColor]; e.remove(); return values;
      }, preset);
      assert.deepEqual(actual, expected, name);
    }
    const activeColor = await page.$eval('.caption-preview-active', e => getComputedStyle(e).color);
    assert.equal(activeColor, 'rgb(255, 212, 0)');
    await page.focus('input[name="captionPreset"][value="classic"]');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.$eval('input[name="captionPreset"]:checked', e => (e as HTMLInputElement).value), 'box');
    const labels = await page.$$eval('input[name="captionPreset"]', inputs => inputs.map(e => (e as HTMLInputElement).labels?.[0]?.textContent?.trim() || e.getAttribute('aria-label')));
    assert.ok(labels.every(Boolean));
    await page.click('input[name="captionPreset"][value="glow"]');
    await page.click('#generateCaptionsButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Legendas aplicadas'));
    assert.match(await readFile(entry, 'utf8'), /data-composition-src/);
    await page.$eval('.clip-bar[data-clip-id="v"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    failUi = true; await page.click('#transcribeButton');
    await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('Falha na transcrição'));
    assert.match(await page.$eval('#transcribeResult', e => e.textContent!), /FRANKFRAMES_FASTER_WHISPER_MODEL/);
    assert.doesNotMatch(await page.$eval('#transcribeResult', e => e.textContent!), /secret-token/);
    await page.$eval('.clip-bar[data-clip-id="silent"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    assert.equal(await page.$eval('#transcribeSection', e => (e as HTMLElement).hidden), true);
  } finally { release(); await browser.close(); await studio.close(); }
});

test("EDT-130 aplica palavras no tempo do clip e rejeita revisão antiga", async (t) => {
  const dir = await tempDir(t, "ff-transcribe-apply-");
  const entry = join(dir, "index.html");
  const html = `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="8"><audio data-clip-id="a" data-start="2" data-duration="2" data-offset="1" data-playback-rate="2" src="a.wav"></audio></div></body></html>`;
  await writeFile(entry, html); await writeFile(join(dir, "a.wav"), "audio");
  let empty = false;
  const studio = await testStudio({ entry, transcribeProvider: async (config) => {
    assert.equal(config?.provider, "local");
    assert.ok(config.ffmpeg, "o Studio informa o FFmpeg para preparar o áudio local");
    return { name: "fake", transcribe: async () => ({ provider: "fake", text: "olá", segments: [], words: empty ? [] : [{ word: "olá", start: 2, end: 3 }] }) };
  } });
  const post = async (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const transcription = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as any;
    assert.equal(await readFile(entry, "utf8"), html);
    assert.equal((await post("api/transcribe/apply", { ...transcription, clipId: "outro" })).status, 409);
    assert.equal((await post("api/transcribe/apply", { ...transcription, style: "red; color: red" })).status, 400);
    const applied = await post("api/transcribe/apply", { ...transcription, style: "karaoke" }); assert.equal(applied.status, 200, await applied.clone().text());
    const result = await applied.json() as any;
    const caption = await readFile(join(dir, result.src), "utf8");
    const { readCaptionFile } = await import("@frankframes/producer");
    const cue = readCaptionFile(caption).cues[0]!; assert.equal(cue.start, 2.5); assert.equal(cue.end, 3);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), html);
    const stale = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as any;
    await writeFile(join(dir, "a.wav"), "alterado");
    assert.equal((await post("api/transcribe/apply", stale)).status, 409);
    const changed = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as any;
    empty = true;
    const noWords = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as any;
    const missing = await post("api/transcribe/apply", noWords); assert.equal(missing.status, 400); assert.match(await missing.text(), /não contém palavras/);
    await writeFile(entry, html + " ");
    assert.equal((await post("api/transcribe/apply", changed)).status, 409);
  } finally { await studio.close(); }
});

test("transcrição divide frases, preserva tempos e rejeita alterações durante a leitura", async (t) => {
  const dir = await tempDir(t, "ff-transcribe-phrases-");
  const entry = join(dir, "index.html");
  const media = join(dir, "a.wav");
  await writeFile(entry, `<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="8"><audio data-clip-id="a" data-start="2" data-duration="3" data-offset="1" data-playback-rate="2" src="a.wav"></audio></div>`);
  await writeFile(media, Buffer.alloc(8 * 1024 * 1024, 7));
  let mutate = false;
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => {
    if (mutate) await writeFile(media, "mudou");
    return { provider: "fake", text: "Olá! <mundo> & fim.", segments: [], words: [
      { word: "Olá!", start: 1, end: 1.5 }, { word: "<mundo>", start: 1.6, end: 2 }, { word: "&", start: 2, end: 2.2 }, { word: "fim.", start: 2.2, end: 2.6 },
    ] };
  } }) });
  const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const transcription = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as any;
    const response = await post("api/transcribe/apply", transcription); assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json() as any;
    const caption = await readFile(join(dir, result.src), "utf8");
    const { readCaptionFile } = await import("@frankframes/producer");
    const cues = readCaptionFile(caption).cues;
    assert.equal(cues.length, 2); assert.equal(cues[0]!.start, 2); assert.equal(cues[1]!.start, 2.3);
    assert.match(caption, /&lt;mundo&gt;/); assert.match(caption, /&amp;/);
    mutate = true;
    assert.equal((await post("api/transcribe", { clipId: "a", provider: "local" })).status, 409);
  } finally { await studio.close(); }
});

test("legendas recusam diretório redirecionado e undo não escreve fora do projeto", async (t) => {
  const { mkdir, rename, rm } = await import("node:fs/promises");
  const dir = await tempDir(t, "ff-caption-safe-"); const outside = await tempDir(t, "ff-caption-outside-");
  const entry = join(dir, "index.html");
  await writeFile(entry, `<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="a" data-start="0" data-duration="2" src="a.wav"></audio></div>`);
  await writeFile(join(dir, "a.wav"), "audio");
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", text: "oi", segments: [], words: [{ word: "oi", start: 0, end: 1 }] }) }) });
  const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const token = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as any;
    await mkdir(join(dir, "compositions"), { recursive: true });
    await rm(join(dir, "compositions"), { recursive: true });
    try { await symlink(outside, join(dir, "compositions"), "junction"); } catch { return t.skip("junction indisponível"); }
    const denied = await post("api/transcribe/apply", token); assert.equal(denied.status, 400, await denied.clone().text());
    await rm(join(dir, "compositions"));
    const applied = await post("api/transcribe/apply", token); assert.equal(applied.status, 200, await applied.clone().text());
    const result = await applied.json() as any;
    const caption = await readFile(join(dir, result.src), "utf8");
    const { readCaptionFile } = await import("@frankframes/producer");
    const cueId = readCaptionFile(caption).cues[0]!.id;
    const info = await (await fetch(`${studio.url}api/captions/${result.id}`)).json() as { revision: string; compositionRevision: string };
    const edited = await post(`api/captions/${result.id}/${cueId}`, { text: "alterado", revision: info.revision, compositionRevision: info.compositionRevision }); assert.equal(edited.status, 200, await edited.clone().text());
    const editedCaption = await readFile(join(dir, result.src), "utf8");
    await writeFile(join(outside, result.src.split("/").at(-1)), editedCaption);
    await rename(join(dir, "compositions"), join(dir, "saved-compositions"));
    await symlink(outside, join(dir, "compositions"), "junction");
    assert.equal((await post("api/undo", {})).status, 400);
    assert.equal(await readFile(join(outside, result.src.split("/").at(-1)), "utf8"), editedCaption);
  } finally { await studio.close(); }
});


test("EDT-130 valida e aplica cada modelo nas duas orientações", async (t) => {
  const { CAPTION_STYLES } = await import("@frankframes/producer");
  for (const [width, height] of [[640, 360], [360, 640]] as const) {
    for (const style of ["classic", "box", "karaoke", "outline", "glow"] as const) {
      const dir = await tempDir(t, "ff-styles-");
      const entry = join(dir, "index.html");
      await writeFile(entry, `<div data-composition-id="x" data-width="${width}" data-height="${height}" data-fps="30" data-duration="4"><audio data-clip-id="a" data-start="0" data-duration="2" src="a.wav"></audio></div>`);
      await writeFile(join(dir, "a.wav"), "audio");
      const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", text: "oi", segments: [], words: [{ word: "oi", start: 0, end: 1 }] }) }) });
      const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      try {
        const transcription = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as any;
        const response = await post("api/transcribe/apply", { ...transcription, style });
        assert.equal(response.status, 200, await response.clone().text());
        const result = await response.json() as any;
        const html = await readFile(join(dir, result.src), "utf8");
        assert.ok(html.includes(CAPTION_STYLES[style].shadow));
        assert.match(html, new RegExp(`bottom: ${Math.round(height * (height > width ? 0.18 : 0.12))}px`));
      } finally { await studio.close(); }
    }
  }
});

test("segmentos de áudio são recortados na timeline e reversíveis", async (t) => {
  const dir = await tempDir(t, "ff-segments-"); const entry = join(dir, "index.html");
  const html = `<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="8"><audio data-clip-id="a" data-start="2" data-duration="2" data-offset="1" data-playback-rate="2" src="a.wav"></audio></div>`;
  await writeFile(entry, html); await writeFile(join(dir, "a.wav"), "audio");
  let segments = [{start: 1, end: 2, text: "Primeira frase"}, {start: 4, end: 5, text: "Última frase"}];
  const studio = await testStudio({ entry, transcribeProvider: async () => ({name: "fake", transcribe: async () => ({provider: "fake", text: "texto", segments, words: []})}) });
  const post = (path: string, body: object) => fetch(studio.url + path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
  const transcribe = async () => (await (await post("api/transcribe", {clipId: "a", provider: "local"})).json()) as any;
  try {
    const token = await transcribe(); const applied = await post("api/transcribe/apply", {...token, style: "karaoke"});
    assert.equal(applied.status, 200, await applied.clone().text()); const result = await applied.json() as any;
    const { readCaptionFile } = await import("@frankframes/producer"); const cues = readCaptionFile(await readFile(join(dir, result.src), "utf8")).cues;
    assert.deepEqual(cues.map(c => [c.start, c.end, c.text, c.words]), [[2, 2.5, "Primeira frase", null], [3.5, 4, "Última frase", null]]);
    assert.equal((await post("api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), html);
    segments = [{start: 5, end: 6, text: "fora"}]; const outside = await post("api/transcribe", {clipId: "a", provider: "local"}); assert.equal(outside.status, 502);
    segments = [{start: 6, end: 5, text: "inválido"}]; assert.notEqual((await post("api/transcribe/apply", await transcribe())).status, 200); assert.equal(await readFile(entry, "utf8"), html);
    segments = [{start: 1, end: 2, text: "fala"}]; const stale = await transcribe(); await writeFile(join(dir, "a.wav"), "mudou"); assert.equal((await post("api/transcribe/apply", stale)).status, 409);
    const revision = await transcribe(); await writeFile(entry, html + " "); assert.equal((await post("api/transcribe/apply", revision)).status, 409);
  } finally { await studio.close(); }
});

test("mídia sintética: geração e preview respeitam offset e velocidade em ambas orientações", { timeout: 120000 }, async (t) => {
  const { resolveFfmpeg, readCaptionFile, renderComposition } = await import("@frankframes/producer");
  const { execFileSync } = await import("node:child_process");
  let ffmpeg: string; let ffprobe: string; let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { ({ ffmpeg, ffprobe } = await resolveFfmpeg()); chrome = await resolveChrome(); }
  catch (error) { return t.skip(`dependência indisponível: ${(error as Error).message}`); }
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
  try {
    for (const [width, height] of [[640, 360], [360, 640]] as const) {
      const dir = await tempDir(t, "ff-synthetic-"); const entry = join(dir, "index.html");
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=5", "-y", join(dir, "tone.wav")]);
      await writeFile(entry, `<html><body><div data-composition-id="x" data-root="true" data-width="${width}" data-height="${height}" data-fps="30" data-duration="5" style="position:relative;width:${width}px;height:${height}px"><audio data-clip-id="a" data-start="1" data-duration="2" data-offset="1" data-playback-rate="2" src="tone.wav"></audio></div></body></html>`);
      const originalAudio = await readFile(join(dir, "tone.wav"));
      let failProvider = false;
      const studio = await startStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async (file) => { assert.notEqual(file, join(dir, "tone.wav")); if (failProvider) throw new Error("detalhe privado"); return { provider: "fake", text: "teste real", segments: [], words: [{ word: "teste", start: 1, end: 1.4 }, { word: "real", start: 1.4, end: 2 }] }; } }) });
      try {
        const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const transcribed = await post("api/transcribe", { clipId: "a", provider: "local" }); assert.equal(transcribed.status, 200);
        const applied = await post("api/transcribe/apply", { ...await transcribed.json() as object, style: "classic" }); assert.equal(applied.status, 200, await applied.clone().text());
        const result = await applied.json() as { id: string; src: string };
        const captionPath = join(dir, result.src);
        const generated = await readFile(captionPath, "utf8");
        const cue = readCaptionFile(generated).cues[0]!;
        assert.deepEqual([cue.start, cue.end], [1.5, 2]);
        assert.deepEqual(cue.words?.map(w => [w.word, w.start, w.end]), [["teste", 1.5, 1.7], ["real", 1.7, 2]]);
        const info = await (await fetch(studio.url + `api/captions/${result.id}`)).json() as { revision: string; compositionRevision: string };
        const edited = await post(`api/captions/${result.id}/${cue.id}`, { text: "texto real", ...info });
        assert.equal(edited.status, 200, await edited.clone().text());
        const editedHtml = await readFile(captionPath, "utf8");
        assert.equal(readCaptionFile(editedHtml).cues[0]!.text, "texto real");
        assert.equal((await post("api/undo", {})).status, 200);
        assert.equal(await readFile(captionPath, "utf8"), generated);
        assert.equal((await post("api/redo", {})).status, 200);
        assert.equal(await readFile(captionPath, "utf8"), editedHtml);
        failProvider = true;
        const failure = await post("api/transcribe", { clipId: "a", provider: "local" });
        assert.equal(failure.status, 502);
        assert.doesNotMatch(await failure.text(), /detalhe privado/);
        assert.equal(await readFile(captionPath, "utf8"), editedHtml);
        assert.deepEqual(await readFile(join(dir, "tone.wav")), originalAudio);
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        try {
          await page.goto(studio.url + "preview", { waitUntil: "networkidle2" });
          const measure = async (ms: number) => page.evaluate(async (time) => {
            const clock = (window as any).__ff; clock.stopLive(); await clock.seek(time);
            const el = document.querySelector('[data-clip-id$="-cap-0"]') as HTMLElement;
            const root = document.querySelector('[data-composition-id="x"]') as HTMLElement;
            if (!el || !root) throw new Error(JSON.stringify({cue: !!el, root: !!root, clips: Array.from(document.querySelectorAll("[data-clip-id]")).map(e => e.getAttribute("data-clip-id"))}));
            const rect = el.getBoundingClientRect(), bounds = root.getBoundingClientRect();
            return { visible: getComputedStyle(el).visibility, x: (rect.left + rect.right) / 2 - bounds.left, bottom: bounds.bottom - rect.bottom, width: bounds.width, height: bounds.height };
          }, ms);
          await page.reload({ waitUntil: "networkidle2" });
          assert.match(await page.content(), /texto/);
          const before = await measure(1400), during = await measure(1700), after = await measure(2100);
          assert.equal(before.visible, "hidden"); assert.equal(during.visible, "visible"); assert.equal(after.visible, "hidden");
          assert.ok(Math.abs(during.x - during.width / 2) < 2); assert.ok(during.bottom > 0 && during.bottom < during.height / 2);
          if (process.env.FRANKFRAMES_GPU_ACCEPTANCE === "1") {
            await measure(1700);
            const size = 64;
            const shot = await (await page.$('[data-composition-id="x"]'))!.screenshot({ encoding: "base64" });
            const expected = await page.evaluate(async (image, side) => {
              const bitmap = new Image();
              bitmap.src = "data:image/png;base64," + image;
              await bitmap.decode();
              const canvas = new OffscreenCanvas(side, side);
              const context = canvas.getContext("2d")!;
              context.drawImage(bitmap, 0, 0, side, side);
              return Array.from(context.getImageData(0, 0, side, side).data);
            }, shot, size);
            const output = join(dir, "export.mp4");
            const rendered = await renderComposition({
              entry, outPath: output, ffmpeg, ffprobe, gpu: "hardware", codec: "av1", preset: "draft",
              vram: true, strictVram: true, loudness: false, frameRange: { startFrame: 51, endFrame: 52 },
            });
            assert.deepEqual([rendered.frames, rendered.videoRoute], [1, "cef-vulkan"]);
            const actual = execFileSync(ffmpeg, [
              "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan",
              "-i", output, "-vf", `libplacebo=w=${size}:h=${size}:format=rgba,hwdownload,format=rgba`, "-frames:v", "1", "-f", "rawvideo", "pipe:1",
            ], { maxBuffer: size * size * 4 + 1024 });
            assert.equal(actual.length, expected.length);
            let difference = 0;
            for (let i = 0; i < actual.length; i++) if (i % 4 !== 3) difference += Math.abs(actual[i]! - expected[i]!);
            assert.ok(difference / (size * size * 3) < 15, `diferença média: ${difference / (size * size * 3)}`);
          }
        } finally { await page.close(); }
      } finally { await studio.close(); }
    }
  } finally { await browser.close(); }
});

test("transcrições pendentes antigas expiram ao atingir o limite", async (t) => {
  const dir = await tempDir(t, "ff-transcribe-limit-");
  const entry = join(dir, "index.html");
  await writeFile(entry, `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="a" data-start="0" data-duration="3" src="a.wav"></audio></div></body></html>`);
  await writeFile(join(dir, "a.wav"), "simulado");
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", text: "oi", segments: [], words: [{ word: "oi", start: 0, end: 1 }] }) }) });
  const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const results: unknown[] = [];
    for (let i = 0; i < 33; i++) results.push(await (await post("api/transcribe", { clipId: "a", provider: "local" })).json());
    const response = await post("api/transcribe/apply", results[0] as object);
    assert.equal(response.status, 409);
    assert.match(await response.text(), /expirou.*transcreva novamente/i);
    const applied = await post("api/transcribe/apply", results[32] as object);
    assert.equal(applied.status, 200, await applied.clone().text());
  } finally { await studio.close(); }
});

test("transcrição expira com o tempo e recusa resultado grande", async (t) => {
  const dir = await tempDir(t, "ff-transcribe-expiry-");
  const entry = join(dir, "index.html");
  await writeFile(entry, `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="a" data-start="0" data-duration="3" src="a.wav"></audio></div></body></html>`);
  await writeFile(join(dir, "a.wav"), "simulado");
  let large = false;
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", text: "oi", segments: [], words: [{ word: large ? "x".repeat(5 * 1024 * 1024) : "oi", start: 0, end: 1 }] }) }) });
  const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const now = Date.now;
  try {
    const token = await (await post("api/transcribe", { clipId: "a", provider: "local" })).json() as object;
    Date.now = () => now() + 31 * 60 * 1000;
    const expired = await post("api/transcribe/apply", token);
    assert.equal(expired.status, 409); assert.match(await expired.text(), /E_TRANSCRIBE_EXPIRED/);
    Date.now = now;
    large = true;
    const oversized = await post("api/transcribe", { clipId: "a", provider: "local" });
    assert.equal(oversized.status, 413); assert.match(await oversized.text(), /E_TRANSCRIBE_TOO_LARGE/);
  } finally { Date.now = now; await studio.close(); }
});

test("desconexão cancela o provedor e descarta resultado tardio", async (t) => {
  const dir = await tempDir(t, "ff-cancel-studio-"); const entry = join(dir, "index.html");
  const html = `<html><body><div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="3"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio></div></body></html>`;
  await writeFile(entry, html); await writeFile(join(dir, "a.wav"), "fake");
  let started!: () => void; const ready = new Promise<void>(r => { started = r; });
  let aborted!: () => void; const canceled = new Promise<void>(r => { aborted = r; });
  let release!: () => void; const wait = new Promise<void>(r => { release = r; });
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async (_file, options) => {
    options!.signal!.addEventListener("abort", aborted, { once: true }); started(); await wait;
    return { provider: "fake", text: "tardio", segments: [], words: [] };
  } }) });
  try {
    const controller = new AbortController();
    const request = fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }), signal: controller.signal });
    await ready; controller.abort(); await assert.rejects(request); await canceled; release();
    await new Promise(r => setTimeout(r, 50)); assert.equal(await readFile(entry, "utf8"), html);
  } finally { release(); await studio.close(); }
});


test("Faster Whisper no Studio recusa recursos ausentes sem expor caminhos", async t => {
  const dir = await tempDir(t, "ff-studio-faster-missing-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "a");
  const studio = await testStudio({ entry });
  try {
    const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "faster-whisper" }) });
    assert.equal(response.status, 502);
    assert.match(await response.text(), /FRANKFRAMES_FASTER_WHISPER_MODEL/);
  } finally { await studio.close(); }
});


test("aceite real opt-in: Faster Whisper gera legendas no Studio", { timeout: 180000 }, async t => {
  const { FF_TEST_PYTHON, FF_TEST_MODEL, FF_TEST_CUDA_PATHS, FF_TEST_AUDIO } = process.env;
  if (!FF_TEST_PYTHON || !FF_TEST_MODEL || !FF_TEST_CUDA_PATHS || !FF_TEST_AUDIO) return t.skip("defina FF_TEST_PYTHON, FF_TEST_MODEL, FF_TEST_CUDA_PATHS e FF_TEST_AUDIO");
  const dir = await tempDir(t, "ff-studio-faster-real-");
  const { copyFile } = await import("node:fs/promises");
  await copyFile(FF_TEST_AUDIO, join(dir, "video.mp4"));
  const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="8"><video data-clip-id="v" data-start="0" data-duration="8" src="video.mp4"></video></div>');
  const keys = ["FRANKFRAMES_FASTER_WHISPER_PYTHON", "FRANKFRAMES_FASTER_WHISPER_MODEL", "FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS"] as const;
  const before = keys.map(k => process.env[k]);
  [process.env[keys[0]], process.env[keys[1]], process.env[keys[2]]] = [FF_TEST_PYTHON, FF_TEST_MODEL, FF_TEST_CUDA_PATHS];
  const studio = await startStudio({ entry });
  try {
    const post = (path: string, body: object) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const response = await post("api/transcribe", { clipId: "v", provider: "faster-whisper", language: "pt" });
    assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json() as any;
    assert.ok(result.words.length);
    for (const word of result.words) {
      assert.ok(typeof word.word === "string" && word.word.trim().length > 0);
      assert.ok(Number.isFinite(word.start) && Number.isFinite(word.end));
      assert.ok(word.start >= 0 && word.end >= word.start, `tempo inválido: ${JSON.stringify(word)}`);
    }
    if (process.env.FF_TEST_EXPECT_WORD) {
      assert.ok(result.words.some((word: { word: string }) => word.word.toLocaleLowerCase("pt-BR").includes(process.env.FF_TEST_EXPECT_WORD!.toLocaleLowerCase("pt-BR"))), "palavra esperada ausente");
    }
    const applied = await post("api/transcribe/apply", { ...result, style: "karaoke" });
    assert.equal(applied.status, 200, await applied.clone().text());
    const { src } = await applied.json() as { src: string };
    const { readCaptionFile } = await import("@frankframes/producer");
    const cues = readCaptionFile(await readFile(join(dir, src), "utf8")).cues;
    assert.ok(cues.length);
    for (const cue of cues) {
      assert.ok(cue.start >= 0 && cue.end <= 8 && cue.end > cue.start, `legenda fora do trecho: ${JSON.stringify(cue)}`);
      for (const word of cue.words ?? []) assert.ok(word.start >= cue.start && word.end <= cue.end && word.end > word.start);
    }
    assert.match(await readFile(entry, "utf8"), /data-composition-src/);
  } finally {
    await studio.close();
    keys.forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i]; });
  }
});

test("EDT-130: modelos no navegador, padrão, erros e troca rápida", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-model-ui-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "a");
  const studio = await testStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setViewport({ width: 390, height: 844 });
    let mode = "available"; let release!: () => void; let seen: any[] = [];
    await page.setRequestInterception(true);
    page.on("request", async req => {
      if (req.url().endsWith("/api/transcribe/models")) {
        if (mode === "pending") await new Promise<void>(resolve => { release = resolve; });
        if (mode === "error") return void await req.respond({ status: 500, body: "error" });
        return void await req.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ models: mode === "empty" ? [] : [{ id: "base", name: "Base", available: true }, { id: "small", name: "Small", available: false }] }) });
      }
      if (req.url().endsWith("/api/transcribe") && req.method() === "POST") {
        seen.push(JSON.parse(req.postData()!));
        return void await req.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "erro de teste" }) });
      }
      await req.continue();
    });
    await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.$eval('.clip-bar[data-clip-id="a"]', e => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await page.click('[data-panel=inspector]');
    await page.select('#transcribeProvider', 'faster-whisper');
    await page.waitForFunction(() => document.querySelectorAll('#transcribeModel option').length === 2);
    assert.equal(await page.$eval('#transcribeModel', e => (e as HTMLSelectElement).value), '');
    await page.click('#transcribeButton'); await page.waitForFunction(() => document.querySelector('#transcribeResult')?.textContent?.includes('erro de teste'));
    assert.equal('modelId' in seen[0], false);
    await page.select('#transcribeModel', 'base'); await page.click('#transcribeButton');
    await page.waitForFunction(() => !(document.querySelector('#transcribeButton') as HTMLButtonElement).disabled);
    assert.equal(seen[1].modelId, 'base'); assert.doesNotMatch(JSON.stringify(seen), /modelPath|snapshots/);
    mode = 'pending'; await page.select('#transcribeProvider', 'local'); await page.select('#transcribeProvider', 'faster-whisper');
    await page.waitForFunction(() => document.querySelector('#transcribeModelsStatus')?.textContent?.includes('Buscando'));
    await page.select('#transcribeProvider', 'groq'); release();
    await page.waitForFunction(() => (document.querySelector('#transcribeModels') as HTMLElement).hidden);
    await page.evaluate(() => { const p = document.querySelector('#transcribeProvider') as HTMLSelectElement; p.value = 'local'; (document.querySelector('#transcribeButton') as HTMLButtonElement).click(); });
    assert.equal(seen.length, 2);
    mode = 'empty'; await page.select('#transcribeProvider', 'faster-whisper');
    await page.waitForFunction(() => document.querySelector('#transcribeModelsStatus')?.textContent?.includes('Nenhum'));
    mode = 'error'; await page.select('#transcribeProvider', 'local'); await page.select('#transcribeProvider', 'faster-whisper');
    await page.waitForFunction(() => document.querySelector('#transcribeModelsStatus')?.textContent?.includes('Não foi possível'));
  } finally { await browser.close(); await studio.close(); }
});

test("transcreve somente a janela da fonte e devolve tempos absolutos", async t => {
  const { resolveFfmpeg } = await import("@frankframes/producer");
  let ffmpeg: string; let ffprobe: string;
  try { ({ ffmpeg, ffprobe } = await resolveFfmpeg()); } catch { return t.skip("FFmpeg indisponível"); }
  const { execFileSync } = await import("node:child_process");
  const dir = await tempDir(t, "ff-transcribe-window-"); const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="8"><audio data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-playback-rate="2" src="a.wav"></audio></div>');
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=duration=8", "-y", join(dir, "a.wav")]);
  let extracted = "";
  const studio = await startStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async file => {
    extracted = file; assert.notEqual(file, join(dir, "a.wav"));
    const duration = Number(execFileSync(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { encoding: "utf8" }));
    assert.ok(Math.abs(duration - 4) < 0.05);
    return { provider: "fake", text: "oi", segments: [{ start: 0.2, end: 0.8, text: "oi" }], words: [{ start: 0.2, end: 0.8, word: "oi" }] };
  } }) });
  try {
    const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
    assert.equal(response.status, 200, await response.clone().text()); const result = await response.json() as any;
    assert.equal(result.words[0].start, 1.2); assert.equal(result.segments[0].end, 1.8);
    await assert.rejects(readFile(extracted));
  } finally { await studio.close(); }
});


test("extração recusa trecho sem áudio e remove WAV após falha do provedor", async t => {
  const { resolveFfmpeg } = await import("@frankframes/producer"); const { execFileSync } = await import("node:child_process");
  const { ffmpeg } = await resolveFfmpeg(); const dir = await tempDir(t, "ff-transcribe-clean-"); const entry = join(dir, "index.html");
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-y", join(dir, "a.wav")]);
  const html = (offset: number) => `<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" data-start="0" data-duration="1" data-offset="${offset}" src="a.wav"></audio></div>`;
  await writeFile(entry, html(0)); let path = ""; let calls = 0;
  const studio = await startStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async file => { path = file; calls++; throw new Error("falha"); } }) });
  const request = () => fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
  try {
    assert.equal((await request()).status, 502); await assert.rejects(readFile(path));
    await writeFile(entry, html(5)); const empty = await request(); assert.equal(empty.status, 400); assert.match(await empty.text(), /não contém áudio/); assert.equal(calls, 1);
  } finally { await studio.close(); }
});

test("requisições simultâneas preservam offsets independentes", async t => {
  const dir = await tempDir(t, "ff-transcribe-concurrent-"); const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="10"><audio data-clip-id="a" data-start="0" data-duration="1" data-offset="1" src="a.wav"></audio><audio data-clip-id="b" data-start="2" data-duration="1" data-offset="4" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "audio");
  let count = 0; let release!: () => void; const both = new Promise<void>(resolve => { release = resolve; });
  const studio = await startStudio({ entry, transcribeMeasure: async () => 100, transcribeExtract: async (source, _offset, _duration, _signal, run) => run(source), transcribeProvider: async () => ({ name: "fake", transcribe: async () => { if (++count === 2) release(); await both; return { provider: "fake", text: "oi", segments: [{ start: 0, end: 1, text: "oi" }] }; } }) });
  try {
    const request = async (clipId: string) => { const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId, provider: "groq" }) }); assert.equal(response.status, 200); return await response.json() as any; };
    const [a, b] = await Promise.all([request("a"), request("b")]);
    assert.equal(a.segments[0].start, 1); assert.equal(b.segments[0].start, 4);
  } finally { await studio.close(); }
});

test("divide WAV remoto longo e recusa tempos não finitos", async t => {
  const dir = await tempDir(t, "ff-transcribe-bound-"); const entry = join(dir, "index.html");
  const html = (duration: number) => `<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1000"><audio data-clip-id="a" data-start="0" data-duration="${duration}" src="a.wav"></audio></div>`;
  await writeFile(entry, html(900)); await writeFile(join(dir, "a.wav"), "audio"); let calls = 0;
  const studio = await testStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => { calls++; return { provider: "fake", text: "x", segments: [{ start: Infinity, end: 1, text: "x" }] }; } }) });
  const post = () => fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
  try { const large = await post(); assert.equal(large.status, 502); assert.equal(calls, 1); await writeFile(entry, html(1)); assert.equal((await post()).status, 502); } finally { await studio.close(); }
});

test("áudio remoto longo é dividido e os tempos são somados ao offset de cada parte", async t => {
  const dir = await tempDir(t, "ff-transcribe-parts-"); const entry = join(dir, "index.html");
  await writeFile(entry, `<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1300"><audio data-clip-id="a" data-start="0" data-duration="1201" data-offset="10" src="a.wav"></audio></div>`);
  await writeFile(join(dir, "a.wav"), "audio");
  const parts: number[][] = [];
  const studio = await startStudio({ entry, transcribeMeasure: async () => 2000, transcribeExtract: async (source, offset, duration, signal, run) => { parts.push([offset, duration]); signal.throwIfAborted(); await run(source); }, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", text: "oi", segments: [{ start: 0, end: 0.5, text: "oi" }], words: [{ start: 0, end: 0.5, word: "oi" }] }) }) });
  try {
    const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
    assert.equal(response.status, 200, await response.clone().text()); const result = await response.json() as any;
    assert.deepEqual(parts, [[10, 600], [608, 600], [1206, 5]]);
    assert.deepEqual(result.words.map((w: any) => w.start), [10, 608, 1206]);
    assert.deepEqual(result.segments.map((s: any) => s.start), [10, 608, 1206]);
  } finally { await studio.close(); }
});

test("recusa intervalo que ultrapassa a duração real da mídia", async t => {
  const { resolveFfmpeg } = await import("@frankframes/producer");
  const { execFileSync } = await import("node:child_process");
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-transcribe-short-"); const entry = join(dir, "index.html");
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-y", join(dir, "a.wav")]);
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="2"><audio data-clip-id="a" data-start="0" data-duration="2" src="a.wav"></audio></div>');
  let calls = 0;
  const studio = await startStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => { calls++; return { provider: "fake", text: "", segments: [] }; } }) });
  try {
    const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
    assert.equal(response.status, 400); assert.equal(calls, 0);
  } finally { await studio.close(); }
});

test("sobrepõe fronteiras remotas e preserva trecho sem palavras e silêncio", async t => {
  const dir = await tempDir(t, "ff-overlap-"); const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1300"><audio data-clip-id="a" data-start="0" data-duration="1201" data-offset="10" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "audio");
  const parts: number[][] = []; let call = 0;
  const replies = [
    { text: "antes cru", segments: [{ start: 598, end: 600, text: "antes cru" }], words: [{ start: 598, end: 598.5, word: "antes" }, { start: 599.8, end: 600, word: "cru" }] },
    { text: "cruzando depois", segments: [{ start: 1.8, end: 3, text: "cruzando depois" }], words: [{ start: 1.8, end: 2.4, word: "cruzando" }, { start: 2.5, end: 3, word: "depois" }] },
    { text: "final", segments: [{ start: 1, end: 2, text: "final" }] },
  ];
  const studio = await startStudio({ entry, transcribeMeasure: async () => 2000, transcribeExtract: async (source, offset, duration, signal, run) => { parts.push([offset, duration]); await run(source); }, transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", ...replies[call++]! }) }) });
  try {
    const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
    assert.equal(response.status, 502); assert.match(await response.text(), /E_TRANSCRIBE_OVERLAP/);
  } finally { await studio.close(); }
});


test("partes com segmentos parcialmente coincidentes falham sem perda silenciosa", async t => {
  const dir = await tempDir(t, "ff-segment-conflict-"); const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="601"><audio data-clip-id="a" data-start="0" data-duration="601" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "audio"); let call = 0;
  const replies = [{ text: "olá mundo", segments: [{ start: 598, end: 600, text: "olá mundo" }] }, { text: "mundo novo", segments: [{ start: 0, end: 3, text: "mundo novo" }] }];
  const studio = await startStudio({ entry, transcribeMeasure: async () => 700, transcribeExtract: async (source, _offset, _duration, _signal, run) => run(source), transcribeProvider: async () => ({ name: "fake", transcribe: async () => ({ provider: "fake", ...replies[call++]! }) }) });
  try { const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) }); assert.equal(response.status, 502); assert.match(await response.text(), /E_TRANSCRIBE_OVERLAP/); } finally { await studio.close(); }
});


test("cancelar uma transcrição dividida não interrompe outra simultânea", async t => {
  const dir = await tempDir(t, "ff-parts-cancel-"); const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="602"><audio data-clip-id="a" data-start="0" data-duration="601" src="a.wav"></audio><audio data-clip-id="b" data-start="0" data-duration="601" src="b.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "a"); await writeFile(join(dir, "b.wav"), "b");
  let started!: () => void; const ready = new Promise<void>(r => { started = r; }); let release!: () => void; const wait = new Promise<void>(r => { release = r; }); let aCalls = 0; let bCalls = 0; let aborted!: () => void; const canceled = new Promise<void>(r => { aborted = r; });
  const studio = await startStudio({ entry, transcribeMeasure: async () => 700, transcribeExtract: async (source, _offset, _duration, signal, run) => { signal.throwIfAborted(); await run(source); }, transcribeProvider: async () => ({ name: "fake", transcribe: async (file, options) => { if (file.endsWith("a.wav")) { aCalls++; options!.signal!.addEventListener("abort", aborted, { once: true }); started(); await wait; } else bCalls++; return { provider: "fake", text: "oi", segments: [{ start: 2, end: 3, text: "oi" }] }; } }) });
  const request = (clipId: string, signal?: AbortSignal) => fetch(studio.url + "api/transcribe", { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId, provider: "groq" }) });
  const controller = new AbortController();
  try { const a = request("a", controller.signal); await ready; const b = request("b"); controller.abort(); await assert.rejects(a); await canceled; release(); const response = await b; assert.equal(response.status, 200); assert.equal(aCalls, 1); assert.equal(bCalls, 2); } finally { release(); await studio.close(); }
});


test("recusa tempos fora da parte e palavras incompletas não descartam segmentos", async t => {
  const dir = await tempDir(t, "ff-transcribe-regress-"); const entry = join(dir, "index.html");
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="601"><audio data-clip-id="a" data-start="0" data-duration="601" data-offset="10" src="a.wav"></audio></div>');
  await writeFile(join(dir, "a.wav"), "audio");
  let reply: any; let calls = 0;
  const studio = await startStudio({ entry, transcribeMeasure: async () => 1000, transcribeExtract: async (source, _offset, _duration, _signal, run) => run(source), transcribeProvider: async () => ({ name: "fake", transcribe: async () => { calls++; return { provider: "fake", ...reply }; } }) });
  const post = () => fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) });
  try {
    const original=await readFile(entry,"utf8"),history=await (await fetch(studio.url+"api/history")).text();
    for (const [start, end] of [[-1, 1], [0, 601]]) { reply = { text: "x", segments: [{ start, end, text: "x" }] }; calls = 0; const result=await post(); assert.equal(result.status, 502); assert.match(await result.text(),/E_TRANSCRIBE_TIMING/); assert.equal(calls, 1); }
    reply = { text: "x", segments: [], words: [{ start: 1, end: 1, word: "x" }] }; calls = 0;
    const invalid=await post();assert.equal(invalid.status, 502);assert.match(await invalid.text(),/E_TRANSCRIBE_TIMING/); assert.equal(calls, 1);
    assert.equal(await readFile(entry,"utf8"),original);assert.equal(await (await fetch(studio.url+"api/history")).text(),history);
    reply = { text: "um dois", segments: [{ start: 1, end: 2, text: "um" }, { start: 3, end: 4, text: "dois" }], words: [{ start: 1, end: 2, word: "um" }] }; calls = 0;
    const response = await post(); assert.equal(response.status, 502); assert.match(await response.text(), /E_TRANSCRIBE/);
  } finally { await studio.close(); }
});

test("palavra final além do áudio é sinalizada e não pode orientar corte", async t => {
  const dir=await tempDir(t,"ff-transcribe-boundary-");const entry=join(dir,"index.html"),media=join(dir,"a.wav");
  const source='<main data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="2.6"><audio data-clip-id="a" data-duration="2.6" src="a.wav"></audio></main>';
  await writeFile(entry,source);await writeFile(media,'audio');
  const studio=await testStudio({entry,transcribeProvider:async()=>({name:'fake',transcribe:async()=>({provider:'fake',text:'início hã',segments:[{start:0,end:2.6,text:'início hã'}],words:[{word:'início',start:.4,end:.7},{word:'hã',start:1.72,end:3.08}]})})});
  const post=(path:string,body:object)=>fetch(studio.url+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  try{
    const response=await post('api/transcribe',{clipId:'a',provider:'groq'});assert.equal(response.status,200,await response.clone().text());
    const session=await response.json() as {words:Array<{end:number}>;warnings:string[]};assert.equal(session.words.at(-1)?.end,2.6);assert.match(session.warnings.join(' '),/última palavra/);
    const review=await post('api/transcribe/review',{...session,selected:[]});assert.equal(review.status,200);const result=await review.json() as {words:Array<{index:number;uncertain?:boolean;suggested:boolean}>};
    assert.equal(result.words[1]?.uncertain,true);assert.equal(result.words[1]?.suggested,false);
    const blocked=await post('api/transcribe/cuts',{...session,selected:[1]});assert.equal(blocked.status,400);assert.match(await blocked.text(),/E_TRANSCRIBE_TIMING/);
    assert.equal(await readFile(entry,'utf8'),source);assert.equal(await readFile(media,'utf8'),'audio');
    const safe=await post('api/transcribe/review',{...session,selected:[0]});assert.equal(safe.status,200,await safe.clone().text());
    const applied=await post('api/transcribe/apply',{...session,style:'karaoke'});assert.equal(applied.status,200,await applied.clone().text());
    const comp=loadComposition(await readFile(entry,'utf8'));const host=comp.clips.find(clip=>clip.isSubComposition&&clip.src);assert.ok(host?.src);
    const captions=readCaptionFile(await readFile(join(dir,host.src),'utf8'));assert.equal(captions.cues.at(-1)?.end,2.6);
  }finally{await studio.close();}
});

test("Studio mostra aviso de palavra final incerta e preserva aviso ao gerar legenda",{timeout:45000},async t=>{
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip('Chrome indisponível');
  const dir=await tempDir(t,'ff-transcribe-boundary-ui-'),entry=join(dir,'index.html');
  await writeFile(entry,'<main data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="2.6"><audio data-clip-id="a" data-duration="2.6" src="a.wav"></audio></main>');
  await writeFile(join(dir,'a.wav'),testWave(3));
  const studio=await testStudio({entry,transcribeProvider:async()=>({name:'fake',transcribe:async()=>({provider:'fake',text:'início hã',segments:[{start:0,end:2.6,text:'início hã'}],words:[{word:'início',start:.4,end:.7},{word:'hã',start:1.72,end:3.08}]})})});
  const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,defaultViewport:{width:1600,height:900},args:['--no-sandbox']});
  try{
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url);const clip='.clip-bar[data-clip-id="a"]';await page.waitForSelector(clip);
    await page.$eval(clip,el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
    await page.waitForSelector('#transcribeButton',{visible:true});await page.select('#transcribeProvider','local');await page.click('#transcribeButton');
    await page.waitForFunction(()=>document.querySelector('#transcribeResult')?.textContent?.includes('última palavra'));
    await page.click('#transcriptReviewButton');await page.waitForSelector('[data-word-index="1"]');
    assert.equal(await page.$eval('[data-word-index="1"]',el=>(el as HTMLInputElement).disabled),true);
    assert.match(await page.$eval('[data-word-index="1"]',el=>el.closest('li')!.textContent!),/Fim incerto/);
    await page.click('#transcriptCancelReview');await page.click('#generateCaptionsButton');
    await page.waitForFunction(()=>{const text=document.querySelector('#transcribeResult')?.textContent??'';return text.includes('Legendas aplicadas')&&text.includes('última palavra');});
    assert.match(await readFile(entry,'utf8'),/data-composition-src/);
  }finally{await browser.close();await studio.close();}
});


test("recusa faixa de áudio curta em contêiner mais longo", async t => {
  const { resolveFfmpeg } = await import("@frankframes/producer"); const { execFileSync } = await import("node:child_process");
  const { ffmpeg } = await resolveFfmpeg(); const dir = await tempDir(t, "ff-short-track-"); const entry = join(dir, "index.html");
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-f", "lavfi", "-i", "sine=duration=3", "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", "-y", join(dir, "a.mka")]);
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="2"><audio data-clip-id="a" data-start="0" data-duration="2" src="a.mka"></audio></div>');
  let calls = 0; const studio = await startStudio({ entry, transcribeProvider: async () => ({ name: "fake", transcribe: async () => { calls++; return { provider: "fake", text: "", segments: [] }; } }) });
  try { const response = await fetch(studio.url + "api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId: "a", provider: "groq" }) }); assert.equal(response.status, 400); assert.equal(calls, 0); } finally { await studio.close(); }
});

test("sondagem de áudio respeita cancelamento", async () => {
  const { measureMedia } = await import("../src/studio-media.ts"); const controller = new AbortController(); controller.abort();
  await assert.rejects(measureMedia("ffprobe", "inexistente", "audio", controller.signal), { name: "AbortError" });
});
