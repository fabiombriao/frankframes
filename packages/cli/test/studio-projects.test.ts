// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

const original = '<main data-composition-id="existente" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>';
function post(url: string, route: string, body: unknown, origin?: string): Promise<Response> {
  return fetch(new URL(route, url), {
    method: "POST", headers: { "content-type": "application/json", ...(origin && { origin }) }, body: JSON.stringify(body),
  });
}

type Project = { entry: string; url: string };
type Catalog = { current: string; recent: Array<{ entry: string; available: boolean }> };
const catalog = async (url: string) => await (await fetch(new URL("/api/projects", url))).json() as Catalog;

test("EDT-125: Projetos cria três proporções, abre sessões existentes e reencontra edição movida", { timeout: 55_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-studio-projects-", async dir => {
    const projectStoreDir = join(dir, "registry");
    const existing = join(dir, "Existente");
    await mkdir(existing);
    const entry = join(existing, "index.html");
    await writeFile(entry, original);
    let studio = await startStudio({ entry, projectStoreDir, rememberProject: true });
    const opened: Project[] = [];
    try {
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1500, height: 940 } });
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(12_000);
        await page.goto(studio.url);
        await page.click("#projectsButton");
        await page.waitForFunction(() => document.getElementById("projectRecentList")?.textContent?.includes("Atual"));
        const verticalFolder = join(dir, "Vídeo vertical");
        await page.type("#projectCreatePath", verticalFolder);
        await page.select("#projectFormat", "9:16");
        await page.click("#projectCreate");
        const link = await page.waitForSelector("#projectSessionLink:not([hidden])");
        const url = await link!.evaluate(anchor => (anchor as HTMLAnchorElement).href);
        const vertical = { url, entry: join(verticalFolder, "index.html") };
        opened.push(vertical);
        await page.goto(url);
        await page.waitForSelector("#insertTextButton:not([disabled])");
        const [inserted] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === "/api/clips" && response.request().method() === "POST"),
          page.click("#insertTextButton"),
        ]);
        assert.equal(inserted.status(), 200, await inserted.text());
        await page.waitForSelector(".clip-bar");
        assert.equal((await fetch(new URL("/preview", vertical.url))).status, 200);
        const layout = await (await fetch(new URL("/api/composition", vertical.url))).json() as { width: number; height: number; clips: unknown[] };
        assert.deepEqual([layout.width, layout.height, layout.clips.length], [1080, 1920, 1]);
      } finally { await browser.close(); }

      for (const [format, width, height] of [["16:9", 1920, 1080], ["1:1", 1080, 1080]] as const) {
        const path = join(dir, format.replace(":", "-"));
        const response = await post(studio.url, "/api/projects/create", { path, format });
        assert.equal(response.status, 201, await response.clone().text());
        const project = await response.json() as Project;
        opened.push(project);
        assert.equal(project.entry, join(path, "index.html"));
        const output = await (await fetch(new URL("/api/composition", project.url))).json() as { width: number; height: number; clips: unknown[] };
        assert.deepEqual([output.width, output.height, output.clips.length], [width, height, 0]);
        const reopened = await post(studio.url, "/api/projects/open", { path: project.entry });
        assert.deepEqual(await reopened.json(), project);
        assert.equal((await post(studio.url, "/api/projects/create", { path, format })).status, 409);
      }
      const forbidden = join(dir, "Origem externa");
      assert.equal((await post(studio.url, "/api/projects/create", { path: forbidden, format: "9:16" }, "https://example.invalid")).status, 403);
      await assert.rejects(stat(forbidden), { code: "ENOENT" });
      assert.equal(await readFile(entry, "utf8"), original);
      await studio.close();
      await assert.rejects(fetch(opened[0]!.url));

      const oldVertical = opened[0]!.entry;
      const moved = join(dir, "Vertical final");
      await rename(join(dir, "Vídeo vertical"), moved);
      studio = await startStudio({ entry, projectStoreDir });
      assert.ok((await catalog(studio.url)).recent.some(item => item.entry === oldVertical && !item.available));
      const response = await post(studio.url, "/api/projects/open", { path: moved });
      assert.equal(response.status, 200, await response.clone().text());
      const movedProject = await response.json() as Project;
      assert.ok((await catalog(studio.url)).recent.some(item => item.entry === movedProject.entry && item.available));
      assert.equal((await catalog(studio.url)).recent[0]?.entry, movedProject.entry);
      const undo = await post(movedProject.url, "/api/undo", {});
      assert.equal(undo.status, 200, await undo.clone().text());
      assert.equal((await undo.json() as { changed: boolean }).changed, true);
      assert.doesNotMatch(await readFile(movedProject.entry, "utf8"), /data-clip-id=/);
      assert.equal((await fetch(new URL("/preview", movedProject.url))).status, 200);
    } finally { await studio.close(); }
  });
});
