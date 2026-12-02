// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { loadComposition } from "@frankframes/contract";
import { readCompositionTrackLocks } from "@frankframes/producer";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-123: bloquear faixa pelo mouse preserva os clipes ao editar outra pelo teclado", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-studio-track-locks-");
  const entry = join(dir, "index.html");
  const protectedClip = '<div data-clip-id="trava" data-track="1" data-start="1" data-duration="1">Protegido</div>';
  const source = `<!doctype html><main data-composition-id="tracks" data-width="640" data-height="360" data-fps="30" data-duration="5">
    ${protectedClip}
    <div data-clip-id="outra" data-track="2" data-start="0.3" data-duration="0.5">Excluir</div>
    <div data-clip-id="vizinho" data-track="2" data-start="2.5" data-duration="1">Conservar</div>
  </main>`;
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"],
    defaultViewport: { width: 1500, height: 930 } });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const composition = async () => await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string; trackLocks: string[] };
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    const lock = '[data-row-key="text:1"] .track-lock';
    await page.waitForSelector(lock);
    await page.click(lock);
    await page.waitForSelector(lock + '[aria-pressed="true"]');
    const locked = await readFile(entry, "utf8");
    assert.deepEqual((await composition()).trackLocks, ["text:1"]);
    assert.ok(locked.includes(protectedClip));

    const blocked = await post("/api/clips/trava/split", { at: 1.5, revision: (await composition()).revision });
    assert.equal(blocked.status, 409);
    assert.equal((await blocked.json() as { code: string }).code, "E_TRACK_LOCKED");
    assert.equal(await readFile(entry, "utf8"), locked);

    const editable = '.clip-bar[data-clip-id="outra"]';
    await page.focus(editable);
    await page.keyboard.press("Enter");
    const deleted = page.waitForResponse(response => response.url().endsWith("/api/clips/outra/delete"));
    await page.keyboard.press("Delete");
    const deletion = await deleted;
    assert.equal(deletion.status(), 200, await deletion.text());
    const current = await readFile(entry, "utf8");
    assert.ok(current.includes(protectedClip));
    assert.deepEqual(loadComposition(current).clips.map(clip => [clip.id, clip.start, clip.end]),
      [["trava", 1, 2], ["vizinho", 2.5, 3.5]]);

    await page.reload();
    await page.waitForSelector(lock + '[aria-pressed="true"]');
    await page.focus(lock);
    await page.keyboard.press("Space");
    await page.waitForSelector(lock + '[aria-pressed="false"]');
    assert.deepEqual(readCompositionTrackLocks(await readFile(entry, "utf8")), []);
    const split = await post("/api/clips/trava/split", { at: 1.5, revision: (await composition()).revision });
    assert.equal(split.status, 200, await split.text());
  } finally {
    await browser.close();
    await studio.close();
  }
});

test("EDT-123: atalhos da prévia funcionam antes de todos os recursos carregarem", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-track-lock-loading-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-track="1" data-start="0" data-duration="2">Um</div><img src="delayed.png"></main>');
  const studio = await startStudio({ entry, rememberProject: false });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1500, height: 930 } });
  try {
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setRequestInterception(true);
    page.on("request", request => { if (!request.url().endsWith("/delayed.png")) void request.continue(); });
    await page.goto(studio.url,{waitUntil:"domcontentloaded"});
    await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.focus('.clip-bar[data-clip-id="a"]'); await page.keyboard.press("Enter");
    await page.evaluate(()=>{(window as any).__previousPreview=(document.querySelector('#player') as HTMLIFrameElement).contentDocument;});
    const first=page.waitForResponse(r=>r.url().endsWith('/api/tracks/lock') && r.request().method()==='POST',{timeout:3000});
    await page.keyboard.down('Shift');await page.keyboard.press('KeyL');await page.keyboard.up('Shift');
    assert.equal((await first).status(),200);
    await page.waitForFunction(()=>{const doc=(document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;return doc && doc !== (window as any).__previousPreview && doc.querySelector('[data-ff-scrub]');});
    const frame=await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
    await frame.waitForSelector('[data-ff-scrub]');
    assert.equal(await frame.evaluate(()=>document.readyState),"interactive");
    await frame.evaluate(()=>{document.body.tabIndex=-1;document.body.focus();});
    await page.evaluate(()=>{(window as any).__previousPreview=(document.querySelector('#player') as HTMLIFrameElement).contentDocument;});
    const response=page.waitForResponse(r=>r.url().endsWith('/api/tracks/lock') && r.request().method()==='POST',{timeout:3000});
    await page.keyboard.down('Shift');await page.keyboard.press('KeyL');await page.keyboard.up('Shift');
    assert.equal((await response).status(),200);
    assert.deepEqual(readCompositionTrackLocks(await readFile(entry,"utf8")),[]);
    await page.waitForFunction(()=>{const doc=(document.querySelector('#player') as HTMLIFrameElement)?.contentDocument;return doc && doc !== (window as any).__previousPreview && doc.querySelector('[data-ff-scrub]');});
    const refreshed=await (await page.waitForSelector('#player'))!.contentFrame();assert.ok(refreshed);
    assert.equal(await refreshed.evaluate(()=>document.readyState),"interactive");
    await refreshed.evaluate(()=>{document.body.tabIndex=-1;document.body.focus();});
    const undo=page.waitForResponse(r=>r.url().endsWith('/api/undo') && r.request().method()==='POST',{timeout:3000});
    await page.keyboard.down('Control');await page.keyboard.press('KeyZ');await page.keyboard.up('Control');
    assert.equal((await undo).status(),200);
    assert.deepEqual(readCompositionTrackLocks(await readFile(entry,"utf8")),["text:1"]);
  } finally { await browser.close(); await studio.close(); }
});

