import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { loadComposition } from "@frankframes/contract";

test("composição expõe pontos de extensão no tempo local após deslocamento", async t => {
  const dir = await tempDir(t, "ff-volume-extension-display-");
  const entry = join(dir, "index.html");
  await writeFile(entry, `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-elapsed="1" data-volume-window-start="2" data-volume-window-duration="1" data-volume-keyframes='[{"time":2.5,"volume":0.5}]' data-volume-extension-keyframes='[{"time":1.5,"volume":0.2},{"time":4,"volume":0.8}]'></audio></main>`);
  const studio = await startStudio({entry});
  try {
    const composition = await (await fetch(studio.url + "api/composition")).json() as {clips: Array<{keyframes: Array<{time:number; volume:number}>}>};
    assert.deepEqual(composition.clips[0]!.keyframes, [{time:0.5, volume:0.2}, {time:1.5, volume:0.5}, {time:3, volume:0.8}]);
  } finally { await studio.close(); }
});

test("split individual recusa revisão antiga e preserva histórico", async t => {
  const dir = await tempDir(t, "ff-split-revision-");
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="4">original</div></main>';
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  try {
    const post = (path: string, body: unknown) => fetch(studio.url + path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const revision = async () => (await (await fetch(studio.url + "api/composition")).json() as {revision: string}).revision;
    const old = await revision();
    const external = source.replace("original", "externo");
    await writeFile(entry, external);
    const stale = await post("api/clips/a/split", {at: 3, revision: old});
    assert.equal(stale.status, 409);
    assert.equal((await stale.json() as {code: string}).code, "E_SOURCE_STALE");
    assert.equal(await readFile(entry, "utf8"), external);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo: boolean}).canUndo, false);
    const cut = await post("api/clips/a/split", {at: 3, revision: await revision()});
    assert.equal(cut.status, 200, await cut.clone().text());
    const result = await readFile(entry, "utf8");
    assert.notEqual(result, external);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), external);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), result);
  } finally { await studio.close(); }
});

test("extensão de volume pela API preserva histórico e reabertura", async t => {
  const dir = await tempDir(t, "ff-volume-window-");
  const entry = join(dir, "index.html");
  const points = Array.from({length:40}, (_, i) => ({time: 2 + i / 100, volume: 0.5}));
  const original = JSON.stringify(points);
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="6"><audio data-clip-id="a" src="a.wav" data-duration="5" data-volume-elapsed="1" data-volume-window-start="2" data-volume-window-duration="1" data-volume-keyframes='${original}'></audio></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({entry});
  const post = (path: string, body: unknown) => fetch(studio.url + path, {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
  const edit = async (body: unknown) => { const r = await post("api/clips/a/keyframes", body); assert.equal(r.status, 200, await r.clone().text()); };
  try {
    await edit({op:"add",time:0.5,prop:"volume",value:0.2});
    assert.ok((await readFile(entry,"utf8")).includes(original));
    await edit({op:"edit",time:0.5,prop:"volume",value:0.3});
    await edit({op:"move",time:0.5,to:1.8,track:"volume"});
    await edit({op:"move",time:1.8,to:3,track:"volume"});
    const saved = await readFile(entry,"utf8");
    const duplicate = await post("api/clips/a/keyframes", {op:"add",time:3,prop:"volume",value:0.1});
    assert.equal(duplicate.status, 400);
    assert.equal(await readFile(entry,"utf8"), saved);
    assert.equal((await post("api/undo",{})).status,200);
    assert.equal((await post("api/redo",{})).status,200);
    assert.equal(await readFile(entry,"utf8"),saved);
    await studio.close(); studio = await startStudio({entry});
    const composition = await (await fetch(studio.url + "api/composition")).json() as {clips:Array<{keyframes:Array<{time:number}>}>};
    assert.ok(composition.clips[0]!.keyframes.some(p => p.time === 3));
    await edit({op:"remove",time:3,track:"volume"});
  } finally { await studio.close(); }
});

test("limite da extensão recusa alteração sem modificar histórico", async t => {
  const dir = await tempDir(t, "ff-extension-limit-");
  const entry = join(dir, "index.html");
  const extra = Array.from({length:32}, (_, i) => ({time:i / 100, volume:0.5}));
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='[{"time":2,"volume":0.5}]' data-volume-extension-keyframes='${JSON.stringify(extra)}'></audio></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  try {
    const response = await fetch(studio.url + "api/clips/a/keyframes", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({op:"add",time:0.5,prop:"volume",value:0.5})});
    assert.equal(response.status, 400);
    assert.equal(await readFile(entry,"utf8"), source);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo, false);
  } finally { await studio.close(); }
});

