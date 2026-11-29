// Aceite opt-in: FRANKFRAMES_ACCEPTANCE_PROJECT aponta para a pasta video-3 original.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, copyFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-115: composição real isolada, camadas independentes e reabertura", { timeout: 120_000, skip: !process.env.FRANKFRAMES_ACCEPTANCE_PROJECT && "defina FRANKFRAMES_ACCEPTANCE_PROJECT" }, async () => {
  const chrome = await resolveChrome();
  await withTempDir("ff-studio-independent-", async (dir) => {
    const entry = join(dir, "index.html");
    const source = process.env.FRANKFRAMES_ACCEPTANCE_PROJECT;
    assert.ok(source, "defina FRANKFRAMES_ACCEPTANCE_PROJECT para a pasta video-3");
    for (const name of ["index.html", "compositions/legendas.html", "assets/LeagueSpartan.ttf", "assets/OpenSans.ttf", "assets/Briao-logo-fundo-azul.png", "assets/fala-pele.mp4", "assets/swoosh.wav"]) {
      const dest = join(dir, name);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(source, name), dest);
    }
    const original = await readFile(join(source, "index.html"));
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000); page.setDefaultNavigationTimeout(30000);
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await frame.$eval("[data-ff-scrub]", (input) => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.waitForSelector('.clip-bar[data-clip-id="fundo-folha"]');
      for (const id of ["fundo-folha", "titulo-folha", "sinal-mais", "custo-fixo"]) {
        assert.ok(await page.$(`.clip-bar[data-clip-id="${id}"]`), id);
      }
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((option) => option.textContent === "fundo-folha"));
      const id = await page.$$eval("#layerPicker option", (options) => (options.find((option) => option.textContent === "fundo-folha") as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      const boxes = () => frame.evaluate(() => Object.fromEntries(["fundo-folha", "titulo-folha", "sinal-mais", "custo-fixo"].map((name) => {
        const element = document.querySelector(`[data-clip-id="${name}"]`)!;
        const rect = element.getBoundingClientRect();
        return [name, [rect.x, rect.y, rect.width, rect.height, element.getAttribute("data-start"), element.getAttribute("data-duration")]];
      })));
      const sampleTimes = async (target: typeof frame) => {
        const samples = [];
        for (const time of [290, 300, 315, 335]) {
          await target.$eval("[data-ff-scrub]", (input, value) => { (input as HTMLInputElement).value = String(value); input.dispatchEvent(new Event("input", { bubbles: true })); }, time);
          samples.push(await target.evaluate(() => Object.fromEntries(["fundo-folha", "titulo-folha", "sinal-mais", "custo-fixo"].map(name => {
            const element = document.querySelector(`[data-clip-id="${name}"]`)!;
            const rect = element.getBoundingClientRect();
            return [name, { rect: [rect.x, rect.y, rect.width, rect.height], scale: getComputedStyle(element).scale }];
          }))));
        }
        return samples;
      };
      const originalSamples = await sampleTimes(frame);
      await frame.$eval("[data-ff-scrub]", input => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      const before = await boxes();
      const overlay = await (await page.$("#layerOverlay"))!.boundingBox();
      assert.ok(overlay);
      const drag = async (x: number, y: number, dx: number, dy: number) => {
        const pending = page.waitForResponse((response) => response.url().endsWith("/api/layers") && response.request().method() === "POST");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 4 });
        await page.mouse.up();
        const response = await pending.catch(async () => { throw new Error(`Arraste sem POST: ${await page.$eval("#layerDiagnostics", el => el.textContent)}`); });
        assert.ok(response.ok());
        await page.waitForFunction(() => !document.getElementById("layerPanel")!.hasAttribute("aria-busy"));
      };
      await drag(overlay.x + (Number(before["fundo-folha"]![0]) + Number(before["fundo-folha"]![2]) * 0.8) * overlay.width / 1080, overlay.y + (Number(before["fundo-folha"]![1]) + Number(before["fundo-folha"]![3]) * 0.8) * overlay.height / 1920, 15, 10);
      await frame.waitForFunction((left: number) => document.querySelector('[data-clip-id="fundo-folha"]')!.getBoundingClientRect().x > left + 5, {}, Number(before["fundo-folha"]![0]));
      const moved = await boxes();
      for (const name of ["titulo-folha", "sinal-mais", "custo-fixo"]) assert.deepEqual(moved[name], before[name]);
      const handle = await (await page.waitForSelector('[data-corner="se"]', { visible: true }))!.boundingBox();
      assert.ok(handle);
      await drag(handle.x + handle.width / 2, handle.y + handle.height / 2, 16, 10);
      await frame.waitForFunction((width: number) => document.querySelector('[data-clip-id="fundo-folha"]')!.getBoundingClientRect().width > width + 5, {}, Number(moved["fundo-folha"]![2]));
      const resized = await boxes();
      for (const name of ["titulo-folha", "sinal-mais", "custo-fixo"]) assert.deepEqual(resized[name], before[name]);
      await page.focus("#layerPicker");
      await page.keyboard.down("Control");
      await page.keyboard.press("z");
      await page.keyboard.up("Control");
      await frame.waitForFunction((width: number) => Math.abs(document.querySelector('[data-clip-id="fundo-folha"]')!.getBoundingClientRect().width - width) < 0.1, {}, Number(moved["fundo-folha"]![2]));
      await page.keyboard.down("Control");
      await page.keyboard.down("Shift");
      await page.keyboard.press("z");
      await page.keyboard.up("Shift");
      await page.keyboard.up("Control");
      await frame.waitForFunction((width: number) => Math.abs(document.querySelector('[data-clip-id="fundo-folha"]')!.getBoundingClientRect().width - width) < 0.1, {}, Number(resized["fundo-folha"]![2]));
      await page.reload();
      const reopened = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(reopened);
      await reopened.waitForSelector('[data-clip-id="fundo-folha"]');
      await reopened.$eval("[data-ff-scrub]", (input) => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      const actual = await reopened.evaluate(() => Object.fromEntries(["fundo-folha", "titulo-folha", "sinal-mais", "custo-fixo"].map((name) => {
        const element = document.querySelector(`[data-clip-id="${name}"]`)!;
        const rect = element.getBoundingClientRect();
        return [name, [rect.x, rect.y, rect.width, rect.height, element.getAttribute("data-start"), element.getAttribute("data-duration")]];
      })));
      for (const name of ["fundo-folha", "titulo-folha", "sinal-mais", "custo-fixo"]) assert.deepEqual(actual[name], resized[name]);
      const reopenedSamples = await sampleTimes(reopened);
      for (let i = 0; i < originalSamples.length; i++) {
        for (const name of ["titulo-folha", "sinal-mais", "custo-fixo"]) assert.deepEqual(reopenedSamples[i]![name], originalSamples[i]![name]);
        assert.equal(reopenedSamples[i]!["fundo-folha"]!.scale, originalSamples[i]!["fundo-folha"]!.scale);
        assert.ok(reopenedSamples[i]!["fundo-folha"]!.rect[2]! > originalSamples[i]!["fundo-folha"]!.rect[2]!);
      }
      await reopened.$eval("[data-ff-scrub]", input => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((option) => option.textContent === "fundo-folha"));
      const selectLayer = async (label: string) => {
        const value = await page.$$eval("#layerPicker option", (options, text) => (options.find((option) => option.textContent === text) as HTMLOptionElement).value, label);
        await page.select("#layerPicker", value);
      };
      const change = async (property: string, value: string) => {
        await page.$eval(`[data-layer-property="${property}"]`, (element, next) => {
          (element as HTMLInputElement).value = next;
          element.dispatchEvent(new Event("input", { bubbles: true }));
        }, value);
      };
      await selectLayer("fundo-folha");
      await change("background-color", "#648b24");
      await change("opacity", "0.5");
      await page.click("#layerApply");
      await reopened.waitForFunction(() => {
        const style = getComputedStyle(document.querySelector('[data-clip-id="fundo-folha"]')!);
        return style.opacity === "0.5" && style.backgroundColor === "rgb(100, 139, 36)";
      });
      await selectLayer("titulo-folha");
      await change("font-size", "40");
      await page.click("#layerApply");
      await reopened.waitForFunction(() => getComputedStyle(document.querySelector('[data-clip-id="titulo-folha"]')!).fontSize === "40px");
      await page.reload();
      const finalFrame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(finalFrame);
      await finalFrame.waitForSelector('[data-clip-id="fundo-folha"]');
      await finalFrame.$eval("[data-ff-scrub]", (input) => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await finalFrame.waitForFunction(() => {
        const background = getComputedStyle(document.querySelector('[data-clip-id="fundo-folha"]')!);
        const title = getComputedStyle(document.querySelector('[data-clip-id="titulo-folha"]')!);
        return background.opacity === "0.5" && background.backgroundColor === "rgb(100, 139, 36)" && title.fontSize === "40px";
      });
      for (const name of ["sinal-mais", "custo-fixo"]) {
        const current: Array<number | string | null> = await finalFrame.$eval(`[data-clip-id="${name}"]`, (element) => {
          const rect = element.getBoundingClientRect();
          return [rect.x, rect.y, rect.width, rect.height, element.getAttribute("data-start"), element.getAttribute("data-duration")];
        });
        assert.deepEqual(current, before[name]);
      }
    } finally {
      await browser.close();
      await studio.close();
      assert.deepEqual(await readFile(join(source, "index.html")), original);
    }
  });
});

