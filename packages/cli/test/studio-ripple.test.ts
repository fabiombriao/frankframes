// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { loadComposition } from "@frankframes/contract";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-122: ripple fecha a seleção, acompanha vínculos e respeita faixas bloqueadas", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-ripple-studio-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="ripple" data-width="640" data-height="360" data-fps="30" data-duration="9">
    <video data-clip-id="v1" data-track="1" src="v.mp4" data-start="0" data-duration="1" data-offset="1" data-has-audio="false" data-ff-link-group="g1"></video>
    <audio data-clip-id="a1" data-track="1" src="a.wav" data-start="0" data-duration="1" data-offset="1" data-ff-link-group="g1"></audio>
    <video data-clip-id="v2" data-track="1" src="v.mp4" data-start="v1" data-duration="2" data-offset="2" data-has-audio="false" data-ff-link-group="g2"></video>
    <audio data-clip-id="a2" data-track="1" src="a.wav" data-start="a1" data-duration="2" data-offset="2" data-ff-link-group="g2"></audio>
    <video data-clip-id="v3" data-track="1" src="v.mp4" data-start="v2" data-duration="1" data-offset="4" data-has-audio="false"></video>
    <div data-clip-id="outro" data-track="1" data-start="1.5" data-duration="6">Permanece</div>
  </main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 920 } });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const revision = async () => (await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string }).revision;
  const setLock = async (kind: string, locked: boolean) => {
    const response = await post("/api/tracks/lock", { kind, track: 1, locked, revision: await revision() });
    assert.equal(response.status, 200, await response.text());
  };
  const timing = async () => loadComposition(await readFile(entry, "utf8")).clips.map(clip => [clip.id, clip.start, clip.end, clip.offset]);
  try {
    await setLock("text", true);
    await setLock("audio", true);
    const locked = await readFile(entry, "utf8");
    const blocked = await post("/api/clips/delete-ripple", { ids: ["v1"], revision: await revision() });
    assert.equal(blocked.status, 409, await blocked.clone().text());
    assert.equal((await blocked.json() as { code: string }).code, "E_TRACK_LOCKED");
    assert.equal(await readFile(entry, "utf8"), locked);
    await setLock("audio", false);

    const before = await readFile(entry, "utf8");
    const initial = await timing();
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="v1"]');
    await page.click('.clip-bar[data-clip-id="v1"]');
    const rippled = page.waitForResponse(response => response.url().endsWith("/api/clips/delete-ripple"));
    await page.click("#deleteRippleButton");
    const result = await rippled;
    assert.equal(result.status(), 200, await result.text());
    assert.deepEqual(await timing(), [
      ["v2", 0, 2, 2], ["a2", 0, 2, 2], ["v3", 2, 3, 4], ["outro", 1.5, 7.5, 0],
    ]);
    const after = await readFile(entry, "utf8");
    assert.ok(after.includes('<div data-clip-id="outro" data-track="1" data-start="1.5" data-duration="6">Permanece</div>'));
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), before);
    assert.deepEqual(await timing(), initial);
    assert.equal((await post("/api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), after);

    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal((await post("/api/clips/delete-batch", { ids: ["v1", "a1"], revision: await revision() })).status, 200);
    assert.deepEqual(await timing(), initial.filter(clip => clip[0] !== "v1" && clip[0] !== "a1"));
  } finally {
    await browser.close();
    await studio.close();
  }
});

test("EDT-122: ripple fecha intervalos separados e segue o vínculo em uma faixa não selecionada", async t => {
  const dir = await tempDir(t, "ff-ripple-intervals-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="intervals" data-duration="10">
    <div data-clip-id="one" data-start="1" data-duration="1" data-track="2">Um</div>
    <div data-clip-id="middle" data-start="2.5" data-duration="1" data-track="2">Meio</div>
    <div data-clip-id="two" data-start="4" data-duration="1" data-track="2">Dois</div>
    <div data-clip-id="tail" data-start="5" data-duration="1" data-track="2" data-ff-link-group="pair">Final</div>
    <audio data-clip-id="voice" data-start="5" data-duration="1" data-offset="3" data-track="1" src="voz.wav" data-ff-link-group="pair"></audio>
    <audio data-clip-id="theme" data-start="7" data-duration="1" data-track="1" src="musica.wav"></audio>
  </main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const { revision } = await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string };
    const result = await post("/api/clips/delete-ripple", { ids: ["one", "two"], revision });
    assert.equal(result.status, 200, await result.text());
    const after = loadComposition(await readFile(entry, "utf8"));
    assert.deepEqual(after.clips.map(clip => [clip.id, clip.start, clip.end, clip.offset]), [
      ["middle", 1.5, 2.5, 0], ["tail", 3, 4, 0], ["voice", 3, 4, 3], ["theme", 7, 8, 0],
    ]);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
  } finally { await studio.close(); }
});
