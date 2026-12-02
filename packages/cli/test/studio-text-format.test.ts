// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { readBlock } from "@frankframes/catalog";
import { annotateStudioLayers, applyStudioClipPatch, compileComposition, inspectFrames, renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

const source = `<!doctype html><html><head><style>
*{box-sizing:border-box} body{margin:0} .title{position:absolute;left:15px;top:20px;
width:260px;font:400 42px/1.1 Inter,sans-serif;letter-spacing:0;color:#111}
.title span{display:block;color:#111}
</style></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5">
<h1 class="title" data-clip-id="card" data-start="0" data-duration="4" data-split="word stagger=0.12"
 data-enter="subir dur=0.5">Folha de pagamento<br><em>Custo fixo</em></h1>
<div data-clip-id="plain" data-start="0" data-duration="4">Amélia &amp; 👩‍💻</div>
<canvas id="drawing"><p>Texto alternativo</p></canvas><img alt="Arte plana">
</main></body></html>`;
type Info = { revision: string; clips: Array<{ id: string; textParts: Array<{ index: number; text: string }> }> };
const get = async <T>(url: string, path: string): Promise<T> => {
  const res = await fetch(new URL(path, url));
  assert.equal(res.status, 200, await res.clone().text());
  return res.json() as Promise<T>;
};
const post = (url: string, path: string, body: unknown) => fetch(new URL(path, url), {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

test("EDT-118: seleção formata parte de uma palavra animada sem alterar a composição ou a quebra", { timeout: 60_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-text-format-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, source);
    let studio = await startStudio({ entry, brandKitDir: join(dir, "brand") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 960 } });
    try {
      const created = await post(studio.url, "/api/brand/kits", { name: "Brião", origin: "Guia local" });
      assert.equal(created.status, 201, await created.clone().text());
      const kit = (await created.json() as { kit: { id: string; revision: string } }).kit;
      const palette = await post(studio.url, "/api/brand/kits/" + kit.id + "/assets", {
        revision: kit.revision, asset: { kind: "color", name: "Dourado", color: "#c88430" },
      });
      assert.equal(palette.status, 200, await palette.text());

      const sample = await browser.newPage(); sample.setDefaultTimeout(60_000);
      const geometry = async () => {
        await sample.goto(new URL("/preview", studio.url).href);
        return sample.evaluate(async () => {
          await document.fonts.ready;
          const title = document.querySelector<HTMLElement>('[data-clip-id="card"]')!;
          const boxes = Array.from(title.querySelectorAll("[data-ff-unit]")).map(element => {
            const { y, width, height } = element.getBoundingClientRect();
            return [Math.round(y * 10) / 10, Math.round(width * 10) / 10, Math.round(height * 10) / 10];
          });
          return { text: title.textContent, breaks: title.querySelectorAll("br").length, boxes,
            animation: Array.from(title.querySelectorAll("[data-ff-unit]"), unit => unit.getAttribute("data-ff-motion")) };
        });
      };
      const baseline = await geometry();
      assert.ok(baseline.boxes.length >= 5);
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      page.setDefaultTimeout(12_000);
      await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="card"]');
      await page.click('.clip-bar[data-clip-id="card"]');
      const selector = "#clipTextFields > div:first-child";
      await page.waitForSelector(selector + " textarea");
      await page.$eval(selector + " textarea", element => {
        const node = element as HTMLTextAreaElement;
        node.focus();
        node.setSelectionRange(1, 3);
        node.dispatchEvent(new Event("select"));
      });
      await page.click(selector + " summary");
      await page.waitForFunction(prefix => (document.querySelector(prefix + ' [data-format-field="palette"]') as HTMLSelectElement)?.options.length === 2, {}, selector);
      await page.select(selector + ' [data-format-field="palette"]', "#c88430");
      const [response] = await Promise.all([
        page.waitForResponse(result => new URL(result.url()).pathname === "/api/clips/card" && result.request().method() === "POST"),
        page.click(selector + ' [data-format-action="apply"]'),
      ]);
      assert.equal(response.status(), 200, await response.text());
      const saved = await readFile(entry, "utf8");
      assert.match(saved, /data-ff-text-format/);
      assert.match(saved, />Folha de pagamento<br><em>Custo fixo<\/em>/);
      assert.deepEqual(await geometry(), baseline);
      assert.deepEqual(await sample.$eval('[data-clip-id="card"] [data-ff-rich-run]', node => ({
        text: node.textContent, color: getComputedStyle(node).color, unit: node.closest("[data-ff-unit]")?.textContent,
      })), { text: "ol", color: "rgb(200, 132, 48)", unit: "Folha" });

      const layers = annotateStudioLayers(saved).layers;
      assert.equal(layers.find(layer => layer.surface === "canvas")?.text.length, 0);
      assert.equal(layers.filter(layer => layer.surface === "image").length, 1);
      assert.ok(!layers.some(layer => layer.text.some(part => part.text === "Texto alternativo")));
      const { revision } = await get<Info>(studio.url, "/api/composition");
      const em = layers.find(layer => layer.text.some(part => part.text === "Custo fixo"))!;
      const update = await post(studio.url, "/api/layers", { id: em.id, revision, textFormat: [{
        index: 0, original: "Custo fixo", start: 0, end: 5,
        style: { family: "Inter", size: 47, weight: 700, stroke: { color: "#111122", width: 2 },
          shadow: { color: "#222222", x: 0, y: 2, blur: 4 } },
      }] });
      assert.equal(update.status, 200, await update.text());
      await geometry();
      assert.deepEqual(await sample.$eval('em [data-ff-rich-run]', node => {
        const style = getComputedStyle(node);
        return [node.textContent, style.fontFamily, style.fontSize, style.fontWeight, style.webkitTextStrokeWidth, style.textShadow];
      }), ["Custo", "Inter", "47px", "700", "2px", "rgb(34, 34, 34) 0px 2px 4px"]);
      await studio.close();
      studio = await startStudio({ entry, brandKitDir: join(dir, "brand") });
      assert.equal((await post(studio.url, "/api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), saved);
      assert.equal((await post(studio.url, "/api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), source);
      assert.equal((await post(studio.url, "/api/redo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), saved);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-118: aceita edição de texto junto com estilo e recusa subconjuntos de grafemas ou revisão obsoleta", async () => {
  await withTempDir("ff-text-format-api-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, source);
    const studio = await startStudio({ entry, brandKitDir: join(dir, "brand") });
    try {
      const initial = await get<Info>(studio.url, "/api/composition");
      const original = initial.clips.find(clip => clip.id === "plain")!.textParts[0]!.text;
      const emoji = original.indexOf("👩");
      const edit = { index: 0, original, start: emoji, end: original.length, style: { color: "#ef5030" } };
      const patch = (revision: string, textFormat: object, textParts?: object[]) =>
        post(studio.url, "/api/clips/plain", { revision, textFormat: [textFormat], textParts });
      assert.equal((await patch("antiga", edit)).status, 409);
      assert.equal((await patch(initial.revision, { ...edit, end: emoji + 2 })).status, 400);
      assert.equal(await readFile(entry, "utf8"), source);
      const after = "Oi " + original;
      const combined = await patch(initial.revision, { ...edit, start: emoji + 3, end: after.length }, [{ index: 0, original, text: after }]);
      assert.equal(combined.status, 200, await combined.text());
      const styled = await readFile(entry, "utf8");
      assert.match((await compileComposition({ entryHtml: styled, entryDir: dir })).html, /color:#ef5030">👩‍💻<\/span>/);
      const rebased = await post(studio.url, "/api/clips/plain", { text: after.replace("Oi ", "Olá ") });
      assert.equal(rebased.status, 200, await rebased.text());
      const next = await get<Info>(studio.url, "/api/composition");
      const target = next.clips.find(clip => clip.id === "plain")!.textParts[0]!.text;
      const cleared = await patch(next.revision, { ...edit, original: target, start: target.indexOf("👩"), end: target.length, style: null });
      assert.equal(cleared.status, 200, await cleared.text());
      assert.doesNotMatch(await readFile(entry, "utf8"), /data-ff-text-format/);
    } finally { await studio.close(); }
  });
});

test("EDT-118: caixas de destaque instaladas mantêm borda e texto quando se edita o fundo", { timeout: 45_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-catalog-background-", async dir => {
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      for (const [slug, width, height] of [["callout-box", 1920, 1080], ["vertical-callout", 1080, 1920]] as const) {
        const entry = join(dir, slug + ".html");
        const original = readBlock(slug);
        await writeFile(entry, `<main data-composition-id="projeto" data-width="${width}" data-height="${height}" data-fps="30" data-duration="5"></main>`);
        const studio = await startStudio({ entry });
        try {
          const insertion = await post(studio.url, "/api/blocks", { slug, start: 0 });
          assert.equal(insertion.status, 200, await insertion.clone().text());
          const block = join(dir, (await insertion.json() as { src: string }).src);
          assert.equal(await readFile(block, "utf8"), original);
          const master = await readFile(entry, "utf8");
          const snapshot = async () => {
            await page.goto(new URL("/preview", studio.url).href);
            return page.evaluate(async () => {
              await document.fonts.ready;
              const sizes = (selector: string) => {
                const element = document.querySelector(selector)!;
                const { x, y, width, height } = element.getBoundingClientRect();
                return { x, y, width, height, css: getComputedStyle(element).backgroundColor };
              };
              return { fill: sizes(".box-fill"), border: sizes(".box-border"),
                title: sizes(document.querySelector(".headline") ? ".headline" : ".number"),
                motion: document.querySelector(".box")?.getAttribute("data-ff-motion") };
            });
          };
          const before = await snapshot();
          const { layers } = await get<{ layers: Array<{ id: string; label: string; revision: string }> }>(studio.url, "/api/layers");
          const layer = layers.find(item => item.label === "Fundo do cartão")!;
          assert.ok(layer && layers.some(item => item.label === "Borda do cartão"));
          const update = await post(studio.url, "/api/layers", { id: layer.id, revision: layer.revision,
            style: "left:40px;width:120px;background-color:#42791f;opacity:.6" });
          assert.equal(update.status, 200, await update.text());
          const after = await snapshot();
          assert.deepEqual(after.title, before.title);
          assert.deepEqual(after.border, before.border);
          assert.ok(after.motion);
          assert.equal(after.motion, before.motion);
          assert.equal(after.fill.width, 120);
          assert.notEqual(after.fill.x, before.fill.x);
          assert.equal(after.fill.css, "rgb(66, 121, 31)");
          assert.equal((await post(studio.url, "/api/undo", {})).status, 200);
          assert.equal(await readFile(block, "utf8"), original);
          assert.equal(await readFile(entry, "utf8"), master);
        } finally { await studio.close(); }
      }
    } finally { await browser.close(); }
  });
});

test("EDT-118: formatação por trecho aparece na exportação CEF/Vulkan", { timeout: 120_000 }, async t => {
  if (!process.env.FRANKFRAMES_GPU_ACCEPTANCE) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar na GPU");
  await withTempDir("ff-rich-cef-", async dir => {
    const original = '<!doctype html><html><body style="margin:0;background:#000"><main data-composition-id="rich" data-root="true" data-width="640" data-height="384" data-fps="30" data-duration="2"><p style="margin:0;position:absolute;top:60px;left:30px;font:700 132px/1 Inter;color:white" data-clip-id="title" data-start="0" data-duration="2" data-split="word stagger=0.08" data-enter="surgir dur=0.3">FIXO</p></main></body></html>';
    const changed = applyStudioClipPatch(original, { clipId: "title", textFormat: [
      { index: 0, original: "FIXO", start: 1, end: 4, style: { color: "#101010" } },
    ] });
    const pair = await resolveFfmpeg();
    const luma: number[] = [];
    for (const [name, html] of [["original", original], ["styled", changed]] as const) {
      const entry = join(dir, name + ".html"), outPath = join(dir, name + ".mp4");
      await writeFile(entry, html);
      const output = await renderComposition({ entry, outPath, frameRange: { startFrame: 31, endFrame: 33 },
        vram: true, strictVram: true, codec: "av1", gpu: "hardware", preset: "draft" });
      assert.equal(output.videoRoute, "cef-vulkan");
      assert.equal(output.frames, 2);
      const report = await inspectFrames({ ...pair, input: outPath, at: "0", outDir: dir, statsOnly: true });
      assert.deepEqual(report.processing, { route: "vulkan", analysisReadbackBytes: 16 });
      luma.push(report.frames[0]!.meanLuma);
    }
    t.diagnostic("média de luminância no original e após formatar IXO " + luma.join(" → "));
    assert.ok(luma[0]! - luma[1]! > 4, JSON.stringify(luma));
  });
});
