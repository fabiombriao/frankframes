// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import type { Page } from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { buildCaptionComposition, clipLinkGroups, resolveFfmpeg } from "@frankframes/producer";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

async function measurePreview(page: Page, url: string) {
  await page.goto(url);
  await page.waitForFunction(() => {
    const preview = (document.querySelector("#player") as HTMLIFrameElement)?.contentDocument;
    return preview?.querySelector("[data-ff-scrub]") && preview.querySelector(".w");
  });
  const frame = await (await page.waitForSelector("#player"))!.contentFrame();
  assert.ok(frame);
  return frame.evaluate(async () => {
    const clock = (window as unknown as { __ff: { ready: Promise<unknown>; seek(ms: number): Promise<unknown>; stopLive(): void } }).__ff;
    await clock.ready;
    clock.stopLive();
    const result = [];
    for (const index of [43, 44, 45, 46, 47]) {
      await clock.seek(index * 1000 / 30);
      const panels = Array.from(document.querySelectorAll("[data-portrait-stack] > [data-ff-media]"))
        .filter(element => getComputedStyle(element).visibility === "visible");
      const posture = panels.map(element => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const number = (name: string) => Math.round(Number(style.getPropertyValue(name)) * 1e6) / 1e6;
        return { top: rect.top, width: rect.width, height: rect.height, position: style.objectPosition,
          x: number("--ff-fx"), y: number("--ff-fy"), zoom: number("--ff-zoom") };
      }).sort((a, b) => a.top - b.top);
      const active = Array.from(document.querySelectorAll(".w"))
        .find(element => getComputedStyle(element).visibility === "visible" && getComputedStyle(element).color === "rgb(255, 212, 0)");
      result.push({ posture, word: active?.textContent?.trim() });
    }
    return result;
  });
}

test("EDT-121: divide podcast legado sem deslocar foco, legenda ou fala na emenda", { timeout: 180000 }, async t => {
  const project = process.env.FRANKFRAMES_PODCAST_LEGACY_PROJECT;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !project) {
    return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE=1 e FRANKFRAMES_PODCAST_LEGACY_PROJECT");
  }
  const dir = await tempDir(t, "ff-podcast-split-");
  const entry = join(dir, "index.html");
  const captionFile = join(dir, "legendas.html");
  await mkdir(join(dir, "assets"));
  await copyFile(join(project, "assets", "source.mp4"), join(dir, "assets", "source.mp4"));
  const legacy = await readFile(join(project, "index.html"), "utf8");
  assert.match(legacy, /<video id="rosto-superior"/);
  const source = legacy.replace("</main>", '<div data-clip-id="legendas" data-composition-src="legendas.html" data-start="0" data-duration="3" data-track="2"></div>\n</main>');
  const caption = buildCaptionComposition([{
    start: 1.3, end: 1.8, text: "Antes Depois", words: [
      { start: 1.3, end: 1.5, word: "Antes" }, { start: 1.5, end: 1.8, word: "Depois" },
    ],
  }], { width: 1080, height: 1920, fps: 30, style: "karaoke" });
  await writeFile(entry, source);
  await writeFile(captionFile, caption);
  const studio = await startStudio({ entry, rememberProject: false, audioCacheDir: join(dir, "audio"), proxyCacheDir: join(dir, "proxies") });
  const chrome = await resolveChrome();
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const revision = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
  const exportSample = async (name: string) => {
    const output = join(dir, name);
    const request = await post("/api/export", { output, preset: "draft", vram: true, strictVram: true, frameRange: { startFrame: 39, endFrame: 51 } });
    assert.equal(request.status, 202, await request.text());
    const deadline = Date.now() + 65000;
    for (;;) {
      const { job } = await (await fetch(new URL("/api/export", studio.url))).json() as { job: ExportJob };
      if (job.status === "done") {
        assert.deepEqual([job.result?.videoRoute, job.result?.frames, job.result?.hasAudio], ["cef-vulkan", 12, true]);
        return output;
      }
      assert.ok(Date.now() < deadline && (job.status === "queued" || job.status === "running"), JSON.stringify(job));
      await delay(150);
    }
  };
  try {
    const linked = await post("/api/clips/link", { ids: ["rosto-superior", "rosto-inferior"], groupId: "podcast", revision: await revision() });
    assert.equal(linked.status, 200, await linked.text());
    const linkedSource = await readFile(entry, "utf8");
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const previewBefore = await measurePreview(page, studio.url);
    assert.deepEqual(previewBefore.map(frame => frame.word), ["Antes", "Antes", "Depois", "Depois", "Depois"]);
    assert.ok(previewBefore.every(frame => frame.posture.length === 2 && frame.posture[0]?.top === 0 && frame.posture[1]?.top === 960),
      JSON.stringify(previewBefore));
    assert.notDeepEqual(previewBefore[0]?.posture, previewBefore.at(-1)?.posture);
    const reference = await exportSample("antes.mp4");

    const response = await post("/api/clips/rosto-superior/split", { at: 1.5, revision: await revision() });
    assert.equal(response.status, 200, await response.text());
    const edited = await readFile(entry, "utf8");
    const groups = [...clipLinkGroups(edited).values()];
    assert.equal(groups.length, 4);
    assert.equal(new Set(groups).size, 2);
    assert.equal(await readFile(captionFile, "utf8"), caption);
    assert.deepEqual(await measurePreview(page, studio.url), previewBefore);
    const candidate = await exportSample("depois.mp4");
    const audit = await compareA001Quality({ candidate, comparison: reference, sceneStarts: [0, 5, 6, 7] }, await resolveFfmpeg());
    t.diagnostic(JSON.stringify({ frames: audit.frames, scenes: audit.scenes, audio: audit.audio, readback: audit.videoReadbackBytes }));
    assert.equal(audit.frames, 12);
    assert.deepEqual(audit.scenes.map(scene => scene.minimumFrameDb), ["inf", "inf", "inf", "inf"]);
    assert.equal(audit.audio?.samePackets, true);
    assert.deepEqual(audit.audio?.candidate, audit.audio?.reference);

    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), linkedSource);
    assert.equal((await post("/api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), edited);
  } finally {
    await browser.close();
    await studio.close();
  }
});
