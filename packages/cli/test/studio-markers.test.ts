import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("marcador persiste, navega, desfaz e refaz", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-marker-", async (dir) => {
    const entry = join(dir, "index.html");
    const html = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="5">Teste</div></main>';
    await writeFile(entry, html);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      // A máquina com Chrome/GPU carregados pode levar mais de 5 s para o preview responder ao seek.
      page.setDefaultTimeout(15000);
      await page.goto(studio.url);
      let frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await page.waitForSelector(".clip-bar");
      assert.equal(await readFile(entry, "utf8"), html);
      await page.click("#frameNext");
      await page.waitForFunction(() => (document.querySelector('#player') as HTMLIFrameElement)?.contentDocument?.querySelector<HTMLInputElement>('[data-ff-scrub]')?.value === '1');
      await page.waitForFunction(() => (document.querySelector("#timecode") as HTMLInputElement)?.value === "00:00:00:01");
      await page.click("#addMarker");
      await page.waitForSelector(".timeline-marker");
      await page.waitForFunction(() => !(document.querySelector<HTMLButtonElement>('#undoButton')?.disabled));
      assert.match(await readFile(entry, 'utf8'), /data-ff-markers=/);
      await page.reload();
      await page.waitForSelector('.timeline-marker');
      await page.waitForSelector('#undoButton:not([disabled])');
      await page.click('#undoButton');
      await page.waitForFunction(() => !document.querySelector('.timeline-marker'));
      await page.waitForSelector('#redoButton:not([disabled])');
      await page.click('#redoButton');
      await page.waitForSelector('.timeline-marker');
      frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      assert.equal(await page.$$(".timeline-marker").then((items) => items.length), 1);
      await page.click("#frameNext");
      await page.$eval(".timeline-marker", (el) => (el as HTMLButtonElement).click());
      await frame.waitForFunction(() => (document.querySelector('[data-ff-scrub]') as HTMLInputElement)?.value === '1');
      await page.waitForSelector('.timeline-marker[aria-pressed="true"]');
      assert.equal(await page.$eval("#removeMarker", (el) => (el as HTMLButtonElement).disabled), false);
      assert.equal(await page.$$(".timeline-marker").then((items) => items.length), 1);
      await page.focus(".timeline-marker");
      await page.$eval('#timelineScroll', (el) => el.dispatchEvent(new Event('scroll')));
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('timeline-marker')), true);
      await page.click("#removeMarker");
      await page.waitForFunction(() => !(document.querySelector('.timeline-marker')));
      assert.equal(await readFile(entry, 'utf8'), html);
      assert.equal(await page.$eval("#removeMarker", (el) => (el as HTMLButtonElement).disabled), true);
      await page.click("#undoButton");
      await page.waitForSelector(".timeline-marker");
      // O foco pode cair num marcador recriado pela re-renderização; repetir a tecla é a ação do usuário.
      for (let attempt = 0; attempt < 3; attempt++) {
        await page.focus(".timeline-marker");
        await page.keyboard.press("Delete");
        try { await page.waitForFunction(() => !document.querySelector(".timeline-marker"), { timeout: 5000 }); break; }
        catch (error) { if (attempt === 2) throw error; }
      }
      await page.click("#undoButton");
      await page.waitForSelector(".timeline-marker");
      await page.click("#redoButton");
      await page.waitForFunction(() => !document.querySelector(".timeline-marker"));
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/api/composition")) void request.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "falha simulada" }) });
        else void request.continue();
      });
      await page.click("#addMarker");
      await page.waitForFunction(() => document.body.textContent?.includes("falha simulada"));
      assert.equal(await page.$$(".timeline-marker").then((items) => items.length), 0);
      assert.equal(await readFile(entry, 'utf8'), html);
    } finally { await browser.close(); await studio.close(); }
  });
});

 test("rejeita revisão antiga sem sobrescrever alteração externa", async () => {
  await withTempDir("ff-marker-conflict-", async (dir) => {
    const entry = join(dir, "index.html");
    const html = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>';
    await writeFile(entry, html);
    const studio = await startStudio({ entry });
    try {
      const info = await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string };
      await writeFile(entry, html + '<!-- externo -->');
      const response = await fetch(new URL('/api/composition', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markers: [1], revision: info.revision }) });
      assert.equal(response.status, 409);
      assert.equal(await readFile(entry, 'utf8'), html + '<!-- externo -->');
    } finally { await studio.close(); }
  });
});

test("marcadores mantêm tempos ao alterar FPS e duração e reabrir", async () => {
  await withTempDir("ff-marker-fps-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    let studio = await startStudio({ entry });
    try {
      const info = await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string };
      const post = (body: unknown) => fetch(new URL('/api/composition', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await post({ markers: [1, 4], revision: info.revision })).status, 200);
      assert.equal((await post({ fps: 24, duration: 2 })).status, 200);
      await studio.close();
      studio = await startStudio({ entry });
      const reopened = await (await fetch(new URL('/api/composition', studio.url))).json() as { markers: number[]; fps: { num: number; den: number }; duration: number };
      assert.deepEqual(reopened.markers, [1, 4]);
      assert.deepEqual(reopened.fps, { num: 24, den: 1 });
      assert.equal(reopened.duration, 2);
    } finally { await studio.close(); }
  });
});

