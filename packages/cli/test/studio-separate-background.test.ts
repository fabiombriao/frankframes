import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("separação de fundo valida revisão, recusa CSS incompatível e desfaz", async (t) => {
  const dir = await tempDir(t, "ff-separate-api-");
  const entry = join(dir, "index.html");
  const original = '<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="card" data-start="0" data-duration="5" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255;color:#fff">Olá</div></main>';
  await writeFile(entry, original);
  const studio = await startStudio({ entry });
  const post = (path: string, body: object) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const payload = await (await fetch(new URL("/api/layers", studio.url))).json() as { layers: Array<{ id: string; clipId: string; revision: string }> };
    const layer = payload.layers.find((item) => item.clipId === "card"); assert.ok(layer);
    assert.equal((await post("/api/layers/separate-background", { id: layer.id, revision: "antiga" })).status, 409);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal((await post("/api/layers/separate-background", { id: layer.id, revision: layer.revision })).status, 200);
    assert.match(await readFile(entry, "utf8"), /data-ff-background/);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
    const unsupported = original.replace("</main>", "</main><style>.x{color:red}</style>");
    await writeFile(entry, unsupported);
    const updated = await (await fetch(new URL("/api/layers", studio.url))).json() as typeof payload;
    const current = updated.layers.find((item) => item.clipId === "card"); assert.ok(current);
    const denied = await post("/api/layers/separate-background", { id: current.id, revision: current.revision });
    assert.equal(denied.status, 400);
    assert.equal((await denied.json() as { code: string }).code, "E_BACKGROUND_UNSUPPORTED");
    assert.equal(await readFile(entry, "utf8"), unsupported);
  } finally { await studio.close(); }
});

test("Studio separa fundo simples e permite desfazer", { timeout: 30_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-separate-ui-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><html><head></head><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="card" data-start="0" data-duration="5" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255;color:#fff">Olá</div></main></body></html>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage();
    await page.goto(studio.url);
    await page.click("#layersButton");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("#layerPicker option")).some((e) => e.textContent?.includes("card")));
    const id = await page.$$eval("#layerPicker option", (items) => (items.find((e) => e.textContent?.includes("card")) as HTMLOptionElement).value);
    await page.select("#layerPicker", id);
    const response = page.waitForResponse((r) => r.url().endsWith("/api/layers/separate-background"));
    await page.click("#layerSeparateBackground");
    assert.equal((await response).status(), 200);
    await page.waitForFunction(() => (document.querySelector("#layerPicker") as HTMLSelectElement).selectedOptions[0]?.textContent?.includes("div"));
    assert.match(await readFile(entry, "utf8"), /data-ff-background/);
    await page.waitForSelector("#undoButton:not([disabled])");
    const undo = page.waitForResponse((r) => r.url().endsWith("/api/undo"));
    await page.click("#undoButton");
    assert.equal((await undo).status(), 200);
    assert.equal(await readFile(entry, "utf8"), source);
  } finally { await browser.close(); await studio.close(); }
});
