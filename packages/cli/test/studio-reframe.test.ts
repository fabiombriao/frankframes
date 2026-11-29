import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, copyFile, access } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { trackFaces, faceComposition } from "../../producer/src/face-tracks.ts";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const tracks = trackFaces([0, 1].map(time => ({time, faces: [{x: .1 + time * .02, y: .2, width: .15, height: .2, score: .9}, {x: .7, y: .3 + time * .02, width: .15, height: .2, score: .9}]})), 16/9);
const original = faceComposition("synthetic.mp4", 0, 2, tracks);
const swapped = faceComposition("synthetic.mp4", 0, 2, tracks, true);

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
      const page = await browser.newPage(); await page.goto(studio.url); await page.waitForSelector('.clip-bar');
      assert.equal(await page.$eval('#trackingReview', el => (el as HTMLElement).hidden), true);
      const response = page.waitForResponse(r => r.url().endsWith('/api/reframe/swap')); await page.click('#swapFaces'); assert.equal((await response).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), swapped);
      await page.waitForSelector('#undoButton:not([disabled])'); const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); assert.equal(await readFile(entry, 'utf8'), original);
    } finally { await browser.close(); await studio.close(); }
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
      const page = await browser.newPage(); await page.goto(studio.url);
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
