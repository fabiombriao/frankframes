// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import type { Frame, Page } from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { resolveFfmpeg } from "@frankframes/producer";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import type { ExportJob } from "../src/studio-export.ts";

async function cardAtTen(frame: Frame) {
  return frame.evaluate(async () => {
    const engine = (window as unknown as { __ff: { seek(ms: number): Promise<unknown>; stopLive(): void } }).__ff;
    engine.stopLive();
    await document.fonts.ready;
    await engine.seek(10000);
    const card = document.querySelector('[data-clip-id="folha"]')!;
    const fundo = card.querySelector(".folha-fundo,[data-ff-background]")!;
    const title = card.querySelector("small")!;
    const plus = card.querySelector("em")!;
    const cost = card.querySelector("p")!;
    const text = document.createRange();
    text.selectNodeContents(Array.from(cost.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!);
    const box = (element: Element | Range) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height].map(value => Math.round(value * 1000) / 1000);
    };
    const timing = [card.getAttribute("data-ff-start"), card.getAttribute("data-ff-end"), card.getAttribute("data-enter"), card.getAttribute("data-exit")];
    return { background: box(fundo), title: box(title), plus: box(plus), cost: box(text), timing,
      neighborFonts: [getComputedStyle(plus).fontSize, getComputedStyle(cost).fontSize],
      font: getComputedStyle(title).fontSize, color: getComputedStyle(fundo).backgroundColor, opacity: getComputedStyle(fundo).opacity };
  });
}