test("duração pela API preserva janela e histórico após reabertura", async t => {
  const dir = await tempDir(t, "ff-end-window-");
  const entry = join(dir, "index.html");
  const points = Array.from({length:40}, (_, i) => ({time:i / 10, volume:0.5 + 0.3 * Math.sin(i / 5)}));
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="6"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-volume-keyframes='${JSON.stringify(points)}'></audio></main>`;
  await writeFile(entry, source);
  let studio = await startStudio({entry});
  const post = (path: string, body: unknown) => fetch(studio.url + path, {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
  try {
    const response = await post("api/clips/a", {attributes:{"data-duration":"2"}});
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await readFile(entry, "utf8");
    assert.match(saved, /data-volume-window-start="0"/);
    assert.match(saved, /data-volume-window-duration="4"/);
    assert.equal((await post("api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("api/redo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), saved);
    await studio.close();
    studio = await startStudio({entry});
    assert.equal((await post("api/clips/a", {attributes:{"data-duration":"5"}})).status, 200);
    assert.match(await readFile(entry, "utf8"), /data-volume-window-duration="4"/);
  } finally { await studio.close(); }
});


test("duração com referência não resolvida não altera arquivo ou histórico", async t => {
  const dir = await tempDir(t, "ff-end-reference-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="6"><audio data-clip-id="a" src="a.wav" data-start="ausente" data-duration="4" data-volume-keyframes='[{"time":0,"volume":0.5}]'></audio></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  try {
    const response = await fetch(studio.url + "api/clips/a", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({attributes:{"data-duration":"2"}})});
    assert.equal(response.status, 400, await response.clone().text());
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo, false);
  } finally { await studio.close(); }
});


test("duração visual e patch combinado preservam arquivo e sincronização", async t => {
  const dir = await tempDir(t, "ff-visual-duration-");
  const entry = join(dir, "index.html");
  const points = '[{"time":0,"opacity":0},{"time":2,"opacity":1},{"time":4,"opacity":0}]';
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="4" data-keyframes='${points}'></div></main>`;
  await writeFile(entry, source);
  const studio = await startStudio({entry});
  const post = (attributes: Record<string,string>) => fetch(studio.url + "api/clips/a", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({attributes})});
  try {
    for (const attributes of [{"data-duration":"5"}, {"data-start":"2", "data-duration":"3"}] as Record<string,string>[]) {
      const response = await post(attributes);
      assert.equal(response.status, 400, await response.clone().text());
      assert.equal((await response.json() as {code:string}).code, "E_TRIM_UNSUPPORTED");
      assert.equal(await readFile(entry, "utf8"), source);
      assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo, false);
    }
    assert.equal((await post({"data-duration":"3"})).status, 200);
    const saved = await readFile(entry, "utf8");
    assert.match(saved, /data-animation-duration="4"/);
    assert.ok(saved.includes(points));
    const response = await post({"data-duration":"5"});
    assert.equal(response.status, 400);
    assert.equal(await readFile(entry, "utf8"), saved);
  } finally { await studio.close(); }
});
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("interface: curva densa com janela permite editar extensão e reabrir", {timeout:60000}, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-volume-window-ui-");
  const entry = join(dir, "index.html");
  const original = JSON.stringify(Array.from({length:40}, (_, i) => ({time:2+i/100, volume:0.5})));
  await writeFile(entry, `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="6"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="5" data-volume-elapsed="1" data-volume-window-start="2" data-volume-window-duration="1" data-keyframes='${original}'></audio></main>`);
  const wav = Buffer.alloc  (44 + 48000 * 2); wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40); await writeFile(join(dir, "a.wav"), wav);
  let studio = await startStudio({entry});
  const browser = await puppeteer.launch({executablePath:chrome.path, headless:true, args:["--no-sandbox", "--disable-gpu"], defaultViewport:{width:1600,height:900}});
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="a"]');
    await page.focus('.clip-bar[data-clip-id="a"]'); await page.keyboard.press('Enter');
    await page.select('.kf-prop', 'volume');
    let response = page.waitForResponse(r => r.url().endsWith('/keyframes') && r.request().method() === 'POST');
    await page.click('.kf-add-button'); { const result = await response; assert.equal(result.status(), 200, await result.text()); }
    await page.waitForSelector('.kf-item.is-selected[data-time="0"]');
    const fieldHandle = await page.evaluateHandle(() => Array.from(document.querySelectorAll('.kf-detail label')).find(el => el.textContent?.includes('Volume'))?.querySelector('input'));
    const field = fieldHandle.asElement() as import('puppeteer-core').ElementHandle<HTMLInputElement>; assert.ok(field);
    await field.click({count:3}); await field.type('0.3'); response = page.waitForResponse(r => r.url().endsWith('/keyframes') && r.request().method() === 'POST'); await field.press('Enter'); assert.equal((await response).status(), 200);
    await page.reload(); await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.focus('.clip-bar[data-clip-id="a"]'); await page.keyboard.press('Enter'); await page.select('.kf-prop', 'volume'); await page.waitForSelector('.kf-mark[data-clip-id="a"][data-time="0"]', {visible:true});
    const bar = await (await page.$('.clip-bar[data-clip-id="a"]'))!.boundingBox();
    const mark = await (await page.$('.kf-mark[data-clip-id="a"][data-time="0"]'))!.boundingBox(); assert.ok(bar && mark);
    response = page.waitForResponse(r => r.url().endsWith('/keyframes') && r.request().method() === 'POST');
    await page.mouse.move(mark.x + mark.width/2, mark.y + mark.height/2); await page.mouse.down();
    await page.mouse.move(mark.x + mark.width/2 + bar.width/10, mark.y + mark.height/2, {steps:8}); await page.mouse.up();
    assert.equal((await response).status(), 200);
    const moved = await readFile(entry, 'utf8'); assert.ok(moved.includes(original)); assert.match(moved, /data-volume-extension-keyframes/); assert.match(moved, /"volume":0\.3/);
    await page.waitForFunction(() => Number(document.querySelector('.kf-item.is-selected')?.getAttribute('data-time')) > 0); const movedTime = await page.$eval('.kf-item.is-selected', el => el.getAttribute('data-time')); assert.ok(Number(movedTime) > 0); await page.click('.kf-remove-button');
    await page.waitForFunction(() => !document.querySelector('.kf-remove-button'));
    const removed = await readFile(entry, 'utf8'); assert.notEqual(removed, moved);
    let history = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await history).status(), 200); assert.equal(await readFile(entry, 'utf8'), moved);
    history = page.waitForResponse(r => r.url().endsWith('/api/redo')); await page.click('#redoButton'); assert.equal((await history).status(), 200); assert.equal(await readFile(entry, 'utf8'), removed);
    history = page.waitForResponse(r => r.url().endsWith('/api/undo')); await page.click('#undoButton'); assert.equal((await history).status(), 200);
    await studio.close(); studio = await startStudio({entry}); await page.goto(studio.url);
    await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.focus('.clip-bar[data-clip-id="a"]'); await page.keyboard.press('Enter');
    assert.ok((await page.$$('.kf-item')).length >= 41); assert.ok(await page.$(`.kf-mark[data-clip-id="a"][data-time="${movedTime}"]`)); assert.ok(await page.$('.kf-mark[data-clip-id="a"][data-time="1"]')); assert.equal(await readFile(entry, 'utf8'), moved);
  } finally { await browser.close(); await studio.close(); }
});

