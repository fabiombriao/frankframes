// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import type { RenderOptions, RenderResult } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportBatchResult, ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

const template = (id: string, marks = false) =>
  `<main data-composition-id="${id}" data-width="640" data-height="360" data-fps="30" data-duration="5"${marks ? " data-ff-frame-range='{\"in\":3,\"out\":6}'" : ""}></main>`;

async function writeResult(options: RenderOptions): Promise<RenderResult> {
  await mkdir(dirname(options.outPath), { recursive: true });
  await writeFile(options.outPath, options.entry);
  const frames = options.frameRange ? options.frameRange.endFrame - options.frameRange.startFrame : 150;
  return {
    outPath: options.outPath, frames, durationSeconds: frames / 30, codec: "av1", preset: "standard",
    hasAudio: false, warnings: [], hashes: new Map(), workDir: "", videoRoute: "cef-vulkan",
  };
}

const mockOptions = {
  resolveFfmpeg: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path" as const, warnings: [] }),
  guard: async () => {},
};

test("lote preserva origens, marcas e revisão e isola recusas e cancelamento", { timeout: 30_000 }, async () => {
  await withTempDir("ff-export-batch-", async dir => {
    const entry = join(dir, "index.html");
    const chapter = join(dir, "sequences", "parte", "index.html");
    const stale = join(dir, "stale.html");
    await mkdir(dirname(chapter), { recursive: true });
    await Promise.all([
      writeFile(entry, template("principal")),
      writeFile(chapter, template("parte", true)),
      writeFile(stale, template("stale")),
      writeFile(join(dir, "cancel.html"), template("cancel")),
      writeFile(join(dir, "manual.html"), "<h1>Manual</h1>"),
    ]);
    const release = Promise.withResolvers<void>();
    const calls: RenderOptions[] = [];
    const studio = await startStudio({ entry, exportOptions: {
      ...mockOptions,
      render: async options => { calls.push(options); if (options.entry === entry) await release.promise; return writeResult(options); },
    } });
    const post = (endpoint: string, body: unknown) => fetch(new URL(endpoint, studio.url), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const jobs = async () => (await (await fetch(new URL("/api/export", studio.url))).json() as { jobs: ExportJob[] }).jobs;
    try {
      const inventory = await (await fetch(new URL("/api/export/sequences", studio.url))).json() as {
        sequences: Array<{ id: string; revision: string; file?: string }>;
      };
      assert.deepEqual(inventory.sequences.map(item => item.id), ["index.html", "cancel.html", "sequences/parte/index.html", "stale.html"]);
      assert.ok(inventory.sequences.every(item => item.file === undefined));
      const revision = inventory.sequences.find(item => item.id === "sequences/parte/index.html")!.revision;
      const response = await post("/api/export/batch", { options: { targetVideoBitrate: 900_000 }, items: [
        { sequence: "index.html", output: "out/principal.mp4" },
        { sequence: "sequences/parte/index.html", revision, output: "out/parte.mp4", useSelection: true },
        { sequence: "index.html", output: "out/x/../principal.mp4" },
        { sequence: "../externa.html", output: "out/externa.mp4" },
        { sequence: "stale.html", output: "out/stale.mp4" },
        { sequence: "cancel.html", output: "out/cancel.mp4" },
        { sequence: "stale.html", revision: "revisão anterior", output: "out/velho.mp4" },
      ] });
      assert.equal(response.status, 202);
      const { results } = await response.json() as { results: ExportBatchResult[] };
      assert.deepEqual(results.map(result => "error" in result ? result.error.code : "aceito"), [
        "aceito", "aceito", "E_EXPORT_DESTINATION_RESERVED", "E_EXPORT_SEQUENCE", "aceito", "aceito", "E_EXPORT_STALE",
      ]);
      assert.deepEqual((await jobs()).map(job => job.status), ["running", "queued", "queued", "queued"]);
      const canceled = results[5]!;
      assert.ok("id" in canceled);
      assert.equal((await post("/api/export/cancel", { id: canceled.id })).status, 200);
      await writeFile(stale, template("mudou"));
      release.resolve();
      const deadline = Date.now() + 8000;
      while ((await jobs()).some(job => job.status === "running" || job.status === "queued")) {
        assert.ok(Date.now() < deadline, "fila ainda em execução");
        await setTimeout(25);
      }
      const complete = await jobs();
      assert.deepEqual(complete.map(job => job.status), ["done", "done", "failed", "canceled"]);
      assert.equal(complete[2]?.error?.code, "E_EXPORT_STALE");
      assert.deepEqual(calls.map(options => options.entry), [entry, chapter]);
      assert.deepEqual(calls[1]?.frameRange, { startFrame: 3, endFrame: 7 });
      assert.equal(calls[1]?.targetVideoBitrate, 900_000);
      assert.equal(calls[1]?.strictVram, true);
      assert.equal(await readFile(join(dir, "out/parte.mp4"), "utf8"), chapter);
    } finally { release.resolve(); await studio.close(); }
  });
});

test("diálogo seleciona sequências e marcas independentes e mostra a admissão do lote", { timeout: 60_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-batch-ui-", async dir => {
    const entry = join(dir, "index.html");
    const other = join(dir, "parte.html");
    await writeFile(entry, template("principal"));
    await writeFile(other, template("parte", true));
    const calls: RenderOptions[] = [];
    const studio = await startStudio({ entry, exportOptions: { ...mockOptions, render: async options => { calls.push(options); return writeResult(options); } } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector("#exportButton") as HTMLButtonElement).disabled);
      await page.click("#exportButton");
      await page.select("#exportKind", "batch");
      await page.waitForFunction(() => document.querySelectorAll(".export-batch-item").length === 2);
      const second = ".export-batch-item:nth-child(2)";
      await page.click(second + " input[type=checkbox]");
      await page.select(second + " select", "selection");
      await page.$eval(second + " input[type=text]", input => { (input as HTMLInputElement).value = "out/novo.mp4"; });
      await page.click("#exportStart");
      await page.waitForFunction(() => /2 trabalho/.test(document.querySelector("#exportBatchReport")?.textContent ?? ""));
      await page.waitForFunction(() => Array.from((document.querySelector("#exportQueue") as HTMLSelectElement).options).filter(option => option.text.includes("Concluído")).length === 2);
      assert.deepEqual(calls.map(options => options.entry), [entry, other]);
      assert.deepEqual(calls[1]?.frameRange, { startFrame: 3, endFrame: 7 });
      assert.equal(await readFile(join(dir, "out/novo.mp4"), "utf8"), other);
    } finally { await browser.close(); await studio.close(); }
  });
});
