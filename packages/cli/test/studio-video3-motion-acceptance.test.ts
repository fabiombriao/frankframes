// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("Vídeo 3: editar fundo de motion preserva os demais elementos e histórico", { timeout: 90000 }, async t => {
  const source = process.env.FRANKFRAMES_ACCEPTANCE_PROJECT;
  if (!source) return t.skip("defina FRANKFRAMES_ACCEPTANCE_PROJECT");
  const chrome = await resolveChrome();
  await withTempDir("ff-video3-motion-", async dir => {
    const files = ["index.html", "compositions/legendas.html", "assets/LeagueSpartan.ttf", "assets/OpenSans.ttf", "assets/Briao-logo-fundo-azul.png"];
    const originals = new Map(await Promise.all(files.map(async name => [name, await readFile(join(source, name))] as const)));
    for (const name of files) { const target = join(dir, name); await mkdir(dirname(target), { recursive: true }); await copyFile(join(source, name), target); }
    const entry = join(dir, "index.html");
    const clean = originals.get("index.html")!.toString("utf8").replace(/<video\b[^>]*>[\s\S]*?<\/video>/gi, "").replace(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi, "");
    assert.notEqual(clean, originals.get("index.html")!.toString("utf8"));
    await writeFile(entry, clean);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame(); assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await frame.$eval("[data-ff-scrub]", input => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent === "fundo-folha"));
      const id = await page.$$eval("#layerPicker option", options => (options.find(o => o.textContent === "fundo-folha") as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      const siblings = () => frame.evaluate(() => Object.fromEntries(["titulo-folha", "sinal-mais", "custo-fixo"].map(name => {
        const element = document.querySelector(`[data-clip-id="${name}"]`)!; const rect = element.getBoundingClientRect();
        return [name, [rect.x, rect.y, rect.width, rect.height, element.getAttribute("data-start"), element.getAttribute("data-duration")]];
      })));
      const before = await siblings();
      const widthBefore = await frame.$eval('[data-clip-id="fundo-folha"]', element => element.getBoundingClientRect().width);
      for (const [property, value] of [["background-color", "#648b24"], ["opacity", "0.5"], ["width", "1000"]] as const) {
        await page.$eval(`[data-layer-property="${property}"]`, (element, next) => { (element as HTMLInputElement).value = next; element.dispatchEvent(new Event("input", { bubbles: true })); }, value);
      }
      const applied = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.click("#layerApply"); assert.equal((await applied).status(), 200);
      await frame.waitForFunction(() => { const s = getComputedStyle(document.querySelector('[data-clip-id="fundo-folha"]')!); return s.opacity === "0.5" && s.backgroundColor === "rgb(100, 139, 36)"; });
      assert.notEqual(await frame.$eval('[data-clip-id="fundo-folha"]', element => element.getBoundingClientRect().width), widthBefore);
      assert.deepEqual(await siblings(), before);
      const backgroundEdited = await readFile(entry, "utf8");
      const titleId = await page.$$eval("#layerPicker option", options => (options.find(o => o.textContent === "titulo-folha") as HTMLOptionElement).value);
      await page.select("#layerPicker", titleId);
      await page.$eval('[data-layer-property="font-size"]', element => { (element as HTMLInputElement).value = "40"; element.dispatchEvent(new Event("input", { bubbles: true })); });
      const titleApplied = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.click("#layerApply"); assert.equal((await titleApplied).status(), 200);
      await frame.waitForFunction(() => getComputedStyle(document.querySelector('[data-clip-id="titulo-folha"]')!).fontSize === "40px");
      const afterTitle = await siblings();
      for (const name of ["sinal-mais", "custo-fixo"]) assert.deepEqual(afterTitle[name], before[name]);
      const edited = await readFile(entry, "utf8");
      const undo = page.waitForResponse(r => r.url().endsWith("/api/undo") && r.request().method() === "POST"); await page.click("#undoButton"); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(entry, "utf8"), backgroundEdited);
      const undoBackground = page.waitForResponse(r => r.url().endsWith("/api/undo") && r.request().method() === "POST"); await page.click("#undoButton"); assert.equal((await undoBackground).status(), 200);
      assert.equal(await readFile(entry, "utf8"), clean);
      const redo = page.waitForResponse(r => r.url().endsWith("/api/redo") && r.request().method() === "POST"); await page.click("#redoButton"); assert.equal((await redo).status(), 200);
      const redoTitle = page.waitForResponse(r => r.url().endsWith("/api/redo") && r.request().method() === "POST"); await page.click("#redoButton"); assert.equal((await redoTitle).status(), 200);
      assert.equal(await readFile(entry, "utf8"), edited);
      await page.reload(); await page.waitForSelector('.clip-bar[data-clip-id="fundo-folha"]');
      assert.equal(await readFile(entry, "utf8"), edited);
      const reopened = await (await page.waitForSelector("#player"))!.contentFrame(); assert.ok(reopened);
      await reopened.waitForSelector("[data-ff-scrub]");
      await reopened.$eval("[data-ff-scrub]", input => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await reopened.waitForFunction(() => {
        const background = getComputedStyle(document.querySelector('[data-clip-id="fundo-folha"]')!);
        const title = getComputedStyle(document.querySelector('[data-clip-id="titulo-folha"]')!);
        return background.opacity === "0.5" && background.backgroundColor === "rgb(100, 139, 36)" && title.fontSize === "40px";
      });
    } finally {
      await browser.close(); await studio.close();
      for (const [name, original] of originals) assert.deepEqual(await readFile(join(source, name)), original, `original alterado: ${name}`);
    }
  });
});
