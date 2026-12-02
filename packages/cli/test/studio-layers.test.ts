// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, link } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const ENTRY = `<!doctype html>
<html lang="pt-BR"><head><style>
body { margin: 0; }
.card { position: absolute; left: 100px; top: 800px; box-sizing: border-box;
        width: 600px; height: 240px; padding: 30px; background: #332233; }
.card small { display: block; font-size: 29px; }
.block { position: absolute; left: 100px; top: 1100px; }
</style></head><body>
<main data-composition-id="camadas" data-width="1080" data-height="1920" data-fps="30" data-duration="5">
  <div class="card" data-clip-id="folha" data-start="0" data-duration="5" data-enter="erguer dur=0.4" data-exit="apagar dur=0.2"><small>Folha de pagamento</small><p><em>+</em> custo fixo</p></div>
  <div class="block" data-clip-id="bloco" data-composition-id="bloco" data-composition-src="bloco.html" data-start="0" data-duration="5"></div>
</main></body></html>`;
const BLOCK = '<!doctype html><html><body><div data-composition-id="bloco" data-duration="5"><b>Apoio</b></div></body></html>';

test("retângulo: API valida entrada e preserva conteúdo existente", async () => {
  await withTempDir("ff-rectangle-api-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, ENTRY);
    await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const post = (body: unknown) => fetch(`${studio.url}api/clips`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      for (const body of [{ template: "rectangle", start: 1, duration: 0 }, { template: "rectangle", start: -1, duration: 1 }, { template: "unknown", start: 1, duration: 1 }]) {
        assert.equal((await post(body)).status, 400);
        assert.equal(await readFile(entry, "utf8"), ENTRY);
      }
      const response = await post({ template: "rectangle", start: 1, duration: 2 });
      assert.equal(response.status, 200);
      const { id } = await response.json() as { id: string };
      const result = await readFile(entry, "utf8");
      assert.match(result, new RegExp(`data-clip-id="${id}" data-start="1" data-duration="2"`));
      assert.ok(result.includes('<div class="card" data-clip-id="folha"'));
      assert.equal(await readFile(join(dir, "bloco.html"), "utf8"), BLOCK);
    } finally { await studio.close(); }
  });
});

test("camada legada selecionada é invalidada quando arquivo externo muda a ordem", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (chrome === null) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-stale-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, ENTRY);
    await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      page.setDefaultTimeout(5_000);
      await page.goto(studio.url);
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((e) => e.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", (options) => (options.find((e) => e.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      const altered = ENTRY.replace('<div class="card"', '<div>Novo elemento</div><div class="card"');
      await writeFile(entry, altered);
      await page.waitForFunction(() => document.querySelector("#layerDiagnostics")?.textContent?.includes("Selecione novamente"));
      assert.equal(await page.$eval("#layerPicker", (el) => (el as HTMLSelectElement).value), "");
      assert.equal(await readFile(entry, "utf8"), altered);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("camadas separadas: mover e redimensionar o fundo preserva os textos, inclusive após desfazer e reabrir", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (chrome === null) return t.skip("Chrome indisponível");
  await withTempDir("ff-studio-independent-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, `<!doctype html><style>
      body { margin: 0; font-family: Arial, sans-serif; }
      .fundo { position: absolute; left: 100px; top: 800px; width: 600px; height: 240px; box-sizing: border-box; border: 1.5px solid rgba(242,198,110,.34); border-radius: 32px; background: rgba(15,27,45,.80); backdrop-filter: blur(20px); box-shadow: 0 24px 60px rgba(15,27,45,.48), inset 0 1px 0 rgba(246,244,239,.14); }
      .titulo, .mais, .custo { position: absolute; left: 130px; top: 830px; }
      .mais { top: 900px; } .custo { left: 170px; top: 900px; }
    </style><main data-composition-id="independente" data-width="1080" data-height="1920" data-fps="30" data-duration="5">
      <div class="fundo" data-clip-id="fundo" data-track="2" data-start="0" data-duration="5"></div>
      <div class="titulo" data-clip-id="titulo" data-track="3" data-start="0" data-duration="5">Folha de pagamento</div>
      <div class="mais" data-clip-id="mais" data-track="4" data-start="0" data-duration="5">+</div>
      <div class="custo" data-clip-id="custo" data-track="5" data-start="0" data-duration="5">custo fixo</div>
    </main>`);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await page.waitForSelector('.clip-bar[data-clip-id="fundo"]');
      for (const id of ["fundo", "titulo", "mais", "custo"]) {
        assert.ok(await page.$(`.clip-bar[data-clip-id="${id}"]`), id);
      }
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((option) => option.textContent === "fundo"));
      const id = await page.$$eval("#layerPicker option", (options) => (options.find((option) => option.textContent === "fundo") as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      const boxes = () => frame.evaluate(() => Object.fromEntries(["fundo", "titulo", "mais", "custo"].map((name) => {
        const element = document.querySelector(`[data-clip-id="${name}"]`)!;
        const rect = element.getBoundingClientRect();
        return [name, [rect.x, rect.y, rect.width, rect.height, element.getAttribute("data-start"), element.getAttribute("data-duration")]];
      })));
      const before = await boxes();
      const overlay = await (await page.$("#layerOverlay"))!.boundingBox();
      assert.ok(overlay);
      const drag = async (x: number, y: number, dx: number, dy: number) => {
        const pending = page.waitForResponse((response) => response.url().endsWith("/api/layers") && response.request().method() === "POST");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 4 });
        await page.mouse.up();
        assert.ok((await pending).ok());
        await page.waitForFunction(() => !document.getElementById("layerPanel")!.hasAttribute("aria-busy"));
      };
      await drag(overlay.x + 110 * overlay.width / 1080, overlay.y + 1000 * overlay.height / 1920, 15, 10);
      await frame.waitForFunction((left: number) => document.querySelector('[data-clip-id="fundo"]')!.getBoundingClientRect().x > left + 5, {}, Number(before.fundo![0]));
      const moved = await boxes();
      for (const name of ["titulo", "mais", "custo"]) assert.deepEqual(moved[name], before[name]);
      const handle = await (await page.waitForSelector('[data-corner="se"]', { visible: true }))!.boundingBox();
      assert.ok(handle);
      await drag(handle.x + handle.width / 2, handle.y + handle.height / 2, 16, 10);
      await frame.waitForFunction((width: number) => document.querySelector('[data-clip-id="fundo"]')!.getBoundingClientRect().width > width + 5, {}, Number(moved.fundo![2]));
      const resized = await boxes();
      for (const name of ["titulo", "mais", "custo"]) assert.deepEqual(resized[name], before[name]);
      await page.focus("#layerPicker");
      await page.keyboard.down("Control");
      await page.keyboard.press("z");
      await page.keyboard.up("Control");
      await frame.waitForFunction((width: number) => Math.abs(document.querySelector('[data-clip-id="fundo"]')!.getBoundingClientRect().width - width) < 0.1, {}, Number(moved.fundo![2]));
      await page.keyboard.down("Control");
      await page.keyboard.down("Shift");
      await page.keyboard.press("z");
      await page.keyboard.up("Shift");
      await page.keyboard.up("Control");
      await frame.waitForFunction((width: number) => Math.abs(document.querySelector('[data-clip-id="fundo"]')!.getBoundingClientRect().width - width) < 0.1, {}, Number(resized.fundo![2]));
      await page.reload();
      const reopened = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(reopened);
      await reopened.waitForSelector('[data-clip-id="fundo"]');
      const actual = await reopened.evaluate(() => Object.fromEntries(["fundo", "titulo", "mais", "custo"].map((name) => {
        const element = document.querySelector(`[data-clip-id="${name}"]`)!;
        const rect = element.getBoundingClientRect();
        return [name, [rect.x, rect.y, rect.width, rect.height, element.getAttribute("data-start"), element.getAttribute("data-duration")]];
      })));
      for (const name of ["fundo", "titulo", "mais", "custo"]) assert.deepEqual(actual[name], resized[name]);
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((option) => option.textContent === "fundo"));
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
      await selectLayer("fundo");
      await change("background-color", "#648b24");
      await change("opacity", "0.5");
      await page.click("#layerApply");
      await reopened.waitForFunction(() => {
        const style = getComputedStyle(document.querySelector('[data-clip-id="fundo"]')!);
        return style.opacity === "0.5" && style.backgroundColor === "rgb(100, 139, 36)";
      });
      await selectLayer("titulo");
      await change("font-size", "40");
      await page.click("#layerApply");
      await reopened.waitForFunction(() => getComputedStyle(document.querySelector('[data-clip-id="titulo"]')!).fontSize === "40px");
      await page.reload();
      const finalFrame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(finalFrame);
      await finalFrame.waitForFunction(() => {
        const background = getComputedStyle(document.querySelector('[data-clip-id="fundo"]')!);
        const title = getComputedStyle(document.querySelector('[data-clip-id="titulo"]')!);
        return background.opacity === "0.5" && background.backgroundColor === "rgb(100, 139, 36)" && title.fontSize === "40px";
      });
      for (const name of ["mais", "custo"]) {
        const current: Array<number | string | null> = await finalFrame.$eval(`[data-clip-id="${name}"]`, (element) => {
          const rect = element.getBoundingClientRect();
          return [rect.x, rect.y, rect.width, rect.height, element.getAttribute("data-start"), element.getAttribute("data-duration")];
        });
        assert.deepEqual(current, before[name]);
      }
    } finally {
      await browser.close();
      await studio.close();
    }
  });
});

test("Camadas: seleciona título e cartão no preview, edita fonte, arrasta, redimensiona e salva no arquivo correto", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (chrome === null) return t.skip("Chrome indisponível");
  await withTempDir("ff-studio-layers-", async (dir) => {
    const entry = join(dir, "index.html");
    const block = join(dir, "bloco.html");
    await Promise.all([writeFile(entry, ENTRY), writeFile(block, BLOCK)]);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      page.setDefaultTimeout(8_000);
      await page.goto(studio.url);
      let frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector(".card[data-ff-studio-layer]");
      await frame.$eval("[data-ff-scrub]", (input) => {
        (input as HTMLInputElement).value = "60";
        input.dispatchEvent(new Event("input"));
      });
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((option) => option.textContent?.includes("Apoio")));
      const canvas = await (await page.$("#layerOverlay"))!.boundingBox();
      assert.ok(canvas);
      const scale = canvas.width / 1080;
      const onCanvas = (x: number, y: number) => ({ x: canvas.x + x * scale, y: canvas.y + y * scale });
      const title = onCanvas(145, 844);
      await page.mouse.click(title.x, title.y);
      const pickerLabel = () => page.$eval("#layerPicker", (element) => (element as HTMLSelectElement).selectedOptions[0]?.textContent);
      assert.match(await pickerLabel() ?? "", /Folha de pagamento/);
      const change = (name: string, value: string) => page.$eval(`[data-layer-property="${name}"]`, (element, next) => {
        (element as HTMLInputElement).value = next;
        element.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
      // A prévia de CSS aparece antes da gravação e da recarga do iframe.
      await page.$eval("#player", (player) => {
        (window as any).__layerLoads = 0;
        player.addEventListener("load", () => { (window as any).__layerLoads++; });
      });
      const loadCount = () => page.evaluate(() => (window as any).__layerLoads as number);
      const waitForReload = async (previous: number) => {
        await page.waitForFunction((count) => (window as any).__layerLoads > count &&
          !(document.querySelector("#layerPositionLock") as HTMLInputElement).disabled &&
          !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"), {}, previous);
      };
      const beforeFontLoad = await loadCount();
      await change("font-size", "50");
      await page.locator("#layerApply").click();
      await frame.waitForFunction(() => getComputedStyle(document.querySelector(".card small")!).fontSize === "50px");
      await waitForReload(beforeFontLoad);
      assert.match(await readFile(entry, "utf8"), /<small style="font-size: 50px;">Folha de pagamento<\/small>/);

      const background = onCanvas(600, 1000);
      await page.waitForFunction(() => !document.getElementById("layerPanel")!.hasAttribute("aria-busy"));
      await page.mouse.click(background.x, background.y);
      assert.equal(await pickerLabel(), "folha");
      const dragLayer = async (x: number, y: number, dx: number, dy: number) => {
        const previousLoad = await loadCount();
        const written = page.waitForResponse((response) => response.url().endsWith("/api/layers") && response.request().method() === "POST");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 4 });
        await page.mouse.up();
        const response = await written;
        assert.ok(response.ok(), await response.text());
        await waitForReload(previousLoad);
      };
      const initialCard = await frame.$eval(".card", el => { const r = el.getBoundingClientRect(); return [r.x, r.y] as [number, number]; });
      await dragLayer(background.x, background.y, 14, 9);
      await frame.waitForFunction(([x, y]) => { const r = document.querySelector(".card")!.getBoundingClientRect(); return r.x > x + 5 && r.y > y + 3; }, {}, initialCard);

      await page.click("#layerAspectLock");
      const beforeSize = await frame.$eval(".card", (element) => {
        const style = getComputedStyle(element);
        return [parseFloat(style.width), parseFloat(style.height)] as const;
      });
      const handle = await (await page.waitForSelector('[data-corner="se"]', { visible: true }))!.boundingBox();
      assert.ok(handle);
      await dragLayer(handle.x + handle.width / 2, handle.y + handle.height / 2, 16, 10);
      await frame.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector(".card")!).width) > 600);
      const afterSize = await frame.$eval(".card", (element) => {
        const style = getComputedStyle(element);
        return [parseFloat(style.width), parseFloat(style.height)] as const;
      });
      assert.ok(Math.abs(afterSize[0] / afterSize[1] - beforeSize[0] / beforeSize[1]) < 0.001);
      await page.evaluate(() => new Promise<void>((resolve, reject) => {
        const events = new EventSource("/api/events");
        (window as any).__historyChanges = 0;
        events.onmessage = () => { (window as any).__historyChanges++; };
        events.onopen = () => resolve();
        events.onerror = () => reject(new Error("eventos indisponíveis"));
      }));
      const initialChanges = await page.evaluate(() => (window as any).__historyChanges as number);
      await change("background-color", "#648b24");
      await change("opacity", "0.5");
      await page.locator("#layerApply").click();
      await frame.waitForFunction(() => {
        const style = getComputedStyle(document.querySelector(".card")!);
        return style.opacity === "0.5" && style.backgroundColor === "rgb(100, 139, 36)";
      });
      await page.waitForFunction((count) => (window as any).__historyChanges > count, {}, initialChanges);
      const historyKey = async (redo = false) => {
        const changes = await page.evaluate(() => (window as any).__historyChanges as number);
        const response = page.waitForResponse((r) => /\/api\/(undo|redo)$/.test(r.url()) && r.request().method() === "POST");
        await page.keyboard.down("Control");
        if (redo) await page.keyboard.down("Shift");
        await page.keyboard.press("z");
        if (redo) await page.keyboard.up("Shift");
        await page.keyboard.up("Control");
        assert.ok((await response).ok());
        await page.waitForFunction((count) => (window as any).__historyChanges > count, {}, changes);
        await page.waitForFunction(() => (document.querySelector("#player") as HTMLIFrameElement).contentDocument?.querySelector("[data-ff-scrub]"));
        frame = await (await page.waitForSelector("#player"))!.contentFrame();
        assert.ok(frame);
      };
      await page.focus("#layerPicker");
      await historyKey();
      await frame.waitForFunction(() => getComputedStyle(document.querySelector(".card")!).opacity === "1");
      assert.match(await readFile(entry, "utf8"), /width: 6[0-9]+(?:\.[0-9]+)?px/);

      const focusPreview = async () => {
        await page.waitForFunction(() => {
          const preview = (document.getElementById("player") as HTMLIFrameElement).contentDocument;
          return preview?.readyState === "complete" && preview.querySelector("[data-ff-scrub]") !== null;
        }, { polling: 50 });
        assert.ok(frame);
        await frame.focus("[data-ff-scrub]");
        assert.equal(await page.$eval("#player", (element) => element === document.activeElement), true);
      };
      await focusPreview();
      await historyKey(true);
      await frame.waitForFunction(() => getComputedStyle(document.querySelector(".card")!).opacity === "0.5");
      await focusPreview();
      await historyKey();
      await frame.waitForFunction(() => getComputedStyle(document.querySelector(".card")!).opacity === "1");

      const nested = await page.$$eval("#layerPicker option", (options) =>
        (options.find((option) => option.textContent?.includes("Apoio")) as HTMLOptionElement).value);
      await page.select("#layerPicker", nested);
      await page.$eval("#layerTextFields textarea", (element) => {
        (element as HTMLTextAreaElement).value = "Subcamada editada";
        element.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.locator("#layerApply").click();
      await frame.waitForFunction(() => document.querySelector(".block b")?.textContent === "Subcamada editada");
      assert.equal(await readFile(block, "utf8"), BLOCK.replace("Apoio", "Subcamada editada"));
      assert.doesNotMatch(await readFile(entry, "utf8"), /data-ff-studio-layer|Subcamada editada/);
      await page.reload();
      frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForFunction((width) => Math.abs(parseFloat(getComputedStyle(document.querySelector(".card")!).width) - width) < 0.02, {}, afterSize[0]);
    } finally {
      await browser.close();
      await studio.close();
    }
  });
});

test("retângulo no playhead: edição, histórico e reabertura (EDT-117)", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-rectangle-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, ENTRY);
    await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      page.setDefaultTimeout(10000);
      await page.goto(studio.url);
      await page.waitForSelector("#insertRectangleButton");
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await frame.$eval("[data-ff-scrub]", (input) => { (input as HTMLInputElement).value = "120"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.waitForFunction(() => parseFloat(document.getElementById("playhead")!.style.left) > 0);
      const response = page.waitForResponse((r) => r.url().endsWith("/api/clips") && r.request().method() === "POST");
      await page.click("#insertRectangleButton");
      const result = await (await response).json() as { id: string };
      await page.waitForFunction((id) => (document.querySelector("#player") as HTMLIFrameElement).contentDocument?.querySelector(`[data-clip-id="${id}"]`), {}, result.id);
      await page.click("#layersButton");
      await page.waitForFunction((id) => Array.from(document.querySelectorAll("#layerPicker option")).some((o) => o.textContent === id), {}, result.id);
      const value = await page.$$eval("#layerPicker option", (options, id) => (options.find((o) => o.textContent === id) as HTMLOptionElement).value, result.id);
      await page.select("#layerPicker", value);
      for (const [name, value] of [["background-color", "#648b24"], ["opacity", "0.5"], ["width", "320"], ["height", "180"], ["transform", "translate(40px, 60px)"]] as const) {
        await page.$eval(`[data-layer-property="${name}"]`, (el, v) => { (el as HTMLInputElement).value = v; el.dispatchEvent(new Event("input", { bubbles: true })); }, value);
      }
      const saved = page.waitForResponse((r) => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.click("#layerApply");
      assert.equal((await saved).status(), 200);
      const edited = await readFile(entry, "utf8");
      assert.match(edited, /background-color: (?:rgb\(100, 139, 36\)|#648b24)/);
      assert.match(edited, /opacity: 0\.5/);
      assert.match(edited, /width: 320px/);
      assert.match(edited, /height: 180px/);
      assert.match(edited, /transform: translate\(40px, 60px\)/);
      for (const action of ["undo", "undo", "redo", "redo"]) {
        const r = await page.evaluate(async (action) => fetch(`/api/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.json()), action);
        assert.equal(r.changed, true);
      }
      assert.equal(await readFile(entry, "utf8"), edited);
      await page.reload();
      await page.waitForFunction((id) => (document.querySelector("#player") as HTMLIFrameElement).contentDocument?.querySelector(`[data-clip-id="${id}"]`), {}, result.id);
      await page.waitForFunction((id) => {
        const el = (document.querySelector("#player") as HTMLIFrameElement).contentDocument?.querySelector(`[data-clip-id="${id}"]`) as HTMLElement | null;
        return el?.style.width === "320px" && el.style.height === "180px" && el.style.transform === "translate(40px, 60px)" && el.style.opacity === "0.5";
      }, {}, result.id);
      assert.match(await readFile(entry, "utf8"), new RegExp(`data-clip-id="${result.id}" data-start="4" data-duration="1"`));
      assert.ok(edited.includes('data-clip-id="folha"'), "entrada anterior preservada");
    } finally { await browser.close(); await studio.close(); }
  });
});

