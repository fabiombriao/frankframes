import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const html = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div><div data-clip-id="b" data-start="a" data-duration="1">B</div></main>';
const label = 'A & "<nome>"';
test("EDT-125: temporário remanescente não bloqueia edição nem é sobrescrito", async () => {
  await withTempDir("ff-recovery-", async (dir) => {
    const entry = join(dir, "index.html");
    const leftover = join(dir, `.index.html.${process.pid}.1.tmp`);
    await writeFile(entry, html); await writeFile(leftover, "dados preservados");
    let studio = await startStudio({ entry });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const info = await (await fetch(new URL("/api/composition", studio.url))).json() as any;
      assert.equal((await post("/api/clips/a", { attributes: { "data-ff-label": label }, revision: info.revision })).status, 200);
      const saved = await readFile(entry, "utf8");
      assert.equal((await post("/api/undo", {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), html);
      assert.equal((await post("/api/redo", {})).status, 200);
      await studio.close(); studio = await startStudio({ entry });
      assert.equal(await readFile(entry, "utf8"), saved);
      assert.equal(await readFile(leftover, "utf8"), "dados preservados");
    } finally { await studio.close(); }
  });
});
test("EDT-117: servidor preserva referências, histórico, reabertura e conflito", async () => {
  await withTempDir("ff-label-", async (dir) => {
    const entry = join(dir, "index.html"); await writeFile(entry, html);
    let studio = await startStudio({ entry });
    const get = async () => (await fetch(new URL("/api/composition", studio.url))).json() as Promise<any>;
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
    try {
      let info = await get(); assert.equal(info.clips[0].label, null);
      assert.equal((await post("/api/clips/a", {attributes:{"data-ff-label":label}, revision:info.revision})).status, 200);
      const saved = await readFile(entry, "utf8"); assert.match(saved, /data-ff-label="A &amp; &quot;<nome>&quot;"/); assert.match(saved, /data-start="a"/);
      assert.equal((await get()).clips[0].label, label);
      assert.equal((await post("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), html);
      assert.equal((await post("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), saved);
      await studio.close(); studio = await startStudio({entry}); info = await get(); assert.equal(info.clips[0].label, label);
      assert.equal((await post("/api/clips/a", {attributes:{"data-ff-label":null}, revision:info.revision})).status, 200);
      assert.equal(await readFile(entry, "utf8"), html);
      info = await get();
      await writeFile(entry, saved + "<!-- externo -->");
      assert.equal((await post("/api/clips/a", {attributes:{"data-ff-label":"novo"}, revision:info.revision})).status, 409);
      assert.equal(await readFile(entry, "utf8"), saved + "<!-- externo -->");
    } finally { await studio.close(); }
  });
});
test("EDT-117: inspetor e timeline mostram nome como texto", {timeout:45000}, async (t) => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-label-ui-", async (dir) => {
    const entry = join(dir, "index.html"); await writeFile(entry, html); const studio = await startStudio({entry});
    const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox", "--disable-gpu"], defaultViewport:{width:1600,height:900}});
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(10000); await page.goto(studio.url); await page.waitForSelector('.clip-bar');
      await page.click('.clip-bar'); await page.type('#fieldLabel', label); await page.click('#applyButton');
      await page.waitForFunction((value) => Array.from(document.querySelectorAll('.clip-bar')).some((e) => e.textContent?.includes(value)), {}, label);
      await page.reload(); await page.waitForFunction((value) => Array.from(document.querySelectorAll('.clip-bar')).some((e) => e.textContent?.includes(value)), {}, label);
      assert.equal(await page.$$('nome').then((x) => x.length), 0);
    } finally { await browser.close(); await studio.close(); }
  });
});
