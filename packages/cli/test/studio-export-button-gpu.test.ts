// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import type { ExportJob } from "../src/studio-export.ts";

test("EDT-110: botão do Studio exporta vídeo em CEF/Vulkan estrito", { timeout: 180_000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !media) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE=1 e FRANKFRAMES_GPU_TEST_VIDEO");
  const chrome = await resolveChrome();
  const pair = await resolveFfmpeg();
  await withTempDir("ff-export-button-gpu-", async dir => {
    const entry = join(dir, "index.html");
    await copyFile(media, join(dir, "source.mp4"));
    const source = '<!doctype html><main data-composition-id="c" data-width="256" data-height="256" data-fps="12" data-duration="1"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="1" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><div data-clip-id="label" data-start="0" data-duration="1" style="position:absolute;left:40px;top:40px;background:#ffd400;color:#000">Teste</div></main>';
    await writeFile(entry, source);
    const progress: string[] = [];
    const studio = await startStudio({ entry, rememberProject: false, exportOptions: { render: options => renderComposition({
      ...options, workers: 1, onProgress: (stage, percent, message) => {
        if (message) progress.push(message);
        options.onProgress?.(stage, percent, message);
      },
    }) } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector("#exportButton") as HTMLButtonElement).disabled);
      await page.click("#exportButton");
      assert.equal(await page.$eval("#exportAcceleration", el => (el as HTMLSelectElement).value), "strict");
      await page.$eval("#exportOutput", el => { (el as HTMLInputElement).value = "botao.mp4"; });
      await page.waitForFunction(() => !(document.querySelector("#exportStart") as HTMLButtonElement).disabled, { timeout: 60_000 });
      const response = page.waitForResponse(r => r.url().endsWith("/api/export") && r.request().method() === "POST");
      await page.click("#exportStart");
      const started = await response;
      assert.equal(started.status(), 202, await started.text());
      const body = JSON.parse(started.request().postData()!);
      assert.equal(body.vram, true); assert.equal(body.strictVram, true);
      const { id } = await started.json() as { id: string };
      await page.waitForFunction(() => /exportad[oa]/i.test(document.querySelector("#exportMessage")?.textContent ?? ""), { timeout: 90_000 });
      assert.match(await page.$eval("#exportMessage", el => el.textContent ?? ""), /CEF e Vulkan em VRAM/);
      const { jobs } = await (await fetch(new URL("/api/export", studio.url))).json() as { jobs: ExportJob[] };
      const job = jobs.find(item => item.id === id); assert.ok(job);
      assert.equal(job.status, "done", JSON.stringify(job));
      assert.deepEqual([job.result?.videoRoute, job.result?.frames, job.result?.hasAudio], ["cef-vulkan", 12, true]);
      assert.ok(progress.some(message => /CEF em VRAM: 12 frames, .*0 software/.test(message)), JSON.stringify(progress));
      const streams = JSON.parse(execFileSync(pair.ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", join(dir, "botao.mp4")], { encoding: "utf8" })).streams;
      assert.ok(streams.some((stream: { codec_type: string }) => stream.codec_type === "video"));
      assert.ok(streams.some((stream: { codec_type: string }) => stream.codec_type === "audio"));
      assert.equal(await readFile(entry, "utf8"), source);
    } finally { await browser.close(); await studio.close(); }
  });
});
