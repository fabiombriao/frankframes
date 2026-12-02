// FrankFrames — proprietário. Ver LICENSE na raiz.
// Studio: rotas de presets de movimento e escrita de data-enter pelo POST de clip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import type { StudioServer } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { loadComposition } from "@frankframes/contract";

test("Studio edita volume em fade dividido com histórico", async () => {
  await withTempDir("ff-studio-split-fade-volume-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-audio-role="music" data-fade-in="2" data-fade-out="2" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
    await writeFile(entry, source); let studio = await startStudio({ entry });
    try {
      const send = (path: string, body: object) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const split = await send("/api/clips/a/split", { at: 2 }); assert.equal(split.status, 200, await split.clone().text());
      const id = (await split.json() as { id: string }).id, afterSplit = await readFile(entry, "utf8");
      const added = await send(`/api/clips/${id}/keyframes`, { op: "add", time: 1, prop: "volume", value: 0.1 }); assert.equal(added.status, 200, await added.clone().text());
      const edited = await readFile(entry, "utf8"), composition = loadComposition(edited); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
      assert.equal(composition.clips.find(c => c.id === id)!.keyframes?.find(p => p.time === 3)?.volume, 0.1);
      assert.equal((await send("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), afterSplit);
      assert.equal((await send("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
      await studio.close(); studio = await startStudio({ entry }); assert.equal(await readFile(entry, "utf8"), edited);
    } finally { await studio.close(); }
  });
});

test("Studio cria primeira trilha de volume em música dividida", async () => {
  await withTempDir("ff-studio-new-split-volume-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-audio-role="music" data-volume="0.3"></audio></main>`;
    await writeFile(entry, source); let studio = await startStudio({ entry });
    try {
      const send = (path: string, body: object) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const split = await send("/api/clips/a/split", { at: 2 }); assert.equal(split.status, 200, await split.clone().text());
      const id = (await split.json() as { id: string }).id, afterSplit = await readFile(entry, "utf8");
      const added = await send(`/api/clips/${id}/keyframes`, { op: "add", time: 1, prop: "volume" }); assert.equal(added.status, 200, await added.clone().text());
      const edited = await readFile(entry, "utf8"), composition = loadComposition(edited); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
      assert.equal(composition.clips.find(c => c.id === "a")!.keyframes, undefined);
      assert.equal(composition.clips.find(c => c.id === id)!.keyframes?.find(p => p.time === 3)?.volume, 1);
      assert.equal((await send("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), afterSplit);
      assert.equal((await send("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
      await studio.close(); studio = await startStudio({ entry }); assert.equal(await readFile(entry, "utf8"), edited);
    } finally { await studio.close(); }
  });
});

test("Studio edita keyframe em metade de música ancorada e preserva histórico", async () => {
  await withTempDir("ff-studio-split-volume-", async dir => {
    const entry = join(dir, "index.html");
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-audio-role="music" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio></main>`;
    await writeFile(entry, source); let studio = await startStudio({ entry });
    try {
      const send = (path: string, body: object) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const split = await send("/api/clips/a/split", { at: 2 }); assert.equal(split.status, 200, await split.clone().text());
      const id = (await split.json() as { id: string }).id, afterSplit = await readFile(entry, "utf8");
      const changed = await send(`/api/clips/${id}/keyframes`, { op: "add", time: 1, prop: "volume", value: 0.3 });
      assert.equal(changed.status, 200, await changed.clone().text());
      const edited = await readFile(entry, "utf8"), parsed = loadComposition(edited);
      assert.equal(parsed.ok, true, JSON.stringify(parsed.diagnostics));
      assert.deepEqual(parsed.clips.find(c => c.id === "a")!.keyframes, [{ time: 0, volume: 0.2 }, { time: 4, volume: 1 }]);
      assert.deepEqual(parsed.clips.find(c => c.id === id)!.keyframes, [{ time: 0, volume: 0.2 }, { time: 3, volume: 0.3 }, { time: 4, volume: 1 }]);
      assert.equal((await send("/api/undo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), afterSplit);
      assert.equal((await send("/api/redo", {})).status, 200); assert.equal(await readFile(entry, "utf8"), edited);
      await studio.close(); studio = await startStudio({ entry }); assert.equal(await readFile(entry, "utf8"), edited);
    } finally { await studio.close(); }
  });
});

const HTML = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>teste</title></head>
<body style="margin:0;background:#000">
<div data-composition-id="teste" data-width="640" data-height="360" data-fps="30" data-duration="2">
  <div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>
  <div data-clip-id="b" data-start="1" data-duration="1" class="clip">Segundo</div>
</div>
</body>
</html>
`;

interface PresetItem {
  name: string;
  label: string;
  dur: number;
  curve: string;
  keys: Record<string, unknown>;
}

async function withStudio(run: (server: StudioServer, entry: string) => Promise<void>): Promise<void> {
  await withTempDir("ff-studio-motion-", async (dir) => {
    const entry = join(dir, "comp.html");
    await writeFile(entry, HTML, "utf8");
    let server: StudioServer | undefined;
    try {
      server = await startStudio({ entry });
      await run(server, entry);
    } finally {
      await server?.close();
    }
  });
}

function post(server: StudioServer, path: string, body: unknown): Promise<Response> {
  return fetch(`${server.url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("GET /api/motion/presets lista os presets por tipo, cada um com label", async () => {
  await withStudio(async (server) => {
    const response = await fetch(`${server.url}api/motion/presets`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as Record<string, PresetItem[]>;
    const counts = Object.fromEntries(Object.entries(body).map(([kind, list]) => [kind, list.length]));
    assert.deepEqual(counts, { enter: 12, exit: 8, emphasis: 6, camera: 5, transition: 5 });
    for (const list of Object.values(body)) {
      for (const preset of list) {
        assert.ok(preset.name.length > 0);
        assert.ok(preset.label.length > 0, `${preset.name} sem label`);
        assert.equal(typeof preset.keys, "object");
      }
    }
    const subir = body.enter?.find((preset) => preset.name === "subir");
    assert.ok(subir !== undefined);
    assert.equal(subir.dur, 0.6);
  });
});

test("GET /__ff_motion/<nome>.gif serve a miniatura e recusa nome fora da lista", async () => {
  await withStudio(async (server) => {
    const ok = await fetch(`${server.url}__ff_motion/subir.gif`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/gif");
    const bytes = Buffer.from(await ok.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString("latin1"), "GIF");

    const traversal = await fetch(`${server.url}__ff_motion/../x.gif`);
    assert.equal(traversal.status, 404);
    // fetch normaliza "..", então o caminho codificado é o que realmente chega ao servidor
    const encoded = await fetch(`${server.url}__ff_motion/..%2F..%2Fpackage.gif`);
    assert.equal(encoded.status, 404);
    const unknown = await fetch(`${server.url}__ff_motion/naoexiste.gif`);
    assert.equal(unknown.status, 404);
  });
});

test("POST /api/clips/<id> grava data-enter, entra no histórico e o undo remove", async () => {
  await withStudio(async (server, entry) => {
    const patch = await post(server, "api/clips/a", { attributes: { "data-enter": "subir dur=0.7" } });
    assert.equal(patch.status, 200);
    assert.ok((await readFile(entry, "utf8")).includes('data-enter="subir dur=0.7"'));

    const composition = (await (await fetch(`${server.url}api/composition`)).json()) as {
      clips: Array<{ id: string; motion: Record<string, { raw: string; preset: string | null; params: Record<string, string> }> }>;
    };
    const a = composition.clips.find((clip) => clip.id === "a");
    assert.equal(a?.motion.enter?.preset, "subir");
    assert.equal(a?.motion.enter?.params.dur, "0.7");
    assert.equal(a?.motion.exit, undefined, "só aparecem as chaves presentes no HTML");
    const b = composition.clips.find((clip) => clip.id === "b");
    assert.deepEqual(b?.motion, {});

    const undo = await post(server, "api/undo", {});
    assert.equal(undo.status, 200);
    assert.ok(!(await readFile(entry, "utf8")).includes("data-enter"), "undo remove o atributo");

    const removed = await post(server, "api/clips/a", { attributes: { "data-enter": null } });
    assert.equal(removed.status, 200);
  });
});

test("preset desconhecido falha com E_MOTION_PRESET_UNKNOWN e não toca no arquivo", async () => {
  await withStudio(async (server, entry) => {
    const before = await readFile(entry, "utf8");
    const response = await post(server, "api/clips/a", { attributes: { "data-enter": "voar" } });
    assert.ok(response.status >= 400 && response.status < 500, `status ${response.status}`);
    assert.match(await response.text(), /E_MOTION_PRESET_UNKNOWN/);
    assert.equal(await readFile(entry, "utf8"), before);
  });
});

interface KeyframePointBody {
  time: number;
  [prop: string]: unknown;
}

async function keyframesOf(server: StudioServer, id: string): Promise<{ keyframes: KeyframePointBody[]; descendants: number[] }> {
  const composition = (await (await fetch(`${server.url}api/composition`)).json()) as {
    clips: Array<{ id: string; keyframes: KeyframePointBody[] | null; descendantKeyframeTimes: number[] }>;
  };
  const clip = composition.clips.find((item) => item.id === id);
  assert.ok(clip, `clip ${id} no payload`);
  return { keyframes: clip.keyframes ?? [], descendants: clip.descendantKeyframeTimes };
}

test("POST /api/clips/<id>/keyframes: add entra no payload, no histórico e o undo volta", async () => {
  await withStudio(async (server, entry) => {
    const before = await readFile(entry, "utf8");
    const added = await post(server, "api/clips/a/keyframes", { op: "add", time: 0.5, prop: "opacity", value: 0.5 });
    assert.equal(added.status, 200, await added.clone().text());
    assert.match(await readFile(entry, "utf8"), /data-keyframes='\[\{"time":0\.5,"opacity":0\.5\}\]'/);
    assert.deepEqual((await keyframesOf(server, "a")).keyframes, [{ time: 0.5, opacity: 0.5 }]);
    assert.equal(((await added.json()) as { history: { undo: string } }).history.undo, "keyframe a");

    const moved = await post(server, "api/clips/a/keyframes", { op: "move", time: 0.5, to: 0.75 });
    assert.equal(moved.status, 200);
    assert.deepEqual((await keyframesOf(server, "a")).keyframes, [{ time: 0.75, opacity: 0.5 }]);

    const removed = await post(server, "api/clips/a/keyframes", { op: "remove", time: 0.75 });
    assert.equal(removed.status, 200);
    assert.ok(!(await readFile(entry, "utf8")).includes("data-keyframes"));
    assert.deepEqual((await keyframesOf(server, "a")).keyframes, []);

    for (let step = 0; step < 3; step += 1) assert.equal((await post(server, "api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), before, "três undos devolvem o arquivo original");
  });
});

test("keyframe que sobrepõe preset: 400 E_CONTRACT_INVALID com E_MOTION_OVERLAP, arquivo e histórico intactos", async () => {
  await withStudio(async (server, entry) => {
    assert.equal((await post(server, "api/clips/a", { attributes: { "data-enter": "surgir" } })).status, 200);
    const before = await readFile(entry, "utf8");
    const stateBefore = await (await fetch(`${server.url}api/history`)).json();

    const response = await post(server, "api/clips/a/keyframes", { op: "add", time: 0.2, prop: "opacity", value: 0.7 });
    assert.equal(response.status, 400);
    const body = (await response.json()) as { code: string; diagnostics: Array<{ code: string }> };
    assert.equal(body.code, "E_CONTRACT_INVALID");
    assert.ok(body.diagnostics.some((item) => item.code === "E_MOTION_OVERLAP"), JSON.stringify(body));
    assert.equal(await readFile(entry, "utf8"), before);
    assert.deepEqual(await (await fetch(`${server.url}api/history`)).json(), stateBefore, "nenhuma versão nova");
  });
});

test("keyframes: erros de edição viram 400 com o código e o corpo inválido é recusado", async () => {
  await withStudio(async (server, entry) => {
    const before = await readFile(entry, "utf8");
    const cases: Array<[unknown, string]> = [
      [{ op: "move", time: 0.5, to: 0.9 }, "E_KEYFRAME_NOT_FOUND"],
      [{ op: "add", time: 5, prop: "opacity", value: 1 }, "E_KEYFRAME_OUT_OF_RANGE"],
      [{ op: "add", time: 0.5, prop: "volume", value: 1 }, "E_KEYFRAME_PROP"],
      [{ op: "add", time: 0.5, prop: "zoom", value: 1.2 }, "E_KEYFRAME_PROP"],
      [{ op: "voar", time: 0.5 }, "E_BODY_INVALID"],
      [{ op: "add", time: "0.5", prop: "opacity" }, "E_BODY_INVALID"],
      [{ op: "add", time: 0.5 }, "E_BODY_INVALID"],
    ];
    for (const [body, code] of cases) {
      const response = await post(server, "api/clips/a/keyframes", body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal(((await response.json()) as { code: string }).code, code, JSON.stringify(body));
    }
    assert.equal((await post(server, "api/clips/zzz/keyframes", { op: "add", time: 0, prop: "opacity", value: 1 })).status, 400);
    assert.equal(await readFile(entry, "utf8"), before);
  });
});

test("keyframes: valor fora da faixa é recusado pelo contrato", async () => {
  await withStudio(async (server, entry) => {
    const before = await readFile(entry, "utf8");
    const response = await post(server, "api/clips/a/keyframes", { op: "add", time: 0.5, prop: "opacity", value: 7 });
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code: string }).code, "E_CONTRACT_INVALID");
    assert.equal(await readFile(entry, "utf8"), before);
  });
});

test("escala independente persiste por eixo e undo restaura o HTML", async () => {
  await withStudio(async (server, entry) => {
    const before = await readFile(entry, "utf8");
    for (const [prop, value] of [["scaleX", 1.5], ["scaleY", 0.5]] as const) {
      const response = await post(server, "api/clips/a/keyframes", { op: "add", time: 0.5, prop, value });
      assert.equal(response.status, 200, await response.clone().text());
    }
    assert.deepEqual((await keyframesOf(server, "a")).keyframes, [{ time: 0.5, scaleX: 1.5, scaleY: 0.5 }]);
    assert.match(await readFile(entry, "utf8"), /"scaleX":1.5,"scaleY":0.5/);
    const edit = await post(server, "api/clips/a/keyframes", { op: "edit", time: 0.5, prop: "scaleX", value: 2 });
    assert.equal(edit.status, 200);
    assert.deepEqual((await keyframesOf(server, "a")).keyframes, [{ time: 0.5, scaleX: 2, scaleY: 0.5 }]);
    assert.equal((await post(server, "api/undo", {})).status, 200);
    assert.equal((await post(server, "api/undo", {})).status, 200);
    assert.deepEqual((await keyframesOf(server, "a")).keyframes, [{ time: 0.5, scaleX: 1.5 }]);
    assert.equal((await post(server, "api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), before);
  });
});

import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("navegador expõe os dois eixos de um ponto uniforme", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withStudio(async (server) => {
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url);
      const result = await page.evaluate(async () => {
        const modulePath = "/motion.js";
        const { renderKeyframeSection } = await import(modulePath);
        const container = document.createElement("div");
        document.body.append(container);
        let edit: unknown;
        renderKeyframeSection(container, { id: "a", start: 0, duration: 1, editable: true, keyframes: [{ time: 0.5, scale: 2 }] }, { playhead: 0.5, selected: 0.5, prop: "scale", onProp() {}, onAdd() {}, onSelect() {}, onRemove() {}, onEdit(value: unknown) { edit = value; } });
        const labels = Array.from(container.querySelectorAll("label")).map(label => label.textContent);
        const input = Array.from(container.querySelectorAll("label")).find(label => label.textContent?.includes("Escala X"))?.querySelector("input");
        if (input) { input.value = "3"; input.dispatchEvent(new Event("change", { bubbles: true })); }
        return { labels, edit };
      });
      assert.ok(result.labels.some(label => label?.includes("Escala X")));
      assert.ok(result.labels.some(label => label?.includes("Escala Y")));
      assert.deepEqual(result.edit, { time: 0.5, prop: "scaleX", value: 3 });
    } finally { await browser.close(); }
  });
});

test("preview de escala por eixo sobrevive à reabertura e undo", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-scale-visual-", async dir => {
    const entry = join(dir, "index.html");
    const html = `<!doctype html><html><body><div data-composition-id="main" data-width="160" data-height="90" data-fps="10" data-duration="2"><div id="box" data-clip-id="a" data-start="0" data-duration="2" data-keyframes='[{"time":0,"scaleX":1,"scaleY":0.5},{"time":2,"scaleX":1,"scaleY":0.5}]' style="width:40px;height:40px;background:red"></div></div></body></html>`;
    await writeFile(entry, html);
    let studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const capture = async () => {
        await page.goto(new URL("/preview", studio.url).href);
        await page.waitForSelector("[data-ff-scrub]");
        await page.$eval("[data-ff-scrub]", el => { const input = el as HTMLInputElement; input.value = "10"; input.dispatchEvent(new Event("input", { bubbles: true })); });
        return page.$eval("#box", el => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height }; });
      };
      const before = await capture();
      const refused = await post(studio, "api/clips/a/keyframes", { op: "add", time: 1, prop: "scale" });
      assert.equal(refused.status, 400);
      assert.equal(await readFile(entry, "utf8"), html);
      assert.deepEqual(await capture(), before);
      assert.equal((await post(studio, "api/clips/a/keyframes", { op: "edit", time: 0, prop: "scaleX", value: 2 })).status, 200);
      const edited = await capture();
      assert.ok(edited.width > before.width); assert.equal(edited.height, before.height);
      await studio.close(); studio = await startStudio({ entry });
      assert.deepEqual(await capture(), edited);
      assert.equal((await post(studio, "api/clips/a/keyframes", { op: "edit", time: 0, prop: "scaleX", value: 1 })).status, 200);
      assert.deepEqual(await capture(), before);
      assert.equal((await post(studio, "api/undo", {})).status, 200);
      assert.deepEqual(await capture(), edited);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("timeline e frame preservados após aparos e reabertura", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-trim-kf-ui-", async dir => {
    const entry = join(dir, "index.html");
    const html = `<!doctype html><html><body><div data-composition-id="main" data-width="160" data-height="90" data-fps="10" data-duration="4"><div id="box" data-clip-id="a" data-start="0" data-duration="3" data-keyframes='[{"time":0,"opacity":0.2,"curve":"suave"},{"time":2,"opacity":0.8},{"time":3,"opacity":1}]' style="width:40px;height:40px;background:red"></div></div></body></html>`;
    await writeFile(entry, html);
    let studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const frame = async () => {
        await page.goto(new URL("/preview", studio.url).href);
        await page.waitForSelector("[data-ff-scrub]");
        await page.$eval("[data-ff-scrub]", el => { const input = el as HTMLInputElement; input.value = "15"; input.dispatchEvent(new Event("input", { bubbles: true })); });
        return (await page.$("#box"))!.screenshot();
      };
      const before = await frame();
      assert.equal((await post(studio, "api/clips/a/trim", { start: 0.5 })).status, 200);
      assert.equal((await post(studio, "api/clips/a/trim", { start: 1 })).status, 200);
      assert.deepEqual(await frame(), before);
      await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="a"]');
      await page.waitForSelector('.kf-mark[data-clip-id="a"][data-time="1"]');
      assert.equal(await page.$('.kf-mark[data-clip-id="a"][data-time="0"]'), null);
      await studio.close(); studio = await startStudio({ entry });
      assert.deepEqual(await frame(), before);
      await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="a"]');
      await page.waitForSelector('.kf-mark[data-clip-id="a"][data-time="1"]');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("Studio projeta volume local e recusa edição com âncora deslocada", async () => {
  await withStudio(async (server, entry) => {
    const source = HTML.replace('<div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>', `<video data-clip-id="a" data-start="0" data-duration="1" data-animation-elapsed="1" data-animation-duration="2" src="a.mp4" data-keyframes='[{"time":0.5,"volume":0.3},{"time":1.5,"opacity":0.7}]'></video>`);
    await writeFile(entry, source, "utf8");
    assert.deepEqual((await keyframesOf(server, "a")).keyframes, [{ time: 0.5, volume: 0.3, opacity: 0.7 }]);
    const response = await post(server, "api/clips/a/keyframes", { op: "add", time: 0.5, prop: "volume", value: 0.6 });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /E_KEYFRAME_PROP/);
    assert.equal(await readFile(entry, "utf8"), source);
  });
});

test("interface informa bloqueio de volume sem bloquear propriedade visual", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withStudio(async (server) => {
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url);
      const result = await page.evaluate(async () => {
        const path = "/motion.js";
        const { renderKeyframeSection } = await import(path);
        const container = document.createElement("div");
        document.body.append(container);
        renderKeyframeSection(container, { id: "a", tag: "video", hasAudio: true, start: 0, duration: 1, editable: true, animationElapsed: 1, keyframes: [{ time: 0.5, volume: 0.3, opacity: 0.7 }] }, { playhead: 0.5, selected: 0.5, prop: "opacity", onProp() {}, onAdd() {}, onSelect() {}, onRemove() {}, onEdit() {} });
        const labels = Array.from(container.querySelectorAll("label"));
        return { text: container.textContent, volumeOption: !!container.querySelector('option[value="volume"]'), volumeDisabled: labels.find(l => l.textContent?.includes("Volume"))?.querySelector("input")?.disabled, opacityDisabled: labels.find(l => l.textContent?.includes("Opacidade"))?.querySelector("input")?.disabled };
      });
      assert.match(result.text ?? "", /Edição de volume indisponível/);
      assert.equal(result.volumeOption, false);
      assert.equal(result.volumeDisabled, true);
      assert.equal(result.opacityDisabled, false);
    } finally { await browser.close(); }
  });
});