test("volume legado com janela migra atomicamente e restaura histórico", async t => {
  const dir = await tempDir(t, "ff-legacy-window-"); const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><video data-clip-id="a" src="a.mp4" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-keyframes='[{"time":1,"volume":0.5,"opacity":0,"curve":"linear"},{"time":2,"volume":1,"opacity":1}]'></video></main>`;
  await writeFile(entry, source); const studio = await startStudio({entry});
  const post = (path:string, body:unknown) => fetch(studio.url + path, {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
  try {
    const response = await post("api/clips/a/keyframes", {op:"add",time:0.5,prop:"volume",value:0.2}); assert.equal(response.status, 200, await response.clone().text());
    const saved = await readFile(entry,"utf8"); assert.match(saved, /data-volume-keyframes/); assert.match(saved, /data-volume-extension-keyframes/); assert.match(saved, /"opacity":0,"curve":"linear"/);
    assert.equal((await post("api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post("api/redo",{})).status,200); assert.equal(await readFile(entry,"utf8"),saved);
  } finally { await studio.close(); }
});

test("conflito de extensão com original é rejeitado sem escrita ou histórico", async t => {
  const dir = await tempDir(t, "ff-extension-conflict-"); const entry = join(dir,"index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='[{"time":0.5,"volume":0.5},{"time":2,"volume":1}]' data-volume-extension-keyframes='[{"time":0.5,"volume":0.1}]'></audio></main>`;
  await writeFile(entry,source); const studio = await startStudio({entry});
  try {
    const composition = loadComposition(source);
    assert.ok(composition.diagnostics.some(d => d.code === "E_KEYFRAME_INVALID"));
    const response = await fetch(studio.url + "api/clips/a/keyframes", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({op:"move",time:0.5,to:0.7,track:"volume"})});
    assert.notEqual(response.status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo,false);
  } finally { await studio.close(); }
});

