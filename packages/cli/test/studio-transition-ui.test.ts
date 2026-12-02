import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { loadComposition, parseComposition } from "@frankframes/contract";
import { execFileSync } from "node:child_process";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const ownKeyframes = (html: string, id: string) => parseComposition(html).motion.find(item => item.own && item.clipId === id)?.keyframes;

test("Studio cria transição em clip curto e desfaz e refaz", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-transition-ui-");
  const entry = join(dir, "index.html");
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="0.2">A</div><div data-clip-id="b" data-start="0.2" data-duration="1">B</div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.locator('.clip-bar[data-clip-id="b"]').click();
    await page.locator('#transitionSection [data-motion-picker="transition"]').click();
    await page.hover('#transitionSection [data-preset="dissolver"]');
    assert.equal(await page.$eval('#transitionSection .motion-popover-img', el => el.getAttribute('alt')), 'Prévia de Dissolver');
    const response = page.waitForResponse(r => r.url().endsWith('/api/clips/b/transition') && r.request().method() === 'POST');
    await page.click('#transitionSection [data-preset="dissolver"]');
    assert.equal((await response).status(), 200);
    const changed = await readFile(entry, "utf8");
    assert.match(changed, /data-start="a - 0\.1"/);
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo'));
    await page.click('#undoButton');
    assert.equal((await undo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), source);
    await page.waitForFunction(() => !(document.querySelector('#redoButton') as HTMLButtonElement).disabled);
    const redo = page.waitForResponse(r => r.url().endsWith('/api/redo'));
    await page.click('#redoButton');
    assert.equal((await redo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), changed);
  } finally { await browser.close(); await studio.close(); }
});

test("EDT-141 galeria aceita arraste para clipe adjacente e desfaz sem alterar as curvas", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  const dir = await tempDir(t, "ff-transition-gallery-");
  const entry = join(dir, "index.html");
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="7"><div data-clip-id="a" data-start="0" data-duration="2" data-keyframes='[{"time":0,"rotate":0,"curve":"freio"},{"time":1,"rotate":5}]'>A</div><div data-clip-id="b" data-start="2" data-duration="2" data-keyframes='[{"time":0,"blur":1,"curve":"suave"},{"time":1,"blur":2}]'>B</div><div data-clip-id="c" data-start="5" data-duration="1">C</div></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.click("#transitionGallery summary");
    await page.waitForSelector('[data-transition-preset="dissolver"]', { visible: true });
    const drag = (clipId: string) => page.evaluate((id) => {
      const item = document.querySelector('[data-transition-preset="dissolver"]') as HTMLButtonElement;
      const target = document.querySelector('.clip-bar[data-clip-id="' + id + '"]')!;
      const dataTransfer = new DataTransfer();
      const event = (type: string) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
      item.dispatchEvent(event("dragstart"));
      target.dispatchEvent(event("dragover"));
      const highlighted = target.classList.contains("is-transition-drop");
      target.dispatchEvent(event("drop"));
      item.dispatchEvent(event("dragend"));
      return highlighted;
    }, clipId);
    assert.equal(await drag("c"), false);
    assert.equal(await readFile(entry, "utf8"), source);
    const written = page.waitForResponse(response => response.url().endsWith("/api/clips/b/transition") && response.request().method() === "POST");
    assert.equal(await drag("b"), true);
    assert.equal((await written).status(), 200);
    await page.waitForSelector('.ff-transition[data-clip-id="b"]');
    const after = await readFile(entry, "utf8");
    assert.match(after, /data-start="a - 0\.5"/);
    assert.match(after, /data-transition="dissolver"/);
    const curves = (html: string) => ["a", "b"].map(id => ownKeyframes(html, id));
    assert.ok(curves(source).every(points => points?.length === 2));
    assert.deepEqual(curves(after), curves(source));
    const undo = page.waitForResponse(response => response.url().endsWith("/api/undo"));
    await page.click("#undoButton");
    assert.equal((await undo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), source);
    const stale = await fetch(studio.url + "api/clips/b/transition", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ preset: "dissolver", dur: 0.5, revision: "stale" }),
    });
    assert.equal(stale.status, 409);
    assert.equal(await readFile(entry, "utf8"), source);
  } finally { await browser.close(); await studio.close(); }
});