test("API preserva inclusão e remoção no histórico e após reabrir", async () => {
  await withTempDir("ff-marker-history-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    let studio = await startStudio({ entry });
    const get = async () => await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string; markers: number[] };
    const post = async (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      let info = await get();
      assert.equal((await post("/api/composition", { markers: [1, 2], revision: info.revision })).status, 200);
      info = await get();
      assert.equal((await post("/api/composition", { markers: [2], revision: info.revision })).status, 200);
      assert.equal((await post("/api/undo", {})).status, 200);
      assert.deepEqual((await get()).markers, [1, 2]);
      assert.equal((await post("/api/redo", {})).status, 200);
      assert.deepEqual((await get()).markers, [2]);
      await studio.close();
      studio = await startStudio({ entry });
      assert.deepEqual((await get()).markers, [2]);
    } finally { await studio.close(); }
  });
});


test("navegação entre marcadores respeita quadros, limites e foco", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-marker-nav-", async (dir) => {
    const entry = join(dir, "index.html");
    const html = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30000/1001" data-duration="2" data-ff-markers="0,0.5005,1.001,1.99,3"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div></main>';
    await writeFile(entry, html);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      // A máquina com Chrome/GPU carregados pode levar mais de 5 s para o preview responder ao seek.
      page.setDefaultTimeout(15000);
      await page.goto(studio.url);
      await page.waitForSelector('.timeline-marker');
      const frame = await (await page.waitForSelector('#player'))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector('[data-ff-scrub]');
      const expectFrame = async (n: number) => frame.waitForFunction((value) => (document.querySelector('[data-ff-scrub]') as HTMLInputElement)?.value === String(value), {}, n);
      await page.$eval('.timeline-marker', (el) => (el as HTMLButtonElement).click());
      await page.waitForSelector('.timeline-marker[aria-pressed="true"]');
      await page.click('#markerNext'); await expectFrame(15);
      assert.equal(await page.$eval('.timeline-marker[aria-pressed="true"]', (el) => (el as HTMLElement).dataset.markerTime), '0');
      await page.click('#markerNext'); await expectFrame(30);
      await page.keyboard.press(']'); await expectFrame(59);
      await page.keyboard.press(']'); await expectFrame(59);
      await page.keyboard.press('['); await expectFrame(30);
      await page.click('#markerPrev'); await expectFrame(15);
      await page.click('#markerPrev'); await expectFrame(0);
      await page.click('#markerPrev'); await expectFrame(0);
      await page.focus('#timecode');
      await page.keyboard.press(']');
      await expectFrame(0);
      assert.equal(await readFile(entry, 'utf8'), html);
      assert.equal(await page.$$('.timeline-marker').then((items) => items.length), 4);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("reposiciona marcador no playhead sem alterar clips", { timeout: 45000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-marker-move-", async (dir) => {
    const entry = join(dir, "index.html");
    const html = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5" data-ff-markers="0,0.1"><div data-clip-id="a" data-start="0" data-duration="5">Teste</div></main>';
    await writeFile(entry, html);
    let studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      // A máquina com Chrome/GPU carregados pode levar mais de 5 s para o preview responder ao seek.
      page.setDefaultTimeout(15000);
      await page.goto(studio.url);
      await page.waitForSelector('.timeline-marker');
      await page.$eval('.timeline-marker', el => (el as HTMLButtonElement).click());
      for (let i = 0; i < 3; i++) await page.click('#frameNext');
      await page.waitForFunction(() => (document.querySelector('#timecode') as HTMLInputElement)?.value === '00:00:00:03');
      await page.click('#moveMarker');
      assert.equal(await readFile(entry, 'utf8'), html);
      await page.click('#frameNext');
      await page.waitForFunction(() => (document.querySelector('#timecode') as HTMLInputElement)?.value === '00:00:00:04');
      await page.click('#moveMarker');
      await page.waitForFunction(() => !!document.querySelector('.timeline-marker[data-marker-time="0.13333333333333333"]'));
      const saved = await readFile(entry, 'utf8');
      assert.match(saved, /data-clip-id="a" data-start="0" data-duration="5"/);
      await page.click('#undoButton');
      await page.waitForFunction(() => !!document.querySelector('.timeline-marker[data-marker-time="0"]'));
      await page.click('#redoButton');
      await page.waitForFunction(() => !!document.querySelector('.timeline-marker[data-marker-time="0.13333333333333333"]'));
      await studio.close();
      studio = await startStudio({ entry });
      const reopened = await (await fetch(new URL('/api/composition', studio.url))).json() as { markers: number[] };
      assert.deepEqual(reopened.markers, [0.1, 0.13333333333333333]);
      assert.equal(await readFile(entry, 'utf8'), saved);
    } finally { await browser.close(); await studio.close(); }
  });
});
