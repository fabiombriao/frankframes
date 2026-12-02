// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import { adjustTimeline } from "../src/studio-timeline-adjust.ts";

test("roll e slide mantêm as bordas no quadro esperado com FPS fracionário", () => {
  const source = `<!doctype html><main data-composition-id="fractional" data-fps="30000/1001" data-duration="5">
    <div data-clip-id="a" data-start="0" data-duration="1.001">A</div>
    <div data-clip-id="b" data-start="a" data-duration="1.001">B</div>
    <div data-clip-id="c" data-start="b" data-duration="1.001">C</div>
  </main>`;
  for (const [mode, frames] of [["roll", [0, 29, 29, 60, 60, 90]], ["slide", [0, 29, 29, 59, 59, 90]]] as const) {
    const moved = adjustTimeline(source, { clipId: "b", mode, frames: -1 });
    const times = loadComposition(moved.source).clips.flatMap(clip => [clip.start, clip.end]);
    for (const [index, seconds] of times.entries()) assert.ok(Math.abs(seconds! - frames[index]! * 1001 / 30000) < 1e-10);
    assert.deepEqual(moved.media, []);
  }
});

test("slip com curva variável retorna à fonte ao inverter o deslocamento", () => {
  const source = `<!doctype html><main data-composition-id="c" data-fps="30" data-duration="3"><video data-clip-id="v" data-start="0" data-duration="2" data-offset="3" src="v.mp4" data-speed-curve='{"points":[{"time":0,"rate":1},{"time":2,"rate":2}]}'></video></main>`;
  for(const start of [source,source.replace('"points":[','"elapsed":0.5,"points":[').replace('data-duration="2"','data-duration="1.5"')]) for(const frames of [15,-15]) {
    const moved=adjustTimeline(start,{clipId:"v",mode:"slip",frames});
    const restored=adjustTimeline(moved.source,{clipId:"v",mode:"slip",frames:-frames});
    const before=loadComposition(start).clips[0]!,after=loadComposition(restored.source).clips[0]!;
    assert.equal(after.offset,before.offset);
    assert.deepEqual(after.speedCurve,before.speedCurve);
    assert.deepEqual([after.start,after.end],[before.start,before.end]);
    const twice=adjustTimeline(moved.source,{clipId:"v",mode:"slip",frames});
    const once=adjustTimeline(start,{clipId:"v",mode:"slip",frames:frames*2});
    assert.equal(loadComposition(twice.source).clips[0]!.offset,loadComposition(once.source).clips[0]!.offset);
  }
});

test("slip considera a janela original de interpolação e estabilização nos limites da fonte", () => {
  for(const effect of ['data-frame-interpolation="medium" data-playback-rate="0.5"','data-video-stabilize="60" data-playback-rate="0.5"']) {
    for(const reverse of ["",'data-playback-reverse="true"']) {
      if(reverse && effect.includes('video-stabilize')) continue;
      const source=`<!doctype html><main data-composition-id="c" data-fps="30" data-duration="3"><video data-clip-id="v" src="v.mp4" data-start="0.5" data-duration="1" data-offset="1" data-fade-elapsed="0.5" data-fade-duration="2" ${effect} ${reverse}></video></main>`;
      assert.throws(()=>adjustTimeline(source,{clipId:"v",mode:"slip",frames:-57}),{code:"E_TRIM_UNSUPPORTED"});
      const moved=adjustTimeline(source,{clipId:"v",mode:"slip",frames:30});
      assert.equal(moved.media[0]?.end,2.25);
    }
  }
});

test("Studio valida a janela de efeito do slip contra a mídia sem alterar histórico em erro", async t => {
  const dir=await tempDir(t,"ff-slip-effect-window-");const entry=join(dir,"index.html");
  const source='<!doctype html><main data-composition-id="c" data-fps="30" data-duration="3"><video data-clip-id="v" src="v.clip" data-start="0.5" data-duration="1" data-offset="1" data-fade-elapsed="0.5" data-fade-duration="2" data-frame-interpolation="medium" data-playback-rate="0.5"></video></main>';
  await writeFile(entry,source);await writeFile(join(dir,"v.clip"),"fonte");let duration=2;
  const studio=await startStudio({entry,rememberProject:false,measureLibraryMedia:async()=>duration});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  try {
    const revision=async()=>(await (await fetch(new URL('/api/composition',studio.url))).json() as {revision:string}).revision;
    const adjust=async()=>post('/api/clips/adjust-timeline',{clipId:'v',mode:'slip',frames:30,revision:await revision()});
    const blocked=await adjust();assert.equal(blocked.status,400,await blocked.clone().text());
    assert.equal((await blocked.json() as {code:string}).code,'E_MEDIA_TOO_SHORT');assert.equal(await readFile(entry,'utf8'),source);
    duration=3;const accepted=await adjust();assert.equal(accepted.status,200,await accepted.clone().text());
    assert.equal(loadComposition(await readFile(entry,'utf8')).clips[0]!.offset,1.5);
    assert.equal((await post('/api/undo',{})).status,200);assert.equal(await readFile(entry,'utf8'),source);
  } finally {await studio.close();}
});

