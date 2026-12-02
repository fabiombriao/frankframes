import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-123: intervalo em quadros, teclado, digitação e reabertura", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-range-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="24" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div></main>';
    await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame); await frame.waitForSelector("[data-ff-scrub]");
      const status = () => page.$eval("#rangeStatus", el => el.textContent);
      await page.keyboard.press("KeyI");
      await page.waitForFunction(() => document.querySelector("#rangeStatus")?.textContent?.includes("Entrada: 0"));
      await page.focus("#timecode"); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control");
      await page.keyboard.type("99:00:00:00"); await page.keyboard.press("Enter");
      await frame.waitForFunction(() => (document.querySelector('[data-ff-scrub]') as HTMLInputElement).value === '47');
      await page.click("#rangeOut");
      await page.waitForFunction(() => document.querySelector("#rangeStatus")?.textContent?.includes("Saída: 47"));
      assert.match((await status())!, /Entrada: 0 · Saída: 47/);
      assert.ok(await page.$(".range-band"));
      await page.focus("#timecode"); await page.keyboard.type("io");
      assert.match((await status())!, /Entrada: 0 · Saída: 47/);
      await page.click("#framePrev"); await page.keyboard.press("KeyI");
      await page.waitForFunction(() => document.querySelector("#rangeStatus")?.textContent?.includes("Entrada: 46"));
      await page.keyboard.down("Control"); await page.keyboard.press("KeyZ"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.querySelector("#rangeStatus")?.textContent?.includes("Entrada: 0"));
      await page.reload(); await page.waitForFunction(() => document.querySelector('#rangeStatus')?.textContent?.includes('Saída: 47'));
      await page.click("#rangeClear");
      await page.waitForFunction(() => document.querySelector("#rangeStatus")?.textContent?.includes("Entrada: —"));
    } finally { await browser.close(); await studio.close(); }
  });
});


test("atalhos rápidos preservam ambos os pontos e o histórico", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-range-queue-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="24" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.evaluateOnNewDocument(() => {
        const original = window.fetch;
        let held = false;
        window.fetch = async (...args) => {
          const response = await original(...args);
          if (!held && String(args[0]).includes('/api/composition') && args[1]?.method === 'POST') {
            held = true;
            (window as any).rangeResponseHeld = true;
            await new Promise<void>(resolve => { (window as any).releaseRangeResponse = resolve; });
          }
          return response;
        };
      });
      await page.goto(studio.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame); await frame.waitForSelector("[data-ff-scrub]");
      await page.keyboard.press("KeyI");
      await page.waitForFunction(() => (window as any).rangeResponseHeld);
      await page.keyboard.press("KeyO");
      await page.evaluate(() => (window as any).releaseRangeResponse());
      const expectRange = async (input: string, output: string) => page.waitForFunction((text) => document.querySelector('#rangeStatus')?.textContent?.includes(text), {}, `Entrada: ${input} · Saída: ${output}`);
      await expectRange('0', '0');
      const shortcut = async (key: 'KeyZ' | 'KeyY') => { await page.keyboard.down('Control'); await page.keyboard.press(key); await page.keyboard.up('Control'); };
      await shortcut('KeyZ'); await expectRange('0', '—');
      await shortcut('KeyZ'); await expectRange('—', '—');
      await shortcut('KeyY'); await expectRange('0', '—');
      await shortcut('KeyY'); await expectRange('0', '0');
    } finally { await browser.close(); await studio.close(); }
  });
});


test("intervalo persistido valida quadros fracionários, revisão e histórico", async () => {
  await withTempDir("ff-range-api-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30000/1001" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div></main>';
    await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const get = async () => await (await fetch(new URL("/api/composition", studio.url))).json() as any;
    const post = async (path: string, body: unknown = {}) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const initial = await get();
      for (const frameRange of [{in: 2, out: 1}, {in: 0, out: 60}, {in: 0.5, out: 1}]) assert.equal((await post("/api/composition", {revision: initial.revision, frameRange})).status, 400);
      assert.equal(await readFile(entry, "utf8"), original);
      assert.equal((await post("/api/composition", {revision: initial.revision, frameRange: {in: 1, out: 59}})).status, 200);
      assert.deepEqual((await get()).frameRange, {in: 1, out: 59});
      assert.equal((await post("/api/composition", {revision: initial.revision, frameRange: null})).status, 409);
      assert.equal((await post("/api/undo")).status, 200);
      assert.equal((await get()).frameRange, null);
      assert.equal((await post("/api/redo")).status, 200);
      assert.deepEqual((await get()).frameRange, {in: 1, out: 59});
    } finally { await studio.close(); }
    const reopened = await startStudio({ entry });
    try { assert.deepEqual(((await (await fetch(new URL("/api/composition", reopened.url))).json()) as any).frameRange, {in: 1, out: 59}); } finally { await reopened.close(); }
  });
});