test("tempos próximos aceitos na extensão não são apagados por outra edição", async t => {
  const dir = await tempDir(t, "ff-close-extension-"); const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='[{"time":2,"volume":0.5}]' data-volume-extension-keyframes='[{"time":0.1,"volume":0.2},{"time":0.1004,"volume":0.3}]'></audio></main>`;
  await writeFile(entry, source); const studio = await startStudio({entry});
  try {
    assert.ok(!loadComposition(source).diagnostics.some(d => d.code === "E_KEYFRAME_INVALID"));
    const response = await fetch(studio.url + "api/clips/a/keyframes", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({op:"edit",time:2,prop:"volume",value:0.7})});
    assert.notEqual(response.status, 200); assert.equal(await readFile(entry,"utf8"), source);
    assert.equal((await (await fetch(studio.url + "api/history")).json() as {canUndo:boolean}).canUndo, false);
  } finally { await studio.close(); }
});

test("mover volume legado exclusivo infere trilha e preserva pontos mistos no histórico", async t => {
  const dir = await tempDir(t, "ff-legacy-inferred-"); const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><video data-clip-id="a" src="a.mp4" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-keyframes='[{"time":1.5,"volume":0.4},{"time":2,"volume":0.8,"opacity":0.5}]'></video></main>`;
  await writeFile(entry, source); const studio = await startStudio({entry});
  const post = (path:string, body:unknown) => fetch(studio.url + path, {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  try {
    const response = await post("api/clips/a/keyframes", {op:"move",time:1.5,to:0.5}); assert.equal(response.status, 200, await response.clone().text());
    const saved = await readFile(entry,"utf8"); assert.match(saved, /"opacity":0\.5/); assert.match(saved, /"time":2,"volume":0\.8/); assert.match(saved, /data-volume-extension-keyframes/);
    assert.equal((await post("api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post("api/redo",{})).status,200); assert.equal(await readFile(entry,"utf8"),saved);
  } finally { await studio.close(); }
});

test("remoção ambígua entre volume original e extensão é atômica", async t => {
  const dir = await tempDir(t, "ff-cross-list-"); const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='[{"time":0.1004,"volume":0.5},{"time":2,"volume":1}]' data-volume-extension-keyframes='[{"time":0.1,"volume":0.2}]'></audio></main>`;
  await writeFile(entry, source); const studio = await startStudio({entry});
  try {
    assert.equal(loadComposition(source).ok, true);
    const before = await (await fetch(studio.url + "api/history")).json();
    const response = await fetch(studio.url + "api/clips/a/keyframes", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({op:"remove",time:0.1,track:"volume"})});
    assert.notEqual(response.status, 200); assert.equal(await readFile(entry,"utf8"), source);
    assert.deepEqual(await (await fetch(studio.url + "api/history")).json(), before);
  } finally { await studio.close(); }
});


test("migração de volume legado com curve é atômica e não cria histórico", async t => {
  const dir = await tempDir(t, "ff-legacy-curve-"); const entry = join(dir, "index.html");
  const source = `<!doctype html><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-keyframes='[{"time":1,"volume":0.5,"curve":"linear"},{"time":2,"volume":1}]'></audio></main>`;
  await writeFile(entry, source); const studio = await startStudio({entry});
  try {
    const before = await (await fetch(studio.url + "api/history")).json();
    const response = await fetch(studio.url + "api/clips/a/keyframes", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({op:"add",time:0.5,prop:"volume",value:0.2})});
    assert.notEqual(response.status, 200); assert.equal(await readFile(entry,"utf8"), source);
    assert.deepEqual(await (await fetch(studio.url + "api/history")).json(), before);
  } finally { await studio.close(); }
});
