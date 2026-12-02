import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { compileComposition } from "../../producer/src/compile.ts";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const html = `<!doctype html><html><body><div data-composition-id="main" data-width="160" data-height="90" data-fps="10" data-duration="2"><div id="box" data-clip-id="a" data-start="0" data-duration="2" data-enter="surgir dur=0.6" style="width:40px;height:40px;background:red"></div></div></body></html>`;
test("âncora de motion pelo inspetor persiste e chega ao preview e compilador", { timeout: 180000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-motion-anchor-", async dir => {
    const entry = join(dir, "index.html"); await writeFile(entry, html);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      const value = await page.evaluate(async () => {
        const moduleUrl = "/motion.js"; const { renderMotionSection } = await import(moduleUrl);
        const presets = await (await fetch("/api/motion/presets")).json();
        const composition = await (await fetch("/api/composition")).json();
        const container = document.createElement("div"); document.body.append(container);
        let result: unknown = null;
        renderMotionSection(container, composition.clips.find((c: { id: string }) => c.id === "a"), presets, (change: unknown) => { result = change; });
        const input = Array.from(container.querySelectorAll("label")).find(el => el.textContent?.includes("Início"))?.querySelector("input");
        if (!input) throw new Error("campo Início ausente");
        input.value = "0.5"; input.dispatchEvent(new Event("change", { bubbles: true }));
        return result;
      });
      assert.deepEqual(value, { attribute: "data-enter", value: "surgir dur=0.6 at=0.5" });
      assert.equal((await post("/api/clips/a", { attributes: { "data-enter": (value as { value: string }).value } })).status, 200);
      const saved = await readFile(entry, "utf8");
      const bad = await post("/api/clips/a", { attributes: { "data-enter": "surgir dur=0.6 at=inválido" } });
      assert.equal(bad.status, 400); assert.equal(await readFile(entry, "utf8"), saved);
      const preview = await (await fetch(new URL("/preview", studio.url))).text();
      const compiled = await compileComposition({ entryHtml: saved, entryDir: dir });
      assert.equal(compiled.composition.ok, true);
      const spec = (s: string) => s.match(/data-ff-motion="([^"]+)"/)?.[1];
      assert.ok(spec(preview)); assert.equal(spec(preview), spec(compiled.html));
      await page.goto(new URL("/preview", studio.url).href);
      await page.waitForSelector("[data-ff-scrub]");
      const opacity: number[] = [];
      for (const frame of [0, 8, 15]) {
        await page.$eval("[data-ff-scrub]", (el, n) => { const input = el as HTMLInputElement; input.value = String(n); input.dispatchEvent(new Event("input", { bubbles: true })); }, frame);
        opacity.push(await page.$eval("#box", el => Number(getComputedStyle(el).opacity)));
      }
      assert.ok(opacity[0]! < opacity[1]! && opacity[1]! < opacity[2]!, String(opacity));
      assert.equal((await post("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), html);
      assert.equal((await post("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), saved);
    } finally { await browser.close(); await studio.close(); }
    const reopened = await startStudio({ entry });
    try { const c = await (await fetch(new URL("/api/composition", reopened.url))).json() as { clips: Array<{id:string; motion: {enter: {params: {at:string}}}}> }; assert.equal(c.clips.find(x => x.id === "a")?.motion.enter.params.at, "0.5"); } finally { await reopened.close(); }
  });
});
