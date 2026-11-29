import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
      const response = page.waitForResponse(r => r.url().endsWith('/api/reframe/swap')); await page.click('#swapFaces'); assert.equal((await response).status(), 200);
      assert.equal(await readFile(entry, 'utf8'), swapped);
      await page.waitForSelector('#undoButton:not([disabled])'); const undo = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await undo).status(), 200); assert.equal(await readFile(entry, 'utf8'), original);
    } finally { await browser.close(); await studio.close(); }
  });
});