for (const variant of ["pré-separado", "agrupado reconstruído"]) test(`EDT-116: Vídeo 3 ${variant} edita fundo e título aos 10 s e exporta a edição reaberta`, { timeout: 180000 }, async t => {
  const legacy = process.env.FRANKFRAMES_FOLHA_LEGACY_HTML;
  const project = process.env.FRANKFRAMES_FOLHA_MEDIA_DIR;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !legacy || !project) {
    return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE, FRANKFRAMES_FOLHA_LEGACY_HTML e FRANKFRAMES_FOLHA_MEDIA_DIR");
  }
  const chrome = await resolveChrome();
  const pair = await resolveFfmpeg();
  await withTempDir("ff-folha-video3-", async dir => {
    const entry = join(dir, "index.html");
    await copyFile(legacy, entry);
    if (variant === "agrupado reconstruído") {
      const input = await readFile(entry, "utf8");
      const reconstructed = input.replace('class="panel folha-cartao"', 'class="panel cost"')
        .replace(/\s*<div class="panel cost folha-fundo"[^>]*><\/div>/, "")
        .replace('<div class="folha-textos" data-clip-id="folha-textos">', "")
        .replace("custo fixo</p></div>", "custo fixo</p>");
      assert.notEqual(reconstructed, input);
      assert.ok(!reconstructed.includes('class="panel cost folha-fundo"'));
      await writeFile(entry, reconstructed);
    }
    let original = await readFile(entry, "utf8");
    await mkdir(join(dir, "assets"));
    await mkdir(join(dir, "compositions"));
    for (const name of ["fala.mp4", "swoosh.wav", "LeagueSpartan.ttf", "OpenSans.ttf", "Briao-logo-fundo-azul.png"]) {
      await copyFile(join(project, "assets", name), join(dir, "assets", name));
    }
    await copyFile(join(project, "compositions", "legendas.html"), join(dir, "compositions", "legendas.html"));
    const start = () => startStudio({ entry, rememberProject: false, proxyCacheDir: join(dir, "proxies"), audioCacheDir: join(dir, "audio") });
    let studio = await start();
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const proxy = async () => {
      const response = await post("/api/library/proxy", { src: "assets/fala.mp4", enabled: true });
      assert.equal(response.status, 200, await response.text());
    };
    const exportSample = async (name: string, startFrame = 300) => {
      const output = join(dir, name);
      const response = await post("/api/export", { output, preset: "draft", strictVram: true, vram: true, frameRange: { startFrame, endFrame: startFrame + 6 } });
      assert.equal(response.status, 202, await response.text());
      const deadline = Date.now() + 40000;
      for (;;) {
        const { job } = await (await fetch(new URL("/api/export", studio.url))).json() as { job: ExportJob };
        if (job.status === "done") {
          assert.deepEqual([job.result?.videoRoute, job.result?.frames, job.result?.hasAudio], ["cef-vulkan", 6, true]);
          return output;
        }
        assert.ok(Date.now() < deadline && (job.status === "running" || job.status === "queued"), JSON.stringify(job));
        await delay(100);
      }
    };
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 980 } });
    const frameFor = async (page: Page) => {
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector(".folha-fundo[data-ff-studio-layer],[data-ff-background][data-ff-studio-layer]");
      await frame.waitForSelector("[data-ff-scrub]");
      return frame;
    };
    try {
      const reference = await exportSample("antes.mp4");
      if (variant === "agrupado reconstruído") {
        const entryReference = await exportSample("entrada-antes.mp4", 287);
        const exitReference = await exportSample("saida-antes.mp4", 337);
        const payload = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; revision: string }> };
        const card = payload.layers.find(layer => layer.clipId === "folha"); assert.ok(card);
        const separated = await post("/api/layers/separate-background", { id: card.id, revision: card.revision });
        assert.equal(separated.status, 200, await separated.text());
        original = await readFile(entry, "utf8"); assert.match(original, /data-ff-background/);
        const converted = await exportSample("separado.mp4");
        const preserved = await compareA001Quality({ candidate: converted, comparison: reference, sceneStarts: [0] }, pair);
        assert.equal(preserved.frames, 6); assert.equal(preserved.audio?.samePackets, true);
        assert.deepEqual(preserved.scenes.map(scene => scene.minimumFrameDb), ["inf"]);
        for (const [name, start, before] of [["entrada", 287, entryReference], ["saida", 337, exitReference]] as const) {
          const after = await exportSample(`${name}-separado.mp4`, start);
          const motion = await compareA001Quality({ candidate: after, comparison: before, sceneStarts: [0] }, pair);
          assert.equal(motion.frames, 6); assert.equal(motion.audio?.samePackets, true);
          assert.deepEqual(motion.scenes.map(scene => scene.minimumFrameDb), ["inf"], name);
        }
      }
      await proxy();
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      page.setDefaultTimeout(15000);
      await page.goto(studio.url);
      const initial = await cardAtTen(await frameFor(page));
      await page.locator('[aria-label="Camadas de folha"]').click();
      const bars = '.layer-bar[data-owner-id="folha"]';
      await page.waitForSelector(bars);
      const labels = await page.$$eval(bars, elements => elements.map(element => element.textContent?.trim().toLowerCase()));
      for (const label of ["fundo", "folha de pagamento", "+", "custo fixo"]) assert.ok(labels.includes(label), JSON.stringify(labels));
      const openLayer = async (label: string) => {
        const [layer] = await page.$$(bars + `[aria-label="Selecionar camada ${label}"]`);
        assert.ok(layer, label);
        await layer.click();
        await page.waitForFunction(label => (document.querySelector("#layerPicker") as HTMLSelectElement).selectedOptions[0]?.textContent?.endsWith(label) &&
          !(document.querySelector("#layerPositionLock") as HTMLInputElement).disabled && !document.querySelector("#layerPanel")?.hasAttribute("aria-busy"), {}, label);
      };
      await openLayer("Fundo");
      await page.$eval("#player", player => {
        const host = window as Window & { layerLoads?: number };
        host.layerLoads = 0;
        player.addEventListener("load", () => { host.layerLoads!++; });
      });
      const mutate = async (label: string, action: () => Promise<void>, path = "/api/layers") => {
        const old = await page.evaluate(() => (window as Window & { layerLoads?: number }).layerLoads);
        const [response] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === "POST"),
          action(),
        ]).catch(async error => {
          const diagnosis = await page.evaluate(() => ({
            selection: document.querySelector<HTMLSelectElement>("#layerPicker")?.selectedOptions[0]?.textContent,
            layer: document.querySelector("#layerDiagnostics")?.textContent,
          }));
          throw new Error(label + ": " + JSON.stringify(diagnosis), { cause: error });
        });
        assert.equal(response.status(), 200, await response.text());
        await page.waitForFunction(count => ((window as Window & { layerLoads?: number }).layerLoads ?? 0) > (count ?? 0), {}, old);
        return cardAtTen(await frameFor(page));
      };
      const siblings = ({ title, plus, cost, timing }: typeof initial) => ({ title, plus, cost, timing });
      const drag = (label: string, x: number, y: number, dx: number, dy: number) => mutate(label, async () => {
        await page.mouse.move(x, y); await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up();
      });
      const overlay = await (await page.waitForSelector("#layerOverlay", { visible: true }))!.boundingBox();
      assert.ok(overlay);
      const scale = overlay.width / 1080;
      const [x, y, w] = initial.background;
      const point = { x: overlay.x + (x! + w! * 0.75) * scale, y: overlay.y + (y! + 19) * scale };
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, point), "layerOverlay");
      const moved = await drag("mover fundo", point.x, point.y, 13, 7);
      assert.ok(moved.background[0]! > x! + 5, JSON.stringify({ before: initial, after: moved }));
      assert.deepEqual(siblings(moved), siblings(initial));
      const handle = await (await page.waitForSelector('[data-corner="se"]', { visible: true }))!.boundingBox();
      assert.ok(handle);
      const resized = await drag("redimensionar fundo", handle.x + handle.width / 2, handle.y + handle.height / 2, 18, 9);
      assert.ok(resized.background[2]! > moved.background[2]! + 5);
      assert.deepEqual(siblings(resized), siblings(initial));
      const field = (property: string, value: string) => page.$eval(`[data-layer-property="${property}"]`, (node, next) => {
        (node as HTMLInputElement).value = next;
        node.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
      await field("background-color", "#648b24");
      await field("opacity", "0.5");
      const painted = await mutate("ajustar pintura", () => page.click("#layerApply"));
      assert.equal(painted.color, "rgb(100, 139, 36)");
      assert.equal(painted.opacity, "0.5");
      assert.deepEqual(siblings(painted), siblings(initial));
      await openLayer("Folha de pagamento");
      await field("font-size", "50");
      const final = await mutate("mudar fonte", () => page.click("#layerApply"));
      assert.equal(final.font, "50px");
      assert.deepEqual([final.background, final.neighborFonts, final.timing], [painted.background, painted.neighborFonts, painted.timing]);
      assert.deepEqual([final.plus.slice(2), final.cost.slice(2)], [painted.plus.slice(2), painted.cost.slice(2)]);
      const edited = await readFile(entry, "utf8");
      const history = (direction: "undo" | "redo") => mutate(direction, async () => {
        await (await frameFor(page)).evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
        await page.keyboard.down("Control");
        if (direction === "redo") await page.keyboard.down("Shift");
        try { await page.keyboard.press("z"); }
        finally { if (direction === "redo") await page.keyboard.up("Shift"); await page.keyboard.up("Control"); }
      }, `/api/${direction}`);
      for (let i = 0; i < 4; i++) await history("undo");
      assert.equal(await readFile(entry, "utf8"), original);
      for (let i = 0; i < 4; i++) await history("redo");
      assert.equal(await readFile(entry, "utf8"), edited);
      await page.close();
      await studio.close();
      studio = await start();
      await proxy();
      const reopened = await browser.newPage(); reopened.setDefaultTimeout(60_000);
      await reopened.goto(studio.url);
      assert.deepEqual(await cardAtTen(await frameFor(reopened)), final);
      const output = await exportSample("depois.mp4");
      const compared = await compareA001Quality({ candidate: output, comparison: reference, sceneStarts: [0] }, pair);
      assert.equal(compared.frames, 6);
      assert.equal(compared.audio?.samePackets, true);
      assert.notEqual(compared.psnrDb, "inf");
      t.diagnostic(JSON.stringify({ siblings: siblings(initial), backgroundBefore: initial.background, backgroundAfter: final.background,
        font: [initial.font, final.font], psnrDb: compared.psnrDb, sameAudio: compared.audio?.samePackets }));
    } finally { await browser.close(); await studio.close(); }
  });
});
