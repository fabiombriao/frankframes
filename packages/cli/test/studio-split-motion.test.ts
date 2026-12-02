// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("divisão de entrada e saída preserva prévia e histórico", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-split-motion-ui-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="v" data-start="0" data-duration="4" data-enter="surgir dur=1 curve=linear" data-exit="apagar dur=1 curve=linear" style="position:absolute;left:20px;top:20px;width:100px;height:100px;background:red">Texto</div></main>`;
    await writeFile(entry, source);
    let studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 800, height: 500 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const sample = async (cut?: number) => {
        await page.goto(new URL("/preview", studio.url).href);
        await page.waitForFunction(() => !!(window as any).__ff?.seek);
        const values: string[] = [];
        for (const ms of [200, 466, 500, 533, 900, 1466, 1500, 1533, 3200, 3466, 3500, 3533, 3800]) {
          values.push(await page.evaluate(async ({ ms, cut }) => {
            await (window as any).__ff.seek(ms);
            const id = cut !== undefined && ms >= cut ? "clip-1" : "v";
            return getComputedStyle(document.querySelector(`[data-clip-id="${id}"]`)!).opacity;
          }, { ms, cut }));
        }
        return values;
      };
      const before = await sample();
      assert.ok(Number(before[0]) < Number(before[4]), `entrada não animou: ${before}`);
      assert.ok(Number(before[12]) < Number(before[8]), `saída não animou: ${before}`);
      const post = (path: string) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      for (const at of [0.5, 1.5, 3.5]) {
        const response = await fetch(new URL("/api/clips/v/split", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ at }) });
        assert.equal(response.status, 200, await response.clone().text());
        const result = await response.json() as { id: string }; assert.equal(result.id, "clip-1");
        assert.deepEqual(await sample(at * 1000), before);
        const edited = await readFile(entry, "utf8");
        assert.equal((await post("/api/undo")).status, 200); assert.equal(await readFile(entry, "utf8"), source);
        assert.equal((await post("/api/redo")).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
        if (at !== 3.5) { assert.equal((await post("/api/undo")).status, 200); assert.equal(await readFile(entry, "utf8"), source); }
      }
      await studio.close(); studio = await startStudio({ entry });
      assert.deepEqual(await sample(3500), before);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("divisão de ênfase preserva escala na prévia e histórico", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-split-emphasis-ui-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="v" data-start="0" data-duration="4" data-emphasis="pulsar amount=1.2 repeat=2" style="position:absolute;left:20px;top:20px;width:100px;height:100px;background:red">Texto</div></main>`;
    await writeFile(entry, source);
    let studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const sample = async (split: boolean) => {
        await page.goto(new URL("/preview", studio.url).href); await page.waitForFunction(() => !!(window as any).__ff?.seek);
        const values: string[] = [];
        for (const ms of [200, 700, 1466, 1500, 1533, 2300, 3600]) values.push(await page.evaluate(async ({ ms, split }) => {
          await (window as any).__ff.seek(ms);
          const el = document.querySelector(`[data-clip-id="${split && ms >= 1500 ? "clip-1" : "v"}"]`)!;
          const style = getComputedStyle(el); return `${style.scale}|${style.transform}`;
        }, { ms, split }));
        return values;
      };
      const before = await sample(false); assert.ok(new Set(before).size > 1, `ênfase não animou: ${before}`);
      const cut = await fetch(new URL("/api/clips/v/split", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ at: 1.5 }) });
      assert.equal(cut.status, 200, await cut.clone().text()); assert.deepEqual(await sample(true), before);
      const edited = await readFile(entry, "utf8");
      const post = (path: string) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal((await post("/api/undo")).status, 200); assert.equal(await readFile(entry, "utf8"), source);
      assert.equal((await post("/api/redo")).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
      await studio.close(); studio = await startStudio({ entry }); assert.deepEqual(await sample(true), before);
    } finally { await browser.close(); await studio.close(); }
  });
});