test("trava de proporção: quatro cantos, histórico e irmãos após reabrir", { timeout: 90_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-aspect-lock-", async (dir) => {
    const entry = join(dir, "index.html");
    const source = `<!doctype html><style>body{margin:0}.target{position:absolute;left:100px;top:500px;width:600px;height:240px;background:#345}.sibling{position:absolute;left:180px;top:850px;width:120px;height:40px;background:red}</style><main data-composition-id="aspect" data-width="1080" data-height="1920" data-fps="30" data-duration="5"><div class="target" data-clip-id="target" data-start="0" data-duration="5" data-enter="erguer dur=0.4"></div><div class="sibling" data-clip-id="sibling" data-start="0" data-duration="5"></div></main>`;
    await writeFile(entry, source);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      page.setDefaultTimeout(8000);
      await page.goto(studio.url);
      await page.evaluate(() => new Promise<void>((resolve, reject) => {
        const events = new EventSource("/api/events");
        (window as any).__testChanges = 0;
        events.onmessage = () => { (window as any).__testChanges++; };
        events.onopen = () => resolve();
        events.onerror = () => reject(new Error("eventos indisponíveis"));
      }));
      let frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await frame.$eval("[data-ff-scrub]", (el) => { (el as HTMLInputElement).value = "60"; el.dispatchEvent(new Event("input")); });
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((o) => o.textContent === "target"));
      const selectTarget = async () => {
        const value = await page.$$eval("#layerPicker option", (options) => (options.find((o) => o.textContent === "target") as HTMLOptionElement).value);
        await page.select("#layerPicker", value);
        assert.equal(await page.$eval("#layerPicker", (el) => (el as HTMLSelectElement).value), value);
        await page.waitForSelector('[data-corner="se"]', { visible: true });
      };
      await selectTarget();
      await page.click("#layerAspectLock");
      const boxes = () => frame!.evaluate(() => Object.fromEntries(["target", "sibling"].map((id) => {
        const el = document.querySelector(`[data-clip-id="${id}"]`)!;
        const r = el.getBoundingClientRect();
        return [id, [r.x, r.y, r.width, r.height] as [number, number, number, number]];
      })));
      const motion = () => frame!.evaluate(() => document.querySelector('[data-clip-id="target"]')!.getAnimations().map((animation) => (animation.effect as KeyframeEffect).getKeyframes()));
      const beforeMotion = await motion();
      assert.ok(beforeMotion.length > 0, "elemento possui animação");
      const before = await boxes();
      let last = before;
      for (const corner of ["se", "sw", "ne", "nw"]) {
        await selectTarget();
        const handle = await (await page.waitForSelector(`[data-corner="${corner}"]`, { visible: true }))!.boundingBox();
        assert.ok(handle);
        const changes = await page.evaluate(() => (window as any).__testChanges as number);
        const saved = page.waitForResponse((r) => r.url().endsWith("/api/layers") && r.request().method() === "POST");
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
        await page.mouse.down();
        await page.mouse.move(handle.x + handle.width / 2 + (corner.includes("w") ? -14 : 14), handle.y + handle.height / 2 + (corner.includes("n") ? -8 : 8), { steps: 4 });
        await page.mouse.up();
        assert.ok((await saved).ok());
        await page.waitForFunction((count) => (window as any).__testChanges > count, {}, changes);
        await page.waitForFunction(() => !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"));
        await frame.waitForFunction((width) => document.querySelector('[data-clip-id="target"]')!.getBoundingClientRect().width > width + 1, {}, last.target![2]);
        const current = await boxes();
        assert.ok(Math.abs(current.target![2] / current.target![3] - 2.5) < 0.002, corner);
        assert.deepEqual(current.sibling, before.sibling);
        const fixedX = corner.includes("w") ? 1 : 0;
        const fixedY = corner.includes("n") ? 1 : 0;
        assert.ok(Math.abs((current.target![0] + fixedX * current.target![2]) - (last.target![0] + fixedX * last.target![2])) < 0.1, `${corner} âncora x`);
        assert.ok(Math.abs((current.target![1] + fixedY * current.target![3]) - (last.target![1] + fixedY * last.target![3])) < 0.1, `${corner} âncora y`);
        assert.deepEqual(await motion(), beforeMotion);
        last = current;
      }
      const edited = await readFile(entry, "utf8");
      assert.match(edited, /data-enter="erguer dur=0\.4"/);
      const history = async (action: string) => {
        const changes = await page.evaluate(() => (window as any).__testChanges as number);
        const result = await page.evaluate(async (a) => fetch(`/api/${a}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.json()), action);
        assert.equal(result.changed, true, JSON.stringify(result));
        await page.waitForFunction((count) => (window as any).__testChanges > count, {}, changes);
      };
      for (let i = 0; i < 4; i++) await history("undo");
      assert.equal(await readFile(entry, "utf8"), source);
      for (let i = 0; i < 4; i++) await history("redo");
      assert.equal(await readFile(entry, "utf8"), edited);
      await page.reload();
      frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await frame.$eval("[data-ff-scrub]", (el) => { (el as HTMLInputElement).value = "60"; el.dispatchEvent(new Event("input")); });
      await frame.waitForFunction((width) => Math.abs(document.querySelector('[data-clip-id="target"]')!.getBoundingClientRect().width - width) < 0.1, {}, last.target![2]);
      const reopened = await boxes();
      assert.deepEqual(await motion(), beforeMotion);
      for (const id of ["target", "sibling"]) for (const i of [0, 1, 2, 3] as const) assert.ok(Math.abs(reopened[id]![i] - last[id]![i]) < 0.1, `${id} ${i}`);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("nome de camada pela interface preserva HTML, histórico e reabertura", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-name-", async (dir) => {
    const entry = join(dir, "index.html"); await writeFile(entry, ENTRY); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(10000); await page.goto(studio.url);
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.includes('Folha de pagamento')));
      const id = await page.$$eval('#layerPicker option', opts => (opts.find(o => o.textContent?.includes('Folha de pagamento')) as HTMLOptionElement).value);
      await page.select('#layerPicker', id);
      await page.type('#layerName', 'Título & <principal>');
      const response = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerApply'); assert.equal((await response).status(), 200);
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.includes('Título & <principal>')));
      assert.equal(await page.$eval('#layerName', el => (el as HTMLInputElement).value), 'Título & <principal>');
      const saved = await readFile(entry, 'utf8'); assert.equal(saved, ENTRY.replace('<small>', '<small data-ff-label="Título &amp; <principal>">'));
      const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const layers = await (await fetch(new URL('/api/layers', studio.url))).json() as any;
      const layer = layers.layers.find((x: any) => x.name === 'Título & <principal>'); assert.ok(layer);
      assert.equal((await post('/api/undo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), ENTRY);
      assert.equal((await post('/api/redo', {})).status, 200); assert.equal(await readFile(entry, 'utf8'), saved);
      await page.reload(); await page.click('#layersButton'); await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent?.includes('Título & <principal>')));
      assert.equal((await post('/api/layers', { id: layer.id, revision: layer.revision, name: 'inválido\u0000' })).status, 400);
      assert.equal(await readFile(entry, 'utf8'), saved);
      await writeFile(entry, saved + '<!-- externo -->');
      assert.equal((await post('/api/layers', { id: layer.id, revision: layer.revision, name: 'outro' })).status, 409);
      assert.equal(await readFile(entry, 'utf8'), saved + '<!-- externo -->');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("fixar posição no canvas protege somente a camada escolhida com persistência", { timeout: 120_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-position-lock-", async (dir) => {
    const entry = join(dir, "index.html");
    const html = `<!doctype html><style>body{margin:0}.a,.b{position:absolute;top:100px;width:200px;height:200px;background:red}.a{left:100px}.b{left:500px}</style><main data-composition-id="x" data-width="1080" data-height="1920" data-fps="30" data-duration="5"><div class="a" data-clip-id="a" data-start="0" data-duration="5"></div><div class="b" data-clip-id="b" data-start="0" data-duration="5"></div></main>`;
    await writeFile(entry, html);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame(); assert.ok(frame);
      await frame.waitForSelector('.a[data-ff-studio-layer]');
      await page.click('#layersButton');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#layerPicker option')).some(o => o.textContent === 'a'));
      const choose = async (label: string) => { const id = await page.$$eval('#layerPicker option', (opts, label) => (opts.find(o => o.textContent === label) as HTMLOptionElement).value, label); await page.select('#layerPicker', id); };
      const gesture = async (x: number, y: number) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 25, y + 20, { steps: 4 }); await page.mouse.up(); };
      await choose('a');
      await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST'), page.click('#layerPositionLock')]);
      await page.waitForFunction(() => !document.querySelector('#layerPanel')!.hasAttribute('aria-busy'));
      const overlay = await (await page.$('#layerOverlay'))!.boundingBox(); assert.ok(overlay);
      const x = overlay.x + 150 * overlay.width / 1080, y = overlay.y + 150 * overlay.height / 1920;
      await gesture(x, y);
      const handle = await (await page.$('[data-corner="se"]'))!.boundingBox(); assert.ok(handle);
      await gesture(handle.x + handle.width / 2, handle.y + handle.height / 2);
      assert.equal(await readFile(entry, 'utf8'), html.replace('data-duration="5"></div><div class="b"', 'data-duration="5" data-ff-position-locked="true"></div><div class="b"'));
      assert.equal(await frame.$eval('.a', el => (el as HTMLElement).style.cssText), '');
      await choose('b');
      assert.equal(await page.$eval('#layerPositionLock', el => (el as HTMLInputElement).checked), false);
      const response = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await gesture(overlay.x + 550 * overlay.width / 1080, y);
      assert.ok((await response).ok());
      await page.waitForFunction(() => !document.querySelector('#layerPanel')!.hasAttribute('aria-busy'));
      await choose('a');
      assert.equal(await page.$eval('#layerPositionLock', el => (el as HTMLInputElement).checked), true);
      await page.$eval('[data-layer-property="width"]', el => { (el as HTMLInputElement).value = '250'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      const edited = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await page.click('#layerApply');
      assert.ok((await edited).ok());
      await page.waitForFunction(() => !document.querySelector('#layerPanel')!.hasAttribute('aria-busy'));
      await frame.waitForFunction(() => getComputedStyle(document.querySelector('.a')!).width === '250px');
      assert.equal(await page.$eval('#layerPositionLock', el => (el as HTMLInputElement).checked), true);
      await page.waitForFunction(() => !(document.querySelector('#layerPositionLock') as HTMLInputElement).disabled);
      await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST'), page.click('#layerPositionLock')]);
      await page.waitForFunction(() => !document.querySelector('#layerPanel')!.hasAttribute('aria-busy'));
      const moved = page.waitForResponse(r => r.url().endsWith('/api/layers') && r.request().method() === 'POST');
      await gesture(x, y);
      assert.ok((await moved).ok());
      assert.match(await readFile(entry, 'utf8'), /translate\(/);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("reset após recarga pendente recupera gestos e respeita trava e revisão externa", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-pending-", async (dir) => {
    const entry = join(dir, "index.html");
    // O gesto nesta fixture exige um ancestral sem a escala animada de entrada.
    const fixture = ENTRY.replace(' data-enter="erguer dur=0.4" data-exit="apagar dur=0.2"', "");
    await writeFile(entry, fixture);
    await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      page.setDefaultTimeout(5000);
      await page.goto(studio.url);
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((o) => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", (options) => (options.find((o) => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST"), page.click("#layerPositionLock")]);
      await page.waitForFunction(() => !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"));
      const draft = async () => page.$eval('[data-layer-property="opacity"]', (el) => { (el as HTMLInputElement).value = "0.5"; el.dispatchEvent(new Event("input", { bubbles: true })); });
      const reload = async () => page.$eval("#player", (el) => new Promise<void>((resolve) => { el.addEventListener("load", () => resolve(), { once: true }); (el as HTMLIFrameElement).contentWindow!.location.reload(); }));
      await draft();
      await page.click("#layerPositionLock");
      assert.equal(await page.$eval('[data-layer-property="opacity"]', (el) => (el as HTMLInputElement).value), "0.5");
      assert.equal(await page.$eval("#layerPositionLock", (el) => (el as HTMLInputElement).checked), true);
      await reload();
      assert.equal(await page.$eval("#layerPositionLock", (el) => (el as HTMLInputElement).disabled), true);
      assert.equal(await page.$eval('[data-layer-property="opacity"]', (el) => (el as HTMLInputElement).value), "0.5");
      await page.click("#layerReset");
      await page.waitForFunction(() => !(document.querySelector("#layerPositionLock") as HTMLInputElement).disabled);
      assert.equal(await page.$eval("#layerPositionLock", (el) => (el as HTMLInputElement).checked), true);
      const gesture = async () => {
        const overlay = await (await page.$("#layerOverlay"))!.boundingBox(); assert.ok(overlay);
        const frame = await (await page.$("#player"))!.contentFrame(); assert.ok(frame);
        const rect = await frame.$eval(".card small", (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
        const scale = await page.$eval("#player", (el) => ({ x: el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth, y: el.getBoundingClientRect().height / (el as HTMLElement).offsetHeight }));
        const x = overlay.x + (rect.x + rect.width / 2) * scale.x;
        const y = overlay.y + (rect.y + rect.height / 2) * scale.y;
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 20, y + 10, { steps: 4 }); await page.mouse.up();
      };
      await gesture();
      assert.equal(await page.$eval("#layerPicker", (el) => (el as HTMLSelectElement).value), id);
      assert.equal(await readFile(entry, "utf8"), fixture.replace('<small>', '<small data-ff-position-locked="true">'));
      await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST"), page.click("#layerPositionLock")]);
      await page.waitForFunction(() => !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"));
      const saved = page.waitForResponse((r) => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await gesture();
      assert.ok((await saved).ok());
      await page.waitForFunction(() => !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"));
      assert.match(await readFile(entry, "utf8"), /<small[^>]*style="[^"]*transform:\s*translate\(/);
      await page.waitForFunction(() => !(document.querySelector("#layerPositionLock") as HTMLInputElement).disabled);
      await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST"), page.click("#layerPositionLock")]);
      await page.waitForFunction(() => !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"));
      await draft();
      const external = (await readFile(entry, "utf8")).replace('<div class="card"', '<div>Novo elemento</div><div class="card"');
      await writeFile(entry, external);
      await reload();
      await page.click("#layerReset");
      await page.waitForFunction(() => document.querySelector("#layerDiagnostics")?.textContent?.includes("Selecione novamente"));
      assert.equal(await page.$eval("#layerPicker", (el) => (el as HTMLSelectElement).value), "");
      assert.equal(await page.$eval("#layerPositionLock", (el) => (el as HTMLInputElement).disabled), true);
      assert.equal(await readFile(entry, "utf8"), external);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("edição durante gravação continua como rascunho após recarga", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-save-draft-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, ENTRY); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 1000 }); page.setDefaultTimeout(5000);
      await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", options => (options.find(o => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      const edit = (selector: string, value: string) => page.$eval(selector, (el, value) => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event("input", { bubbles: true })); }, value);
      await edit('[data-layer-property="width"]', "300");
      await page.setRequestInterception(true);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let intercepted!: () => void;
      const pending = new Promise<void>(resolve => { intercepted = resolve; });
      page.on("request", async request => { if (request.url().endsWith("/api/layers") && request.method() === "POST") { intercepted(); await held; } await request.continue(); });
      await page.click("#layerApply"); await pending;
      await edit('[data-layer-property="opacity"]', "0.4");
      release();
      await page.waitForFunction(() => !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"));
      assert.equal(await page.$eval('[data-layer-property="opacity"]', el => (el as HTMLInputElement).value), "0.4");
      assert.equal(await page.$eval("#layerApply", el => (el as HTMLButtonElement).disabled), false);
      assert.doesNotMatch(await readFile(entry, "utf8"), /opacity:\s*0\.4/);
      await page.click("#layerApply");
      await page.waitForFunction(() => !document.querySelector("#layerPanel")!.hasAttribute("aria-busy"));
      assert.match(await readFile(entry, "utf8"), /opacity:\s*0\.4/);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("visibilidade de camada legada persiste com undo, redo e reabertura", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-visibility-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, ENTRY); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 1000 }); page.setDefaultTimeout(5000); await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      await page.select('[data-layer-property="visibility"]', "hidden");
      const saved = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST").catch(() => null);
      await page.locator("#layerApply").click(); assert.equal((await saved)?.status(), 200);
      assert.match(await readFile(entry, "utf8"), /visibility:\s*hidden/);
      for (const [action, hidden] of [["undo", false], ["redo", true]] as const) {
        assert.equal((await fetch(`${studio.url}api/${action}`, { method: "POST" })).status, 200);
        assert.equal(/visibility:\s*hidden/.test(await readFile(entry, "utf8")), hidden);
      }
      await page.reload(); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      await page.select("#layerPicker", id);
      assert.equal(await page.$eval('[data-layer-property="visibility"]', el => (el as HTMLSelectElement).value), "hidden");
      assert.equal(await readFile(join(dir, "bloco.html"), "utf8"), BLOCK);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("alinhamento de camada legada tem prévia, histórico e preserva CSS desconhecido", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-align-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = ENTRY.replace('<small>Folha', '<small style="future-property: fancy(1; 2); text-align: left !important; --custom: yes">Folha');
    await writeFile(entry, original); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 1000 }); page.setDefaultTimeout(5000); await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      await page.select('[data-layer-property="text-align"]', "center");
      const frame = page.frames().find(f => f.url().includes('/preview')); assert.ok(frame);
      assert.equal(await frame.$eval(`[data-ff-studio-layer="${id}"]`, el => getComputedStyle(el).textAlign), "center");
      assert.equal(await readFile(entry, "utf8"), original);
      const saved = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.locator("#layerApply").click(); assert.equal((await saved).status(), 200);
      const result = await readFile(entry, "utf8");
      assert.match(result, /future-property: fancy\(1; 2\)/); assert.match(result, /--custom: yes/); assert.match(result, /text-align: center !important/);
      for (const [action, expected] of [["undo", "left"], ["redo", "center"]] as const) {
        assert.equal((await fetch(`${studio.url}api/${action}`, { method: "POST" })).status, 200);
        assert.match(await readFile(entry, "utf8"), new RegExp(`text-align: ${expected} !important`));
      }
      await page.reload(); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      await page.select("#layerPicker", id);
      assert.equal(await page.$eval('[data-layer-property="text-align"]', el => (el as HTMLSelectElement).value), "center");
    } finally { await browser.close(); await studio.close(); }
  });
});

test("edição preserva literalmente CSS legado e declarações duplicadas", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-css-preserve-", async (dir) => {
    const entry = join(dir, "index.html");
    const css = "text-align: left; /* manter; comentário */ text-align: right !important; --x: 'a;b'; future: fn(1; 2); broken";
    const original = ENTRY.replace('<small>Folha', `<small style="${css}">Folha`);
    await writeFile(entry, original); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 1000 }); page.setDefaultTimeout(5000); await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id); await page.select('[data-layer-property="text-align"]', "center");
      const saved = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.locator("#layerApply").click(); assert.equal((await saved).status(), 200);
      const result = await readFile(entry, "utf8");
      assert.ok(result.includes(css), result);
      assert.match(result, /text-align: center !important/);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("formatação de texto por camada preserva vizinhos e suporta histórico e reabertura", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-format-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = ENTRY.replace('<small>Folha', '<small style="--custom: yes; font-style: normal !important">Folha');
    await writeFile(entry, original); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 1000 }); page.setDefaultTimeout(5000);
      await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      await page.select('[data-layer-property="font-style"]', "italic");
      await page.select('[data-layer-property="text-decoration-line"]', "underline line-through");
      assert.equal(await readFile(entry, "utf8"), original);
      const saved = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.locator("#layerApply").click(); assert.equal((await saved).status(), 200);
      const result = await readFile(entry, "utf8");
      assert.match(result, /font-style: italic !important/); assert.match(result, /text-decoration-line: underline line-through/);
      assert.match(result, /--custom: yes/); assert.ok(result.includes('<p><em>+</em> custo fixo</p>'));
      assert.equal((await fetch(`${studio.url}api/undo`, { method: "POST" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), original);
      assert.equal((await fetch(`${studio.url}api/redo`, { method: "POST" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), result);
      await page.reload(); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      await page.select("#layerPicker", id);
      assert.equal(await page.$eval('[data-layer-property="font-style"]', el => (el as HTMLSelectElement).value), "italic");
      assert.equal(await page.$eval('[data-layer-property="text-decoration-line"]', el => (el as HTMLSelectElement).value), "underline line-through");
    } finally { await browser.close(); await studio.close(); }
  });
});

test("espaçamento tipográfico de camada persiste no histórico e na reabertura", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-spacing-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = ENTRY.replace('<small>Folha', '<small style="--custom: yes">Folha');
    await writeFile(entry, original); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 1000 }); page.setDefaultTimeout(5000);
      await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      await page.$eval('[data-layer-property="line-height"]', el => { (el as HTMLInputElement).value = "-2"; el.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.click("#layerApply");
      await page.waitForFunction(() => document.querySelector("#layerDiagnostics")?.textContent?.includes("inválido"));
      assert.equal(await readFile(entry, "utf8"), original);
      for (const [property, value] of [["letter-spacing", "2"], ["line-height", "1.5"]] as const) {
        await page.$eval(`[data-layer-property="${property}"]`, (el, value) => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event("input", { bubbles: true })); }, value);
      }
      assert.equal(await readFile(entry, "utf8"), original);
      const saved = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.locator("#layerApply").click(); assert.equal((await saved).status(), 200);
      const result = await readFile(entry, "utf8");
      assert.match(result, /letter-spacing: 2px/); assert.match(result, /line-height: 1\.5/);
      assert.match(result, /--custom: yes/); assert.ok(result.includes('<p><em>+</em> custo fixo</p>'));
      assert.equal((await fetch(`${studio.url}api/undo`, { method: "POST" })).status, 200); assert.equal(await readFile(entry, "utf8"), original);
      assert.equal((await fetch(`${studio.url}api/redo`, { method: "POST" })).status, 200); assert.equal(await readFile(entry, "utf8"), result);
      await page.reload(); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      await page.select("#layerPicker", id);
      assert.equal(await page.$eval('[data-layer-property="letter-spacing"]', el => (el as HTMLInputElement).value), "2px");
      assert.equal(await page.$eval('[data-layer-property="line-height"]', el => (el as HTMLInputElement).value), "1.5");
    } finally { await browser.close(); await studio.close(); }
  });
});


test("fixar posição persiste, desfaz e reabre sem alterar HTML legado", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-lock-persist-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, ENTRY); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(e => e.textContent === "folha"));
      const id = await page.$$eval("#layerPicker option", options => (options.find(e => e.textContent === "folha") as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      await page.waitForFunction(() => !(document.querySelector("#layerPositionLock") as HTMLInputElement).disabled);
      const [saved] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST"), page.click("#layerPositionLock")]);
      assert.equal(saved.status(), 200);
      assert.equal(await readFile(entry, "utf8"), ENTRY.replace('data-exit="apagar dur=0.2"', 'data-exit="apagar dur=0.2" data-ff-position-locked="true"'));
      const post = (path: string) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal((await post("/api/undo")).status, 200); assert.equal(await readFile(entry, "utf8"), ENTRY);
      assert.equal((await post("/api/redo")).status, 200);
      await page.reload(); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(e => e.textContent === "folha"));
      await page.select("#layerPicker", id);
      assert.equal(await page.$eval("#layerPositionLock", e => (e as HTMLInputElement).checked), true);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("transformação de texto preserva CSS e HTML, histórico e reabertura", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-case-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = ENTRY.replace('<small>Folha', '<small style="--custom: yes; text-transform: lowercase !important">Folha');
    await writeFile(entry, original); await writeFile(join(dir, "bloco.html"), BLOCK);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 1000 }); page.setDefaultTimeout(5000);
      await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.includes("Folha de pagamento")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      await page.select('[data-layer-property="text-transform"]', "uppercase");
      assert.equal(await readFile(entry, "utf8"), original);
      const saved = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.locator("#layerApply").click(); assert.equal((await saved).status(), 200);
      const result = await readFile(entry, "utf8");
      assert.match(result, /text-transform: uppercase !important/); assert.match(result, /--custom: yes/);
      assert.ok(result.includes('<p><em>+</em> custo fixo</p>'));
      assert.equal((await fetch(`${studio.url}api/undo`, { method: "POST" })).status, 200); assert.equal(await readFile(entry, "utf8"), original);
      assert.equal((await fetch(`${studio.url}api/redo`, { method: "POST" })).status, 200); assert.equal(await readFile(entry, "utf8"), result);
      await page.reload(); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Folha de pagamento")));
      await page.select("#layerPicker", id);
      assert.equal(await page.$eval('[data-layer-property="text-transform"]', el => (el as HTMLSelectElement).value), "uppercase");
    } finally { await browser.close(); await studio.close(); }
  });
});

test("arrastar camada sob escala do pai preserva deslocamento visual e histórico", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-scaled-layer-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = `<!doctype html><style>body{margin:0}.parent{position:absolute;left:100px;top:300px;transform:scale(1.6,2);scale:1.25 .75;transform-origin:top left}.child{position:absolute;width:100px;height:80px;background:red}</style><main data-composition-id="c" data-width="1080" data-height="1920" data-fps="30" data-duration="5"><div class="parent"><div class="child" data-clip-id="child" data-start="0" data-duration="5"></div></div></main>`;
    await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.trim() === "— child"));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.trim() === "— child") as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      const frame = (await (await page.$("#player"))!.contentFrame())!;
      const before = await frame.$eval(".child", e => e.getBoundingClientRect().x);
      const overlay = (await (await page.$("#layerOverlay"))!.boundingBox())!;
      const x = overlay.x + 150 * overlay.width / 1080, y = overlay.y + 350 * overlay.height / 1920;
      const saved = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 20, y, {steps: 4}); await page.mouse.up(); assert.equal((await saved).status(), 200);
      const moved = await readFile(entry, "utf8");
      await frame.waitForFunction((x: number) => document.querySelector(".child")!.getBoundingClientRect().x > x, {}, before);
      const after = await frame.$eval(".child", e => e.getBoundingClientRect().x);
      assert.ok(Math.abs(after - before - 20 * 1080 / overlay.width) < 1, `${after - before}`);
      for (const [action, expected] of [["undo", original], ["redo", moved]] as const) { assert.equal((await fetch(`${studio.url}api/${action}`, {method:"POST"})).status, 200); assert.equal(await readFile(entry, "utf8"), expected); }
      await page.reload(); const reopened = (await (await page.waitForSelector("#player"))!.contentFrame())!; await reopened.waitForSelector(".child");
      assert.ok(Math.abs(await reopened.$eval(".child", e => e.getBoundingClientRect().x) - after) < 1);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("arraste recusa pai girado sem gravar projeto", {timeout: 45000}, async (t) => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-rotated-layer-", async dir => {
    const entry = join(dir, "index.html");
    const original = `<!doctype html><style>body{margin:0}.parent{position:absolute;left:100px;top:300px;transform:rotate(10deg)}.child{width:100px;height:80px;background:red}</style><main data-composition-id="c" data-width="1080" data-height="1920" data-fps="30" data-duration="5"><div class="parent"><div class="child" data-clip-id="child" data-start="0" data-duration="5"></div></div></main>`;
    await writeFile(entry, original); const studio = await startStudio({entry});
    const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox"], defaultViewport:{width:1600,height:1000}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.trim() === "— child"));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.trim() === "— child") as HTMLOptionElement).value); await page.select("#layerPicker", id);
      const frame = (await (await page.$("#player"))!.contentFrame())!;
      const rect = await frame.$eval(".child", e => { const r = e.getBoundingClientRect(); return {x:r.x + r.width / 2,y:r.y + r.height / 2}; });
      const overlay = (await (await page.$("#layerOverlay"))!.boundingBox())!;
      const x = overlay.x + rect.x * overlay.width / 1080, y = overlay.y + rect.y * overlay.height / 1920;
      await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+20,y); await page.mouse.up();
      await page.waitForFunction(() => document.querySelector("#layerDiagnostics")?.textContent?.includes("não preserva"));
      assert.equal(await readFile(entry,"utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("arraste recusa rotação animada sem gravar projeto", {timeout: 45000}, async (t) => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-rotated-layer-", async dir => {
    const entry = join(dir, "index.html");
    const original = `<!doctype html><style>body{margin:0}.parent{position:absolute;left:100px;top:300px;transform:none}.child{width:100px;height:80px;background:red;animation:turn 5s linear infinite}@keyframes turn{from{rotate:0deg}to{rotate:30deg}}</style><main data-composition-id="c" data-width="1080" data-height="1920" data-fps="30" data-duration="5"><div class="parent"><div class="child" data-clip-id="child" data-start="0" data-duration="5"></div></div></main>`;
    await writeFile(entry, original); const studio = await startStudio({entry});
    const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox"], defaultViewport:{width:1600,height:1000}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.trim() === "— child"));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.trim() === "— child") as HTMLOptionElement).value); await page.select("#layerPicker", id);
      const frame = (await (await page.$("#player"))!.contentFrame())!;
      const rect = await frame.$eval(".child", e => { const r = e.getBoundingClientRect(); return {x:r.x + r.width / 2,y:r.y + r.height / 2}; });
      const overlay = (await (await page.$("#layerOverlay"))!.boundingBox())!;
      const x = overlay.x + rect.x * overlay.width / 1080, y = overlay.y + rect.y * overlay.height / 1920;
      await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+20,y); await page.mouse.up();
      await page.waitForFunction(() => document.querySelector("#layerDiagnostics")?.textContent?.includes("não preserva"));
      assert.equal(await readFile(entry,"utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("Studio recusa ocultar camada em arquivo compartilhado", { timeout: 45_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-layer-shared-", async dir => {
    const entry = join(dir, "index.html");
    const block = join(dir, "bloco.html");
    await writeFile(entry, ENTRY); await writeFile(block, BLOCK);
    await link(block, join(dir, "alias.html"));
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setViewport({ width: 1600, height: 1000 });
      await page.goto(studio.url); await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(o => o.textContent?.includes("Apoio")));
      const id = await page.$$eval("#layerPicker option", opts => (opts.find(o => o.textContent?.includes("Apoio")) as HTMLOptionElement).value);
      await page.select("#layerPicker", id); await page.select('[data-layer-property="visibility"]', "hidden");
      const response = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.click("#layerApply");
      const result = await response; assert.equal(result.status(), 400);
      assert.equal((await result.json()).code, "E_LAYER_SHARED");
      assert.equal(await readFile(entry, "utf8"), ENTRY); assert.equal(await readFile(block, "utf8"), BLOCK);
      await page.reload(); assert.equal(await readFile(block, "utf8"), BLOCK);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("arrasto absoluto preserva transform animado", { timeout: 45_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-animated-drag-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, `<!doctype html><style>body{margin:0}main{transform:scale(.64);scale:1.25;transform-origin:0 0}.f{position:absolute;left:100px;top:800px;width:600px;height:240px;background:red;animation:move 5s linear infinite}@keyframes move{from{translate:0 0;scale:.9}to{translate:0 40px;scale:1}}</style><main data-composition-id="x" data-width="1080" data-height="1920" data-fps="30" data-duration="5"><div class="f" data-clip-id="fundo" data-start="0" data-duration="5"></div></main>`);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(8000); await page.goto(studio.url);
      await page.click("#layersButton");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some(e => e.textContent === "fundo"));
      const id = await page.$$eval("#layerPicker option", options => (options.find(e => e.textContent === "fundo") as HTMLOptionElement).value);
      await page.select("#layerPicker", id);
      const overlay = await (await page.$("#layerOverlay"))!.boundingBox(); assert.ok(overlay);
      const pending = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.mouse.move(overlay.x + 250 * overlay.width / 1080, overlay.y + 700 * overlay.height / 1920);
      await page.mouse.down(); await page.mouse.move(overlay.x + 250 * overlay.width / 1080 + 15, overlay.y + 700 * overlay.height / 1920 + 10, { steps: 4 }); await page.mouse.up();
      assert.ok((await pending).ok());
      const result = await readFile(entry, "utf8");
      assert.match(result, /style="[^"]*left:\s*[\d.]+px/); assert.match(result, /style="[^"]*top:\s*[\d.]+px/);
      assert.doesNotMatch(result, /style="[^"]*transform/);
      await page.waitForFunction(() => !document.getElementById("layerPanel")!.hasAttribute("aria-busy"));
      const frame = await (await page.$("#player"))!.contentFrame(); assert.ok(frame);
      const before = await frame.$eval(".f", el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width }; });
      const handle = await (await page.waitForSelector('[data-corner="se"]', { visible: true }))!.boundingBox(); assert.ok(handle);
      const resize = page.waitForResponse(r => r.url().endsWith("/api/layers") && r.request().method() === "POST");
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down(); await page.mouse.move(handle.x + handle.width / 2 + 20, handle.y + handle.height / 2 + 10, { steps: 4 }); await page.mouse.up();
      assert.ok((await resize).ok());
      await frame.waitForFunction(width => document.querySelector(".f")!.getBoundingClientRect().width > width + 5, {}, before.width);
      const after = await frame.$eval(".f", el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width }; });
      assert.ok(Math.abs(after.x - before.x) < 0.15 && Math.abs(after.y - before.y) < 0.15);
      assert.ok(Math.abs(after.width - before.width - 20 * 1080 / overlay.width) < 1);
    } finally { await browser.close(); await studio.close(); }
  });
});