test("EDT-141 compara o início, meio e fim do Dissolver na prévia e em CEF/Vulkan", { timeout: 90000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar a transição na GPU");
  const chrome = await resolveChrome();
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  await withTempDir("ff-transition-parity-", async dir => {
    const entry = join(dir, "index.html");
    const source = '<!doctype html><html><body style="margin:0;background:#000"><main data-composition-id="transition" data-width="640" data-height="384" data-fps="30" data-duration="4"><div style="position:absolute;inset:0;background:#ff0000" data-track="1" data-clip-id="a" data-start="0" data-duration="2"></div><div style="position:absolute;inset:0;background:#0000ff" data-track="2" data-clip-id="b" data-start="2" data-duration="2"></div></main></body></html>';
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const post = (route: string, body: object) => fetch(studio.url + route, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const change = async (dur: number) => {
        const response = await post("api/clips/b/transition", { preset: "dissolver", dur });
        assert.equal(response.status, 200, await response.clone().text());
      };
      await change(0.5);
      const short = await readFile(entry, "utf8");
      await change(1);

      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url + "preview");
      await page.waitForFunction("typeof window.__ff?.seek === 'function'");
      const previewOpacity = [];
      for (const ms of [1000, 1500, 2000]) {
        previewOpacity.push(await page.evaluate(`(async () => {
          window.__ff.stopLive(); await window.__ff.seek(${ms});
          return Number(getComputedStyle(document.querySelector('[data-clip-id="b"]')).opacity);
        })()`));
      }
      const video = join(dir, "transicao.mp4");
      const output = await renderComposition({
        entry, outPath: video, ffmpeg, ffprobe, gpu: "hardware", codec: "av1", preset: "draft",
        vram: true, strictVram: true, frameRange: { startFrame: 30, endFrame: 61 },
      });
      assert.deepEqual([output.videoRoute, output.frames], ["cef-vulkan", 31]);
      const samples = [0, 0.5, 1].map(time => execFileSync(ffmpeg, [
        "-v", "error", "-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk",
        "-hwaccel", "vulkan", "-hwaccel_output_format", "vulkan", "-ss", String(time), "-i", video,
        "-vf", "libplacebo=w=2:h=2:crop_x=320:crop_y=192:crop_w=2:crop_h=2:format=rgba,hwdownload,format=rgba",
        "-frames:v", "1", "-f", "rawvideo", "pipe:1",
      ], { maxBuffer: 1024 }));
      assert.equal(previewOpacity[0], 0);
      assert.ok(Number(previewOpacity[1]) > 0.2 && Number(previewOpacity[1]) < 0.95, JSON.stringify(previewOpacity));
      assert.equal(previewOpacity[2], 1);
      for (const [i, sample] of samples.entries()) {
        assert.equal(sample.length, 16);
        const opacity = previewOpacity[i] as number;
        assert.ok(Math.abs(sample[0]! / 255 - (1 - opacity)) < 0.15 && Math.abs(sample[2]! / 255 - opacity) < 0.15, JSON.stringify([...sample]));
      }
      t.diagnostic("Amostras RGBA CEF/Vulkan " + JSON.stringify(samples.map(sample => [...sample.subarray(0, 4)])));
      assert.equal((await post("api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), short);
      assert.equal((await post("api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), source);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-141 edita Bézier pelo gráfico e copia os keyframes para outro clip", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome pinado indisponível");
  await withTempDir("ff-curves-ui-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="from" data-start="0" data-duration="2" data-keyframes='[{"time":0,"rotate":0,"curve":"suave"},{"time":1,"rotate":5},{"time":1.5,"rotate":0}]'>Origem</div><div data-clip-id="to" data-start="3" data-duration="2" data-enter="surgir">Destino</div></main>`;
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const from = '.clip-bar[data-clip-id="from"]';
      const to = '.clip-bar[data-clip-id="to"]';
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.locator(from).click();
      await page.locator('#keyframeSection .kf-item[data-time="0"]').click();
      await page.waitForSelector(".kf-bezier input", { visible: true });
      const curves = async (curve: string, duration: number) => fetch(studio.url + "api/motion/curve?" + new URLSearchParams({ curve, duration: String(duration) }));
      const response = await curves("suave", 1);
      assert.equal(response.status, 200);
      const graph = await response.json() as { points: number[]; samples: number[] };
      assert.deepEqual(graph.points, [0.34, 0.1, 0.18, 1]);
      assert.ok(graph.samples[63]! > 0.8);
      const spring = await (await curves("mola", 1)).json() as { points: null; samples: number[] };
      assert.equal(spring.points, null);
      assert.ok(spring.samples.some(sample => sample > 1));
      assert.equal((await curves("mola", 0.05)).status, 400);
      const rect = await page.$eval(".kf-curve canvas", el => { el.scrollIntoView({ block: "center" }); return el.getBoundingClientRect().toJSON(); });
      const x = rect.left + (13 + 0.34 * 294) * rect.width / 320;
      const y = rect.top + (135 - 0.1 * 122) * rect.height / 148;
      const wroteCurve = page.waitForResponse(reply => reply.url().endsWith("/api/clips/from/keyframes") && reply.request().method() === "POST");
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 30, y - 15, { steps: 3 });
      await page.mouse.up();
      const curveEdit = await wroteCurve;
      assert.equal(curveEdit.status(), 200, await curveEdit.text());
      const edited = await readFile(entry, "utf8");
      assert.match(edited, /"curve":"cubic-bezier\([^)]+\)"/);

      await page.locator('[aria-label="Marcar keyframe de 0s"]').click();
      await page.locator('[aria-label="Marcar keyframe de 1s"]').click();
      const applyBatch = async (curve: string) => {
        assert.deepEqual(await page.select(".kf-batch select", curve), [curve]);
        const sent = page.waitForResponse(reply => reply.url().endsWith("/api/clips/from/keyframes") &&
          reply.request().postData()?.includes("curve-batch") === true);
        await page.locator(".kf-batch button").click();
        const response = await sent;
        assert.equal(JSON.parse(response.request().postData()!).curve, curve);
        return response;
      };
      const invalidBatch = await applyBatch("mola");
      assert.equal(invalidBatch.status(), 400, await invalidBatch.text());
      assert.equal(await readFile(entry, "utf8"), edited);
      await page.waitForFunction(() => document.querySelector("#inspectorDiagnostics")?.textContent?.includes("incompatível"));
      const validBatch = await applyBatch("freio");
      assert.equal(validBatch.status(), 200, await validBatch.text());
      const batched = await readFile(entry, "utf8");
      assert.deepEqual(ownKeyframes(batched, "from")?.slice(0, 2).map(point => point.curve), ["freio", "freio"]);

      await page.locator(to).click();
      await page.locator("#motionCopy summary").click();
      await page.select("#motionCopySource", "from");
      const copied = page.waitForResponse(reply => reply.url().endsWith("/api/motion/copy"));
      await page.click("#motionCopyApply");
      const result = await copied;
      assert.equal(result.status(), 200, await result.text());
      await page.waitForFunction(() => document.querySelector("#motionCopyStatus")?.textContent === "Movimento visual copiado.");
      const after = await readFile(entry, "utf8");
      const [, b] = loadComposition(after).clips;
      assert.equal(b!.start, 3);
      assert.equal(b!.end, 5);
      assert.equal(ownKeyframes(after, "to")?.length, 3);
      assert.deepEqual(ownKeyframes(after, "to"), ownKeyframes(after, "from"));
      assert.match(after, />Destino</);
      assert.doesNotMatch(after, /data-enter="surgir"/);
      const undo = page.waitForResponse(reply => reply.url().endsWith("/api/undo"));
      await page.click("#undoButton");
      assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, "utf8"), batched);
      const undoBatch = page.waitForResponse(reply => reply.url().endsWith("/api/undo"));
      await page.click("#undoButton");
      assert.equal((await undoBatch).status(), 200);
      assert.equal(await readFile(entry, "utf8"), edited);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-141 a cópia de movimento protege o volume e recusa um destino mais curto", async () => {
  await withTempDir("ff-motion-copy-volume-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-duration="6"><video src="a.mp4" data-clip-id="from" data-start="0" data-duration="2" data-keyframes='[{"time":0,"rotate":0,"volume":0.9,"curve":"freio"},{"time":1.5,"rotate":8}]'></video><video src="b.mp4" data-clip-id="to" data-start="2" data-duration="2" data-offset="0.5" data-playback-rate="2" data-keyframes='[{"time":0,"volume":0.2},{"time":1,"volume":0.7,"blur":2}]'></video><div data-clip-id="short" data-start="5" data-duration="1">Curto</div></main>`;
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    const revision = async () => (await (await fetch(studio.url + "api/composition")).json() as { revision: string }).revision;
    const copy = async (to: string, expected: string) => fetch(studio.url + "api/motion/copy", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "from", to, revision: expected }),
    });
    try {
      const before = await revision();
      const mismatch = await copy("short", before);
      assert.equal(mismatch.status, 400, await mismatch.clone().text());
      assert.equal(await readFile(entry, "utf8"), source);
      const ok = await copy("to", before);
      assert.equal(ok.status, 200, await ok.clone().text());
      const after = await readFile(entry, "utf8");
      const [origin, changed] = loadComposition(after).clips;
      assert.deepEqual([changed!.start, changed!.end, changed!.offset, changed!.playbackRate, changed!.mediaSrc], [2, 4, 0.5, 2, "b.mp4"]);
      assert.match(after, /data-volume-keyframes='\[\{"time":0,"volume":0\.2\},\{"time":1,"volume":0\.7\}\]'/);
      assert.doesNotMatch(after, /"blur":2/);
      assert.match(after, /"rotate":0,"curve":"freio"/);
      assert.deepEqual(origin, loadComposition(source).clips[0]);
      assert.equal((await copy("to", before)).status, 409);
      assert.equal(await readFile(entry, "utf8"), after);
    } finally { await studio.close(); }
  });
});
