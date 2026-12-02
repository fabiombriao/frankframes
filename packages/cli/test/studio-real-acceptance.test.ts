// Aceite opt-in: FRANKFRAMES_ACCEPTANCE_PROJECT aponta para a pasta video-3 original.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, copyFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import puppeteer from "puppeteer-core";
import { execFileSync } from "node:child_process";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-115: composição real isolada, camadas independentes e reabertura", { timeout: 300_000, skip: !process.env.FRANKFRAMES_ACCEPTANCE_PROJECT && "defina FRANKFRAMES_ACCEPTANCE_PROJECT" }, async () => {
  const chrome = await resolveChrome();
  await withTempDir("ff-studio-independent-", async (dir) => {
    const entry = join(dir, "index.html");
    const source = process.env.FRANKFRAMES_ACCEPTANCE_PROJECT;
    assert.ok(source, "defina FRANKFRAMES_ACCEPTANCE_PROJECT para a pasta video-3");
    const files = ["index.html", "compositions/legendas.html", "assets/LeagueSpartan.ttf", "assets/OpenSans.ttf", "assets/Briao-logo-fundo-azul.png", "assets/fala-pele.mp4", "assets/swoosh.wav"];
    const originals = new Map(await Promise.all(files.map(async name => [name, await readFile(join(source, name))] as const)));
    for (const name of files) {
      const dest = join(dir, name);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(source, name), dest);
    }
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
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
      await page.evaluate(() => { (window as any).__historyLoaded = false; document.querySelector('#player')!.addEventListener('load', () => { (window as any).__historyLoaded = true; }, { once: true }); });
      await page.keyboard.down("Control");
      await page.keyboard.down("Shift");
      await page.keyboard.press("z");
      await page.keyboard.up("Shift");
      await page.keyboard.up("Control");
      await page.waitForFunction(() => (window as any).__historyLoaded === true).catch(() => { throw new Error('recarga inicial de refazer não concluiu'); });
      await frame.waitForSelector('[data-ff-scrub]');
      await frame.$eval('[data-ff-scrub]', input => { (input as HTMLInputElement).value = '315'; input.dispatchEvent(new Event('input', { bubbles: true })); });
      await frame.waitForFunction((width: number) => Math.abs(document.querySelector('[data-clip-id="fundo-folha"]')!.getBoundingClientRect().width - width) < 0.1, {}, Number(resized["fundo-folha"]![2]));
      // Os atalhos também precisam funcionar quando o foco está dentro do vídeo.
      const shortcutInPlayer = async (redo: boolean) => {
        await frame.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
        assert.equal(await page.evaluate(() => document.activeElement?.id), "player", "foco não entrou no iframe do player");
        assert.equal(await frame.evaluate(() => document.activeElement === document.body), true, "foco não está no corpo do preview");
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(() => { (window as any).__historyLoaded = false; document.querySelector('#player')!.addEventListener('load', () => { (window as any).__historyLoaded = true; }, { once: true }); });
        const response = page.waitForResponse(r => r.url().endsWith(redo ? "/api/redo" : "/api/undo") && r.request().method() === "POST");
        await page.keyboard.down("Control");
        if (redo) await page.keyboard.down("Shift");
        await page.keyboard.press("z");
        if (redo) await page.keyboard.up("Shift");
        await page.keyboard.up("Control");
        assert.ok((await response.catch(() => { throw new Error('atalho no player não enviou requisição ' + (redo ? 'refazer' : 'desfazer')); })).ok());
        await page.waitForFunction(() => (window as any).__historyLoaded === true).catch(() => { throw new Error('recarga após atalho no player não concluiu'); });
        await frame.waitForSelector('[data-ff-scrub]');
        await frame.$eval('[data-ff-scrub]', input => { (input as HTMLInputElement).value = '315'; input.dispatchEvent(new Event('input', { bubbles: true })); });
      };
      const waitBackground = async (box: Array<number | string | null>) => {
        await frame.waitForFunction((x: number, y: number, width: number, height: number) => {
          const rect = document.querySelector('[data-clip-id="fundo-folha"]')!.getBoundingClientRect();
          return Math.abs(rect.x - x) < 0.1 && Math.abs(rect.y - y) < 0.1 && Math.abs(rect.width - width) < 0.1 && Math.abs(rect.height - height) < 0.1;
        }, {}, ...box.slice(0, 4).map(Number) as [number, number, number, number]);
      };
      await shortcutInPlayer(false); await waitBackground(moved["fundo-folha"]!);
      await shortcutInPlayer(false); await waitBackground(before["fundo-folha"]!);
      await shortcutInPlayer(true); await waitBackground(moved["fundo-folha"]!);
      await shortcutInPlayer(true); await waitBackground(resized["fundo-folha"]!);
      const afterHistory = await boxes();
      for (const name of ["titulo-folha", "sinal-mais", "custo-fixo"]) assert.deepEqual(afterHistory[name], before[name]);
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
      const baselinePage = await browser.newPage(); baselinePage.setDefaultTimeout(60_000);
      await baselinePage.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
      await baselinePage.goto(new URL("/preview", studio.url).href);
      await baselinePage.waitForSelector("[data-ff-scrub]");
      await baselinePage.$eval("[data-ff-scrub]", input => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await baselinePage.$eval("[data-ff-ui]", el => (el as HTMLElement).style.display = "none");
      const baselinePath = join(dir, "baseline.png");
      await writeFile(baselinePath, await baselinePage.screenshot());
      await baselinePage.close();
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
      // Preview separado evita a escala e os controles sobrepostos do painel do Studio.
      const preview = await browser.newPage(); preview.setDefaultTimeout(60_000);
      await preview.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
      await preview.goto(new URL("/preview", studio.url).href);
      await preview.waitForSelector("[data-ff-scrub]");
      await preview.$eval("[data-ff-scrub]", input => { (input as HTMLInputElement).value = "315"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await preview.$eval("[data-ff-ui]", el => (el as HTMLElement).style.display = "none");
      const regions = await preview.evaluate(() => Object.fromEntries(["fundo-folha", "titulo-folha", "sinal-mais", "custo-fixo"].map(name => {
        const r = document.querySelector(`[data-clip-id="${name}"]`)!.getBoundingClientRect();
        return [name, [Math.floor(r.x), Math.floor(r.y), Math.ceil(r.right), Math.ceil(r.bottom)]];
      })));
      const previewPath = join(dir, "preview.png");
      await writeFile(previewPath, await preview.screenshot());
      await preview.close();
      const output = join(dir, "trecho.mp4");
      const result = await renderComposition({ entry, outPath: output, frameRange: { startFrame: 315, endFrame: 316 }, gpu: "hardware", vram: true, strictVram: true, codec: "av1", workers: 1, preset: "draft", loudness: false });
      assert.equal(result.frames, 1);
      assert.equal(result.videoRoute, "cef-vulkan");
      const { ffmpeg } = await resolveFfmpeg();
      const pixels = (file: string) => execFileSync(ffmpeg, ["-v", "error", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { maxBuffer: 1080 * 1920 * 3 + 1024 });
      const expected = pixels(previewPath), baseline = pixels(baselinePath), actualPixels = pixels(output);
      assert.equal(actualPixels.length, expected.length);
      for (const [name, rect] of Object.entries(regions)) {
        const [x0, y0, x1, y1] = rect as number[];
        let difference = 0, baselineDifference = 0, changed = 0, count = 0;
        for (let y = Math.max(0, y0!); y < Math.min(1920, y1!); y++) for (let x = Math.max(0, x0!); x < Math.min(1080, x1!); x++) {
          const i = (y * 1080 + x) * 3;
          for (let c = 0; c < 3; c++) {
            difference += Math.abs(expected[i + c]! - actualPixels[i + c]!);
            baselineDifference += Math.abs(baseline[i + c]! - actualPixels[i + c]!);
            changed += Math.abs(baseline[i + c]! - expected[i + c]!);
          }
          count += 3;
        }
        assert.ok(count > 0, `${name}: região vazia`);
        assert.ok(difference / count < 15, `${name}: diferença média de pixels ${difference / count}`);
        if (name === "fundo-folha" || name === "titulo-folha") {
          assert.ok(changed / count > 0.1, `${name}: edição não alterou pixels do preview`);
          assert.ok(difference < baselineDifference, `${name}: exportação mais próxima do preview anterior à edição`);
        }
      }
    } finally {
      await browser.close();
      await studio.close();
      for (const [name, original] of originals) assert.deepEqual(await readFile(join(source, name)), original, `original alterado: ${name}`);
    }
  });
});