test("EDT-123: Shift+L alterna a trava da faixa selecionada com histórico", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-track-lock-shortcut-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-track="1" data-start="0" data-duration="2">Um</div><div data-clip-id="b" data-track="2" data-start="0" data-duration="2">Dois</div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({ entry, rememberProject: false });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1500, height: 930 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
    await page.focus('.clip-bar[data-clip-id="a"]'); await page.keyboard.press("Enter");
    const lock = '[data-row-key="text:1"] .track-lock';
    const send = async (label: string) => {
      const response = page.waitForResponse(r => r.url().endsWith('/api/tracks/lock') && r.request().method() === 'POST', { timeout: 5000 });
      await page.keyboard.down("Shift"); await page.keyboard.press("KeyL"); await page.keyboard.up("Shift");
      assert.equal((await response.catch(error => { throw new Error(`sem resposta no atalho: ${label}`, { cause: error }); })).status(), 200);
    };
    await send('bloquear'); await page.waitForSelector(lock + '[aria-pressed="true"]');
    assert.deepEqual(readCompositionTrackLocks(await readFile(entry, "utf8")), ["text:1"]);
    assert.equal(loadComposition(await readFile(entry, "utf8")).clips.find(clip => clip.id === 'b')?.start, 0);
    await page.waitForSelector('#undoButton:not([disabled])');
    const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    assert.equal((await undo).status(), 200);
    await page.waitForSelector(lock + '[aria-pressed="false"]');
    assert.equal(await readFile(entry, 'utf8'), source);
    await page.focus('.clip-bar[data-clip-id="a"]');
    await send('bloquear novamente'); await page.waitForSelector(lock + '[aria-pressed="true"]');
    const frame = await (await page.waitForSelector('#player'))!.contentFrame(); assert.ok(frame);
    await frame.waitForSelector('[data-ff-scrub]');
    await frame.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'player');
    assert.equal(await frame.evaluate(() => document.activeElement === document.body), true);
    await send('desbloquear na prévia'); await page.waitForSelector(lock + '[aria-pressed="false"]');
    const beforeTyping = await readFile(entry, 'utf8');
    await page.focus('#timecode');
    await page.keyboard.down('Shift'); await page.keyboard.press('KeyL'); await page.keyboard.up('Shift');
    assert.equal(await readFile(entry, 'utf8'), beforeTyping);
    assert.deepEqual(readCompositionTrackLocks(beforeTyping), []);
  } finally { await browser.close(); await studio.close(); }
});

test("bloqueio protege subcomposição e instâncias sem gravar mudanças rejeitadas", async t => {
  const dir = await tempDir(t, "ff-track-shared-lock-");
  const entry = join(dir, "index.html");
  const sub = join(dir, "sub.html");
  const source = `<!doctype html><main data-composition-id="shared" data-width="640" data-height="360" data-fps="30" data-duration="4">
    <div data-clip-id="trava" data-track="1" data-composition-src="sub.html" data-start="0" data-duration="2"></div>
    <div data-clip-id="outro" data-track="2" data-composition-src="sub.html" data-start="2" data-duration="2"></div>
  </main>`;
  const other = '<main data-composition-id="sub"><p data-clip-id="txt" data-start="0" data-duration="2">Compartilhado</p></main>';
  await writeFile(entry, source);
  await writeFile(sub, other);
  const studio = await startStudio({ entry, rememberProject: false });
  const get = async <T>(path: string): Promise<T> => (await fetch(new URL(path, studio.url))).json() as Promise<T>;
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const revision = async () => get<{ revision: string; instanceRevision: string }>("/api/composition");
    assert.equal((await post("/api/tracks/lock", { kind: "video", track: 1, locked: true, ...(await revision()) })).status, 200);
    const locked = await readFile(entry, "utf8");
    const accepted = await post("/api/instances/color", { instanceId: "outro/txt", color: "#ff0000", ...(await revision()) });
    assert.equal(accepted.status, 200, await accepted.text());
    const updated = await readFile(entry, "utf8");
    const rejected = await post("/api/instances/color", { instanceId: "trava/txt", color: "#0000ff", ...(await revision()) });
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json() as { code: string }).code, "E_TRACK_LOCKED");
    assert.equal(await readFile(entry, "utf8"), updated);
    const layers = await get<{ layers: { id: string; clipId: string; revision: string }[] }>("/api/layers");
    const layer = layers.layers.find(item => item.clipId === "txt");
    assert.ok(layer, JSON.stringify(layers));
    const shared = await post("/api/layers", { id: layer.id, revision: layer.revision, style: "color:red" });
    assert.equal(shared.status, 400);
    assert.equal((await shared.json() as { code: string }).code, "E_LAYER_SHARED");
    assert.equal((await post("/api/clips/outro/delete", {})).status, 200);
    const lastInstance = await readFile(entry, "utf8");
    const remaining = await get<typeof layers>("/api/layers");
    const target = remaining.layers.find(item => item.clipId === "txt")!;
    const failed = await post("/api/layers", { id: target.id, revision: target.revision, style: "color:red" });
    assert.equal(failed.status, 409, await failed.clone().text());
    assert.equal((await failed.json() as { code: string }).code, "E_TRACK_LOCKED");
    assert.equal(await readFile(sub, "utf8"), other);
    assert.equal(await readFile(entry, "utf8"), lastInstance);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), updated);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), locked);
  } finally { await studio.close(); }
});
