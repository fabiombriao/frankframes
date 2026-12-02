import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("fechar lacuna move vídeo e áudio vinculados e recusa operações inseguras", async t => {
  const dir = await tempDir(t, "ff-gap-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="p" data-start="0" data-duration="2"></div><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="5" data-duration="2" data-offset="1" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="5" data-duration="2" data-offset="1"></audio><div data-clip-id="later" data-start="v + 1" data-duration="1"></div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const info = async () => await (await fetch(studio.url + "api/composition")).json() as { revision: string; clips: { id: string; start: number }[] };
    const initial = await info();
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: "stale" })).status, 409);
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: initial.revision })).status, 200);
    const moved = await info();
    assert.deepEqual(moved.clips.map(c => c.start), [0, 2, 2, 5]);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    const crossing = source.replace('data-start="0" data-duration="2"', 'data-start="0" data-duration="6"');
    await writeFile(entry, crossing);
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: (await info()).revision })).status, 400);
    assert.equal(await readFile(entry, "utf8"), crossing);
    const partial = source.replace('data-start="5" data-duration="2" data-offset="1"></audio>', 'data-start="1" data-duration="1" data-offset="1"></audio>');
    await writeFile(entry, partial);
    assert.equal((await post("api/clips/close-gap", { clipId: "v", revision: (await info()).revision })).status, 400);
    assert.equal(await readFile(entry, "utf8"), partial);
  } finally { await studio.close(); }
});

import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("Studio fecha lacuna, preserva vínculos, desfaz, refaz e informa erro após reabrir", async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-gap-ui-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="p" data-start="0" data-duration="2"></div><video data-clip-id="v" data-ff-link-group="g" src="v.mp4" data-start="5" data-duration="2" data-offset="1" data-has-audio="false"></video><audio data-clip-id="a" data-ff-link-group="g" src="a.wav" data-start="5" data-duration="2" data-offset="1"></audio></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const v = '.clip-bar[data-clip-id="v"]';
    const select = async () => {
      await page.waitForSelector(v);
      await page.locator(v).click();
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#closeGapButton")!.disabled);
    };
    const click = async (button: string, endpoint: string, status = 200) => {
      await page.waitForFunction((id) => !document.querySelector<HTMLButtonElement>(id)!.disabled, {}, button);
      const response = page.waitForResponse(r => r.url().endsWith(endpoint));
      await page.click(button);
      assert.equal((await response).status(), status);
    };
    const positions = async () => {
      const data = await (await fetch(studio.url + "api/composition")).json() as { clips: { id: string; start: number; linkGroup?: string }[] };
      return data.clips.filter(c => c.id === "v" || c.id === "a").map(c => [c.id, c.start, c.linkGroup]);
    };
    await page.goto(studio.url);
    await select();
    await click("#closeGapButton", "/api/clips/close-gap");
    await page.waitForFunction(() => document.querySelector("#toolDiagnostics")?.textContent?.includes("Lacuna fechada"));
    assert.deepEqual(await positions(), [["v", 2, "g"], ["a", 2, "g"]]);
    const changed = await readFile(entry, "utf8");
    await click("#undoButton", "/api/undo");
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#redoButton")!.disabled);
    assert.equal(await readFile(entry, "utf8"), source);
    await click("#redoButton", "/api/redo");
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#undoButton")!.disabled);
    assert.equal(await readFile(entry, "utf8"), changed);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.clip-bar[title^="Vínculo:"]').length === 2);
    assert.deepEqual(await positions(), [["v", 2, "g"], ["a", 2, "g"]]);
    await select();
    await click("#closeGapButton", "/api/clips/close-gap", 400);
    await page.waitForFunction(() => document.querySelector("#toolDiagnostics")?.textContent?.includes("Não há lacuna livre"));
    assert.equal(await readFile(entry, "utf8"), changed);
  } finally { await browser.close(); await studio.close(); }
});
