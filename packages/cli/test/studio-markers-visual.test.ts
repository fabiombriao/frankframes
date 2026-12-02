import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition } from "../../producer/src/render.ts";
import { resolveFfmpeg } from "../../producer/src/ffmpeg.ts";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);
test("EDT-123: marcadores preservam preview e quadros renderizados com motion e transparência", { timeout: 300_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const ff = await resolveFfmpeg();
  await withTempDir("ff-marker-visual-", async (dir) => {
    const entry = join(dir, "index.html");
    await copyFile(new URL("fixtures/markers-visual.html", import.meta.url), entry);
    const original = await readFile(entry, "utf8");
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 160, height: 90 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const capture = async (name: string) => {
        await page.goto(new URL("/preview", studio.url).href);
        await page.waitForSelector("[data-ff-scrub]");
        const preview: string[] = [];
        const positions: number[] = [];
        for (const frame of [0, 4, 9]) {
          await page.$eval("[data-ff-scrub]", (el, value) => { const input = el as HTMLInputElement; input.value = String(value); input.dispatchEvent(new Event("input", { bubbles: true })); }, frame);
          positions.push(await page.$eval("#box", el => el.getBoundingClientRect().x));
          preview.push(Buffer.from(await (await page.$("#stage"))!.screenshot()).toString("base64"));
        }
        const result = await renderComposition({ entry, outPath: join(dir, `${name}.webm`), gpu: "software", workers: 1, ffmpeg: ff.ffmpeg, ffprobe: ff.ffprobe, codec: "vp9", preset: "draft", signal: AbortSignal.timeout(90_000) });
        assert.equal(result.frames, 10);
        const decoded = await run(ff.ffmpeg, ["-v", "error", "-i", result.outPath, "-f", "framemd5", "-"]);
        return { preview, positions, hashes: [...result.hashes], decoded: decoded.stdout };
      };
      const update = async (markers: number[]) => {
        const info = await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string };
        const response = await fetch(new URL("/api/composition", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ markers, revision: info.revision }) });
        assert.equal(response.status, 200);
      };
      const before = await capture("before");
      assert.ok(before.positions[0]! < before.positions[1]! && before.positions[1]! < before.positions[2]!, `motion temporal: ${before.positions}`);
      assert.equal(new Set(before.preview).size, 3);
      await update([0.4, 0.9]);
      assert.match(await readFile(entry, "utf8"), /data-ff-markers=/);
      assert.deepEqual(await capture("added"), before);
      await update([]);
      assert.equal(await readFile(entry, "utf8"), original);
      assert.deepEqual(await capture("removed"), before);
    } finally { await browser.close(); await studio.close(); }
  });
});
