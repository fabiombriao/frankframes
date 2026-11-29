import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { resolveFfmpeg } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("separar áudio no Chrome, desfazer, refazer e reabrir", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-extract-ui-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="3"><video data-clip-id="v" src="video.mkv" data-start="0" data-duration="2" data-offset="1"></video></main>';
    await writeFile(entry, original);
    execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=size=32x32:rate=10:duration=3", "-f", "lavfi", "-i", "sine=duration=3", "-c:v", "ffv1", "-c:a", "pcm_s16le", "-y", join(dir, "video.mkv")]);
    const originalMedia = await readFile(join(dir, "video.mkv"));
    let studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(10000);
      await page.evaluateOnNewDocument(() => {
        const originalFetch = window.fetch;
        window.fetch = async (...args) => {
          const response = await originalFetch(...args);
          if (String(args[0]) === "/api/history") {
            const text = response.text.bind(response);
            response.text = async () => {
              const value = await text();
              setTimeout(() => { document.documentElement.dataset.historyProcessed = "yes"; }, 0);
              return value;
            };
          }
          return response;
        };
      });
      let releaseHistory!: () => void;
      const historyGate = new Promise<void>(resolve => { releaseHistory = resolve; });
      let historyDelivered!: () => void;
      const historyDone = new Promise<void>(resolve => { historyDelivered = resolve; });
      await page.setRequestInterception(true);
      let interceptHistory = true;
      page.on("request", request => {
        if (!interceptHistory || !request.url().endsWith("/api/history")) { void request.continue(); return; }
        interceptHistory = false;
        void historyGate.then(async () => {
          await request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ canUndo: false, canRedo: false }) });
          historyDelivered();
        });
      });
      await page.goto(studio.url); await page.waitForSelector(".clip-bar"); await page.click(".clip-bar");
      await page.waitForFunction(() => !(document.querySelector("#extractAudioButton") as HTMLButtonElement).disabled);
      const response = page.waitForResponse(r => r.url().endsWith("/extract-audio"));
      await page.click("#extractAudioButton"); assert.equal((await response).status(), 200);
      await page.waitForFunction(() => !(document.querySelector("#undoButton") as HTMLButtonElement).disabled);
      const initialHistory = page.waitForResponse(r => r.url().endsWith("/api/history"));
      releaseHistory(); await historyDone; await initialHistory;
      await page.waitForFunction(() => document.documentElement.dataset.historyProcessed === "yes");
      assert.equal(await page.$eval("#undoButton", el => (el as HTMLButtonElement).disabled), false);
      const saved = await readFile(entry, "utf8"); assert.match(saved, /<audio /);
      await page.click("#undoButton"); await page.waitForFunction(() => !(document.querySelector("#redoButton") as HTMLButtonElement).disabled);
      assert.equal(await readFile(entry, "utf8"), original);
      await page.click("#redoButton"); await page.waitForFunction(() => !(document.querySelector("#undoButton") as HTMLButtonElement).disabled);
      assert.equal(await readFile(entry, "utf8"), saved);
      assert.deepEqual(await readFile(join(dir, "video.mkv")), originalMedia);
      await studio.close(); studio = await startStudio({ entry }); await page.goto(studio.url);
      await page.waitForFunction(() => document.querySelectorAll(".clip-bar").length === 2);
      assert.equal(await readFile(entry, "utf8"), saved);
    } finally { await browser.close(); await studio.close(); }
  });
});
