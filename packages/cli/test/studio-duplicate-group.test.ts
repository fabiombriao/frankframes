// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { resolveFfmpeg } from "@frankframes/producer";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-117: editar a visibilidade da cópia sobreposta conserva o grupo original", { timeout: 180000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-group-studio-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><style>body{margin:0}.tile{position:absolute;top:40px;width:120px;height:120px}</style>
  <main data-composition-id="tiles" data-width="256" data-height="256" data-fps="12" data-duration="1">
    <div class="tile" data-clip-id="fundo" data-track="1" data-start="0" data-duration="0.5" style="left:30px;background:red"></div>
    <div class="tile" data-clip-id="frente" data-track="2" data-start="0" data-duration="0.5" style="left:70px;background:blue"></div>
  </main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const browser = await puppeteer.launch({
    executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1680, height: 980 },
  });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    page.setDefaultTimeout(15000);
    await page.goto(studio.url);
    const clickAndWait = async (button: string, path: string) => {
      const response = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === "POST");
      await page.locator(button).click();
      const result = await response;
      assert.equal(result.status(), 200, await result.text());
      return result.json();
    };
    const sample = async (time: number, foreground: string, expectedTop: string) => {
      const read = async () => {
        await page.waitForFunction(id => {
          const doc = (document.querySelector("#player") as HTMLIFrameElement)?.contentDocument;
          return doc?.querySelector("[data-ff-scrub]") && doc.querySelector(`[data-clip-id="${id}"]`);
        }, {}, foreground);
        const frame = await (await page.waitForSelector("#player"))!.contentFrame();
        assert.ok(frame);
        return frame.evaluate(async (time, foreground) => {
          const engine = (window as unknown as { __ff: { seek(ms: number): Promise<unknown>; stopLive(): void } }).__ff;
          engine.stopLive();
          await engine.seek(time);
          const el = document.querySelector(`[data-clip-id="${foreground}"]`)!;
          const { left, top } = el.getBoundingClientRect();
          const topClip = document.elementsFromPoint(left + 5, top + 5)
            .find(element => element.matches(".tile"))?.getAttribute("data-clip-id");
          return { topClip, visibility: getComputedStyle(el).visibility, color: getComputedStyle(el).backgroundColor };
        }, time, foreground);
      };
      let result: Awaited<ReturnType<typeof read>> | undefined;
      for (let attempt = 0; ; attempt++) {
        try { result = await read(); break; }
        catch (error) {
          // O preview recarrega o iframe durante a leitura; repetir é a ação correta, não esconder a falha.
          if (attempt >= 2 || !/Execution context was destroyed|navigat/i.test((error as Error).message)) throw error;
        }
      }
      assert.equal(result!.topClip, expectedTop);
      return result!;
    };
    const exportMaster = async (name: string) => {
      const output = join(dir, name);
      const response = await fetch(new URL("/api/export", studio.url), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ output, codec: "av1", preset: "draft", vram: true, strictVram: true }),
      });
      assert.equal(response.status, 202, await response.text());
      const deadline = Date.now() + 60000;
      for (;;) {
        const { job } = await (await fetch(new URL("/api/export", studio.url))).json() as { job: ExportJob };
        if (job.status === "done") {
          assert.deepEqual([job.result?.videoRoute, job.result?.frames], ["cef-vulkan", 12]);
          return output;
        }
        assert.ok(Date.now() < deadline && (job.status === "running" || job.status === "queued"), JSON.stringify(job));
        await delay(150);
      }
    };

    await page.waitForSelector('.clip-bar[data-clip-id="fundo"]');
    assert.deepEqual(await sample(250, "frente", "frente"), { topClip: "frente", visibility: "visible", color: "rgb(0, 0, 255)" });
    await page.click('.clip-bar[data-clip-id="fundo"]');
    await page.keyboard.down("Control");
    await page.click('.clip-bar[data-clip-id="frente"]');
    await page.keyboard.up("Control");
    await clickAndWait("#linkButton", "/api/clips/link");
    await page.waitForFunction(() => document.querySelector("#duplicateButton")?.textContent === "Duplicar grupo");
    const { ids } = await clickAndWait("#duplicateButton", "/api/clips/frente/duplicate") as { ids: [string, string] };
    const [back, front] = ids;
    await sample(750, front, front);
    const gpu = process.env.FRANKFRAMES_GPU_ACCEPTANCE === "1";
    const before = gpu ? await exportMaster("antes.mp4") : null;
    await page.locator(`.clip-bar[data-clip-id="${front}"]`).click();
    await page.locator("#layersButton").click();
    await page.waitForFunction(() => {
      const picker = document.querySelector("#layerPicker") as HTMLSelectElement;
      return picker?.selectedOptions[0]?.textContent?.includes("frente") || picker?.options.length > 0;
    });
    const layer = await page.$$eval("#layerPicker option", (nodes, owner) =>
      nodes.find(node => node.textContent?.includes(owner))?.getAttribute("value"), front);
    assert.ok(layer, await page.$eval("#layerPicker", el => el.textContent));
    await page.select("#layerPicker", layer);
    await page.locator('[data-layer-property="z-index"]').fill("0");
    await clickAndWait("#layerApply", "/api/layers");
    await page.waitForFunction(id => {
      const doc = (document.querySelector("#player") as HTMLIFrameElement)?.contentDocument;
      return (doc?.querySelector(`[data-clip-id="${id}"]`) as HTMLElement | null)?.style.zIndex === "0";
    }, {}, front);
    assert.equal((await sample(750, front, back)).visibility, "visible");
    assert.equal((await sample(250, "frente", "frente")).visibility, "visible");

    await page.select("#layerPicker", layer);
    await page.select('[data-layer-property="visibility"]', "hidden");
    await page.$eval("#player", element => {
      (element as HTMLIFrameElement).contentDocument!.documentElement.dataset.testBeforeHide = "true";
    });
    await clickAndWait("#layerApply", "/api/layers");
    await page.waitForFunction(id => {
      const doc = (document.querySelector("#player") as HTMLIFrameElement)?.contentDocument;
      return doc?.documentElement?.dataset.testBeforeHide !== "true" && doc?.querySelector("[data-ff-scrub]") &&
        doc.querySelector(`[data-clip-id="${id}"]`);
    }, {}, front);

    assert.equal((await sample(750, front, back)).visibility, "hidden");
    assert.deepEqual(await sample(250, "frente", "frente"), { topClip: "frente", visibility: "visible", color: "rgb(0, 0, 255)" });
    assert.match(await readFile(entry, "utf8"), new RegExp(`data-clip-id="${front}"[^>]*visibility: hidden`));
    await t.test("master CEF/Vulkan preserva os seis quadros originais", async gpuTest => {
      if (!before) return gpuTest.skip("defina FRANKFRAMES_GPU_ACCEPTANCE=1 com helper atualizado e GPU Vulkan");
      const after = await exportMaster("depois.mp4");
      const metrics = await compareA001Quality({ candidate: after, comparison: before, sceneStarts: [0, 6] }, await resolveFfmpeg());
      assert.equal(metrics.scenes[0]?.minimumFrameDb, "inf");
      assert.notEqual(metrics.scenes[1]?.minimumFrameDb, "inf");
    });
  } finally {
    await browser.close();
    await studio.close();
  }
});