test("slip vinculado com curva variável mantém sincronismo e histórico", async t => {
  const dir=await tempDir(t,"ff-slip-curve-");const entry=join(dir,"index.html");
  const curve='data-speed-curve=\'{"points":[{"time":0,"rate":1},{"time":2,"rate":2}]}\'';
  const source=`<!doctype html><main data-composition-id="c" data-fps="30" data-duration="3"><video data-clip-id="v" data-ff-link-group="g" data-start="0" data-duration="2" data-offset="3" src="v.clip" data-has-audio="false" ${curve}></video><audio data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="2" data-offset="3" src="a.clip" ${curve}></audio></main>`;
  await writeFile(entry,source);await writeFile(join(dir,"v.clip"),"v");await writeFile(join(dir,"a.clip"),"a");
  const studio=await startStudio({entry,rememberProject:false,measureLibraryMedia:async()=>10});
  const post=(path:string,body:unknown)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  try {
    for(const frames of [15,-15]) {
      const {revision}=await (await fetch(new URL('/api/composition',studio.url))).json() as {revision:string};
      const result=await post('/api/clips/adjust-timeline',{clipId:"v",mode:"slip",frames,revision});
      assert.equal(result.status,200,await result.clone().text());
      const clips=loadComposition(await readFile(entry,"utf8")).clips;
      assert.equal(clips[0]!.offset,clips[1]!.offset);
    }
    assert.deepEqual(loadComposition(await readFile(entry,"utf8")).clips.map(clip=>clip.offset),[3,3]);
    assert.equal((await post('/api/undo',{})).status,200);
    assert.deepEqual(loadComposition(await readFile(entry,"utf8")).clips.map(clip=>clip.offset),[3.5,3.5]);
    assert.equal((await post('/api/undo',{})).status,200);assert.equal(await readFile(entry,"utf8"),source);
  } finally {await studio.close();}
});

test("EDT-122: Studio aplica roll, slip e slide juntos com as faixas vinculadas", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-timeline-adjust-");
  const entry = join(dir, "index.html");
  const clip = (tag: "video" | "audio", id: number, start: string, duration: number, offset: number) => {
    const prefix = tag === "video" ? "v" : "a";
    return `<${tag} data-clip-id="${prefix}${id}" data-ff-link-group="g${id}" data-track="1" data-start="${start}" data-duration="${duration}" data-offset="${offset}" src="${prefix}.clip"${tag === "video" ? ' data-has-audio="false"' : ""}></${tag}>`;
  };
  const source = `<!doctype html><main data-composition-id="tools" data-width="640" data-height="360" data-fps="30" data-duration="9">
    ${clip("video", 1, "0", 1, 1)}
    ${clip("video", 2, "v1", 2, 2)}
    ${clip("video", 3, "v2", 1, 4)}
    ${clip("audio", 1, "0", 1, 1)}
    ${clip("audio", 2, "a1", 2, 2)}
    ${clip("audio", 3, "a2", 1, 4)}
    <div data-clip-id="captura" data-track="1" data-start="v2 + 2" data-duration="1">Texto</div>
  </main>`;
  await writeFile(entry, source);
  await writeFile(join(dir, "v.clip"), "fonte de vídeo para medir");
  await writeFile(join(dir, "a.clip"), "fonte de áudio para medir");
  const studio = await startStudio({ entry, rememberProject: false, measureLibraryMedia: async () => 8 });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"],
    defaultViewport: { width: 1600, height: 960 } });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const revision = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
  const adjust = async (mode: string, frames = 15) => post("/api/clips/adjust-timeline", { clipId: "v2", mode, frames, revision: await revision() });
  const verify = async (windows: Array<[number, number, number]>) => {
    const result = loadComposition(await readFile(entry, "utf8"));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(result.clips.slice(0, 3).map(item => [item.start, item.end, item.offset]), windows);
    assert.deepEqual(result.clips.slice(3, 6).map(item => [item.start, item.end, item.offset]), windows);
    assert.equal(result.clips.at(-1)?.start, 5);
  };
  try {
    const lock = await post("/api/tracks/lock", { kind: "audio", track: 1, locked: true, revision: await revision() });
    assert.equal(lock.status, 200, await lock.text());
    const locked = await readFile(entry, "utf8");
    for (const mode of ["roll", "slip", "slide"]) {
      const rejected = await adjust(mode);
      assert.equal(rejected.status, 409, await rejected.clone().text());
      assert.equal((await rejected.json() as { code: string }).code, "E_TRACK_LOCKED");
      assert.equal(await readFile(entry, "utf8"), locked);
    }
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);

    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url, { waitUntil: "domcontentloaded" });
    const selection = '.clip-bar[data-clip-id="v2"]';
    await page.waitForSelector(selection);
    for (const [mode, windows] of [
      ["roll", [[0, 1.5, 1], [1.5, 3, 2.5], [3, 4, 4]]],
      ["slip", [[0, 1, 1], [1, 3, 2.5], [3, 4, 4]]],
      ["slide", [[0, 1.5, 1], [1.5, 3.5, 2], [3.5, 4, 4.5]]],
    ] as [string, Array<[number, number, number]>][]) {
      await page.focus(selection);
      await page.keyboard.press("Enter");
      await page.locator("#timelineAdjustButton").click();
      await page.select("#timelineAdjustMode", mode);
      await page.locator("#timelineAdjustFrames").fill("15");
      const edited = page.waitForResponse(response => response.url().endsWith("/api/clips/adjust-timeline"));
      await page.click("#timelineAdjustApply");
      const response = await edited;
      assert.equal(response.status(), 200, await response.text());
      await page.waitForSelector("#timelineAdjustDialog[open]", { hidden: true });
      await verify(windows);
      const undo = page.waitForResponse(response => response.url().endsWith("/api/undo"));
      await page.locator("#undoButton").click();
      assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, "utf8"), source);
      await page.waitForSelector('#undoButton[disabled]');
    }
    const short = await adjust("slip", 150);
    assert.equal(short.status, 400);
    assert.equal((await short.json() as { code: string }).code, "E_MEDIA_TOO_SHORT");
    assert.equal(await readFile(entry, "utf8"), source);
    const negative = await adjust("slip", -90);
    assert.equal(negative.status, 400);
    assert.equal(await readFile(entry, "utf8"), source);
  } finally {
    await browser.close();
    await studio.close();
  }
});
