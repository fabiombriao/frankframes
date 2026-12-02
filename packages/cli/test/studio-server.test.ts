// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { startStudio } from "../src/studio-server.ts";
import type { StudioServer } from "../src/studio-server.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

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

interface CompositionPayload {
  entry: string;
  id: string;
  fps: { num: number; den: number };
  duration: number | null;
  clips: Array<{
    id: string;
    tag: string;
    start: number | null;
    duration: number | null;
    end: number | null;
    playbackRate: number;
    text: string | null;
  }>;
  diagnostics: unknown[];
}

for(const crashPoint of ["lut","timeline"] as const) test(`EDT-125: recupera snapshot de LUT interrompido em ${crashPoint} com mídia e histórico`, {timeout:30000}, async t => {
  const dir=await tempDir(t,"ff-lut-recovery-"),entry=join(dir,"index.html"),assets=join(dir,"assets"); await mkdir(assets);
  const media=Buffer.from("mídia original"),lut='LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  await writeFile(join(dir,"source.mp4"),media); await writeFile(join(assets,"look.cube"),lut);
  const source=`<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-video-grade='{"lut":{"src":"assets/look.cube"}}' src="source.mp4"></video></main>`; await writeFile(entry,source);
  const moduleUrl=new URL("../src/studio-server.ts",import.meta.url).href;
  const script=`import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    import {basename} from 'node:path';
    const {startStudio}=await import(${JSON.stringify(moduleUrl)});
    const studio=await startStudio({entry:process.argv[1],rememberProject:false});
    const post=(path,body)=>fetch(new URL(path,studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const copy=await (await post('/api/clipboard/a/copy',{})).json();
    if(copy.mode!=='snapshot') throw new Error(JSON.stringify(copy));
    const link=fs.linkSync; fs.linkSync=(from,to)=>{link(from,to);if(process.argv[2]==='lut'&&basename(to).startsWith('ff-copy-')&&to.endsWith('.cube'))process.exit(23)};
    const rename=fs.renameSync; fs.renameSync=(from,to)=>{rename(from,to);if(process.argv[2]==='timeline'&&to===process.argv[1]&&basename(from).startsWith('.ff-transaction-'))process.exit(23)}; syncBuiltinESMExports();
    const result=await post('/api/clipboard/paste',{token:copy.token,at:4}); console.error(result.status,await result.text()); await studio.close();`;
  const crashed=spawnSync(process.execPath,["--input-type=module","-e",script,entry,crashPoint],{encoding:"utf8",windowsHide:true,timeout:15000});
  assert.equal(crashed.status,23,crashed.stderr || String(crashed.error ?? ""));
  if(crashPoint==="lut") assert.equal(await readFile(entry,"utf8"),source);
  else assert.notEqual(await readFile(entry,"utf8"),source);
  assert.equal((await readdir(assets)).filter(name=>name.startsWith("ff-copy-")).length,1);
  const studio=await startStudio({entry,rememberProject:false});
  const post=(route:string)=>fetch(new URL(route,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
  try {
    const recovered=await readFile(entry,"utf8"),clips=loadComposition(recovered).clips;
    const copied=clips.find(clip=>clip.id!=="a"); const path=copied?.videoGrade?.lut?.src;
    assert.ok(path && path!=="assets/look.cube"); assert.equal(await readFile(join(dir,path),"utf8"),lut);
    assert.deepEqual(await readFile(join(dir,"source.mp4")),media); assert.equal(await readFile(join(assets,"look.cube"),"utf8"),lut);
    assert.equal((await post('/api/undo')).status,200); assert.equal(await readFile(entry,"utf8"),source); await assert.rejects(readFile(join(dir,path)),{code:"ENOENT"});
    assert.equal((await post('/api/redo')).status,200); assert.equal(await readFile(entry,"utf8"),recovered); assert.equal(await readFile(join(dir,path),"utf8"),lut);
  } finally {await studio.close();}
});

test("EDT-125: o Studio recupera uma edição interrompida antes de servir a composição", async t => {
  const dir = await tempDir(t, "ff-studio-recovery-");
  const entry = join(dir, "index.html");
  const block = join(dir, "card.html");
  const journal = join(tmpdir(), "frankframes-studio-transactions", createHash("sha256").update(await realpath(dir)).digest("hex"));
  await mkdir(journal, { recursive: true });
  t.after(() => rm(journal, { recursive: true, force: true }));
  await writeFile(entry, HTML);
  const saved = HTML.replace('<div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>',
    '<div data-clip-id="a" data-start="0" data-duration="1" data-composition-src="card.html"></div>');
  const child = '<main data-composition-id="card" data-width="640" data-height="360" data-fps="30" data-duration="1"><div data-clip-id="text" data-start="0" data-duration="1">Recuperado</div></main>';
  const manifest = { version: 1, changes: [{ path: "index.html", before: HTML, after: saved }, { path: "card.html", before: null, after: child }] };
  const moduleUrl = new URL("../src/studio-transaction.ts", import.meta.url).href;
  const crash = `import { applyTransaction } from ${JSON.stringify(moduleUrl)};
    applyTransaction(process.argv[1], process.argv[2], ${JSON.stringify(manifest)}, (step, index) => {
      if (step === "published" && index === 0) process.exit(23);
    });`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", crash, dir, journal], { encoding: "utf8" });
  assert.equal(result.status, 23, result.stderr);
  assert.equal(await readFile(entry, "utf8"), saved);
  await assert.rejects(readFile(block), { code: "ENOENT" });

  const studio = await startStudio({ entry });
  try {
    assert.equal(await readFile(block, "utf8"), child);
    const response = await fetch(new URL("/api/composition", studio.url));
    assert.equal(response.status, 200);
    const data = await response.json() as { instances: Array<{ id: string; origin: string }> };
    assert.ok(data.instances.some(instance => instance.id === "text" && instance.origin === "card.html"));
    await assert.rejects(readFile(join(journal, "journal.json")), { code: "ENOENT" });
  } finally { await studio.close(); }
});

test("EDT-125: histórico permanece após fechar, mover e reabrir a pasta do projeto", async t => {
  const parent = await tempDir(t, "ff-studio-portable-history-");
  const from = join(parent, "criação"), to = join(parent, "revisão");
  await mkdir(from);
  const entry = join(from, "index.html");
  await writeFile(entry, HTML);
  const studio = await startStudio({ entry });
  const post = (session: StudioServer, route: string, body: unknown) => fetch(new URL(route, session.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const result = await post(studio, "/api/clips/a", { text: "Versão editada" });
    assert.equal(result.status, 200, await result.text());
    assert.match(await readFile(entry, "utf8"), /Versão editada/);
  } finally { await studio.close(); }
  await rename(from, to);
  const moved = join(to, "index.html");
  const reloaded = await startStudio({ entry: moved });
  try {
    const saved = await readFile(moved, "utf8");
    const response = await fetch(new URL("/api/history", reloaded.url));
    assert.equal(response.status, 200);
    const state = await response.json() as { canUndo: boolean };
    assert.equal(state.canUndo, true);
    assert.equal((await post(reloaded, "/api/undo", {})).status, 200);
    assert.equal(await readFile(moved, "utf8"), HTML);
    assert.equal((await post(reloaded, "/api/redo", {})).status, 200);
    assert.equal(await readFile(moved, "utf8"), saved);
  } finally { await reloaded.close(); }
});

test("EDT-125: uma queda após publicar a edição também recupera o passo de histórico", async t => {
  const dir = await tempDir(t, "ff-studio-recover-history-");
  const entry = join(dir, "index.html");
  const journal = join(tmpdir(), "frankframes-studio-transactions", createHash("sha256").update(await realpath(dir)).digest("hex"));
  await mkdir(journal, { recursive: true });
  t.after(() => rm(journal, { recursive: true, force: true }));
  await writeFile(entry, HTML);
  const saved = HTML.replace("Primeiro", "Edição recuperada");
  const moduleUrl = new URL("../src/studio-project-history.ts", import.meta.url).href;
  const crash = `import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const [, project, journal, entry] = process.argv;
    const rename = fs.renameSync;
    fs.renameSync = (source, target) => {
      rename(source, target);
      if (target === entry) process.exit(23);
    };
    syncBuiltinESMExports();
    const { StudioProjectHistory } = await import(${JSON.stringify(moduleUrl)});
    new StudioProjectHistory(project, journal, entry).edit("editar texto", entry, process.env.FF_TEST_BEFORE, process.env.FF_TEST_AFTER);`;
  const env = { ...process.env, FF_TEST_BEFORE: HTML, FF_TEST_AFTER: saved };
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", crash, dir, journal, entry], { encoding: "utf8", env });
  assert.equal(result.status, 23, result.stderr);
  assert.equal(await readFile(entry, "utf8"), saved);
  const studio = await startStudio({ entry });
  try {
    const loaded = await fetch(new URL("/api/history", studio.url));
    assert.equal(loaded.status, 200);
    assert.equal((await loaded.json() as { undo: string }).undo, "editar texto");
    const undo = await fetch(new URL("/api/undo", studio.url), {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    assert.equal(undo.status, 200, await undo.text());
    assert.equal(await readFile(entry, "utf8"), HTML);
  } finally { await studio.close(); }
});

test("estúdio lê, edita, insere clips e serve a prévia", async (t) => {
  const dir = await tempDir(t, "ff-studio-test-");
  const entry = join(dir, "comp.html");
  await writeFile(entry, HTML, "utf8");
  let server: StudioServer | undefined;
  try {
    server = await startStudio({ entry });

    const composition = await fetch(`${server.url}api/composition`);
    assert.equal(composition.status, 200);
    assert.equal(composition.headers.get("cache-control"), "no-store");
    const payload = (await composition.json()) as CompositionPayload;
    assert.equal(payload.duration, 2);
    assert.equal(payload.clips.length, 2);
    const a = payload.clips.find((clip) => clip.id === "a");
    assert.ok(a !== undefined);
    assert.equal(a.duration, 1);
    assert.equal(a.start, 0);
    assert.equal(a.playbackRate, 1);
    assert.equal(a.text, "Primeiro");

    const patch = await fetch(`${server.url}api/clips/a`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ attributes: { "data-duration": "0.5" } }),
    });
    assert.equal(patch.status, 200);
    const patched = (await patch.json()) as { ok: boolean; duration: number | null; diagnostics: unknown[] };
    assert.equal(patched.ok, true);
    assert.ok(Array.isArray(patched.diagnostics));
    const afterPatch = await readFile(entry, "utf8");
    assert.ok(afterPatch.includes('data-duration="0.5"'), "o arquivo precisa conter o novo valor");

    const invalid = await fetch(`${server.url}api/clips/a`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ attributes: { "data-start": "abc" } }),
    });
    assert.equal(invalid.status, 400);
    const invalidBody = (await invalid.json()) as { code: string; message: string };
    assert.equal(invalidBody.code, "E_CONTRACT_INVALID");
    assert.equal(await readFile(entry, "utf8"), afterPatch, "patch inválido não pode tocar no arquivo");

    const inserted = await fetch(`${server.url}api/clips`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ template: "text", start: 0, duration: 0.75 }),
    });
    assert.equal(inserted.status, 200);
    const insertedBody = (await inserted.json()) as { ok: boolean; id: string };
    assert.equal(insertedBody.ok, true);
    assert.match(insertedBody.id, /^clip-\d+$/);
    const loaded = loadComposition(await readFile(entry, "utf8"));
    assert.ok(loaded.clips.some((clip) => clip.id === insertedBody.id), "o contrato precisa ver o clip novo");

    const interfaceResponse = await fetch(`${server.url}`);
    assert.ok([200, 503].includes(interfaceResponse.status), `status inesperado: ${interfaceResponse.status}`);
    if (interfaceResponse.status === 503) assert.equal(await interfaceResponse.text(), "interface ausente\n");

    const preview = await fetch(`${server.url}preview`);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get("content-type") ?? "", /text\/html/);
    const previewHtml = await preview.text();
    assert.ok(previewHtml.includes("__ff"));
    assert.ok(previewHtml.includes("/__ff_fonts"));
  } finally {
    await server?.close();
  }
});

test("Studio salva fades do áudio e devolve os valores ao reler", async (t) => {
  const dir = await tempDir(t, "ff-studio-fades-");
  const entry = join(dir, "comp.html");
  await writeFile(entry, HTML.replace('<div data-clip-id="a"', '<audio src="a.wav" data-clip-id="a"').replace("Primeiro</div>", "</audio>"));
  const server = await startStudio({ entry });
  try {
    const response = await fetch(`${server.url}api/clips/a`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ attributes: { "data-fade-in": "0.2", "data-fade-out": "0.4" } }),
    });
    assert.equal(response.status, 200);
    const before = await readFile(entry, "utf8");
    for (const value of ["-1", "abc"]) {
      const invalid = await fetch(`${server.url}api/clips/a`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-fade-in": value } }) });
      assert.equal(invalid.status, 400);
      assert.equal(await readFile(entry, "utf8"), before);
    }
    const saved = loadComposition(await readFile(entry, "utf8"));
    const clip = saved.clips.find((item) => item.id === "a");
    assert.equal(clip?.fadeIn, 0.2);
    assert.equal(clip?.fadeOut, 0.4);
  } finally {
    await server.close();
  }
});

const MIXED = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>mix</title></head>
<body style="margin:0;background:#000">
<div data-composition-id="mix" data-width="640" data-height="360" data-fps="30" data-duration="4">
  <audio data-clip-id="a" data-track="3" src="a.wav" data-start="0" data-duration="1" data-fade-in="0.2"></audio>
  <video data-clip-id="v" data-has-audio="false" src="v.mp4" data-start="1" data-duration="1"></video>
  <div data-clip-id="titulo" data-start="2" data-duration="1">Oi</div>
  <div data-composition-id="cena" data-start="0" data-duration="2">
    <div data-clip-id="t" data-start="0" data-duration="1">Texto aninhado</div>
  </div>
</div>
</body>
</html>
`;

interface RichClip {
  id: string;
  tag: string;
  track: number;
  kind: string;
  hasAudio: boolean;
  mediaSrc: string | null;
  fadeIn: number | null;
  fadeOut: number | null;
  hasKeyframes: boolean;
  hasChildren: boolean;
  parentId: string | null;
  editable: boolean;
}

test("GET /api/composition devolve track, kind, mídia, parentId e editable", async (t) => {
  const dir = await tempDir(t, "ff-studio-test-");
  const entry = join(dir, "mix.html");
  await writeFile(entry, MIXED, "utf8");
  let server: StudioServer | undefined;
  try {
    server = await startStudio({ entry });
    const payload = (await (await fetch(`${server.url}api/composition`)).json()) as { clips: RichClip[] };
    const byId = new Map(payload.clips.map((clip) => [clip.id, clip]));

    const audio = byId.get("a");
    assert.ok(audio !== undefined);
    assert.equal(audio.kind, "audio");
    assert.equal(audio.track, 3);
    assert.equal(audio.hasAudio, true);
    assert.equal(audio.mediaSrc, "a.wav");
    assert.equal(audio.fadeIn, 0.2);
    assert.equal(audio.fadeOut, null);
    assert.equal(audio.parentId, null);
    assert.equal(audio.editable, true);

    const video = byId.get("v");
    assert.ok(video !== undefined);
    assert.equal(video.kind, "video");
    assert.equal(video.hasAudio, false);

    const title = byId.get("titulo");
    assert.ok(title !== undefined);
    assert.equal(title.kind, "text");
    assert.equal(title.hasKeyframes, false);
    assert.equal(title.hasChildren, false);

    const host = byId.get("cena");
    assert.ok(host !== undefined);
    assert.equal(host.kind, "video", "host de sub-composição conta como vídeo");
    assert.equal(host.hasChildren, true);
    assert.equal(host.editable, false, "host sem data-clip-id explícito não é editável");

    const nested = byId.get("t");
    assert.ok(nested !== undefined);
    assert.equal(nested.parentId, "cena");
    assert.equal(nested.editable, false, "clip aninhado nunca é editável");
    assert.equal(nested.kind, "text");
  } finally {
    await server?.close();
  }
});

test("o Studio serve timeline-math.js como JavaScript", async (t) => {
  const dir = await tempDir(t, "ff-studio-test-");
  const entry = join(dir, "comp.html");
  await writeFile(entry, HTML, "utf8");
  let server: StudioServer | undefined;
  try {
    server = await startStudio({ entry });
    const response = await fetch(`${server.url}timeline-math.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/javascript/);
    assert.match(await response.text(), /export function lastFrameTime/);
  } finally {
    await server?.close();
  }
});

test("POST /api/clips/<id>/transition grava, entra no histórico e recusa corpo inválido", async (t) => {
  const dir = await tempDir(t, "ff-studio-transition-");
  const entry = join(dir, "comp.html");
  await writeFile(entry, HTML, "utf8");
  let server: StudioServer | undefined;
  const send = async (id: string, body: unknown) => {
    const response = await fetch(`${server!.url}api/clips/${id}/transition`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  };
  const undo = () =>
    fetch(`${server!.url}api/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  try {
    server = await startStudio({ entry });
    const initial = await readFile(entry, "utf8");

    const created = await send("b", { preset: "dissolver", dur: 0.5 });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const written = await readFile(entry, "utf8");
    assert.match(written, /data-start="a - 0\.5"/);
    assert.match(written, /data-transition="dissolver"/);
    assert.equal(loadComposition(written).ok, true);

    const composition = (await (await fetch(`${server.url}api/composition`)).json()) as {
      clips: Array<{ id: string; start: number | null; motion: Record<string, Record<string, unknown>> }>;
    };
    const b = composition.clips.find((clip) => clip.id === "b");
    assert.equal(b?.start, 0.5);
    assert.deepEqual(
      { preset: b?.motion.transition?.preset, dur: b?.motion.transition?.dur, partner: b?.motion.transition?.partner },
      { preset: "dissolver", dur: 0.5, partner: "a" },
    );
    assert.equal(composition.clips.find((clip) => clip.id === "a")?.motion.transition, undefined);

    const longer = await send("b", { preset: "dissolver", dur: 0.8 });
    assert.equal(longer.status, 200);
    assert.match(await readFile(entry, "utf8"), /data-start="a - 0\.8"/);

    assert.equal((await undo()).status, 200);
    assert.equal(await readFile(entry, "utf8"), written, "desfazer volta à duração anterior");
    assert.equal((await undo()).status, 200);
    assert.equal(await readFile(entry, "utf8"), initial, "e à composição sem transição");

    const negative = await send("b", { preset: "dissolver", dur: -1 });
    assert.equal(negative.status, 400);
    assert.equal(negative.json.code, "E_ATTRIBUTE_INVALID");
    assert.equal((await send("b", { preset: "subir", dur: 0.5 })).status, 400, "preset que não é de transição");
    assert.equal((await send("b", { preset: "dissolver", dur: 5 })).status, 400, "sobreposição maior que os clips");
    const badDir = await send("b", { preset: "cortina", dur: 0.5, params: { dir: "diagonal" } });
    assert.equal(badDir.status, 400, "o contrato recusa dir inválido");
    assert.equal(badDir.json.code, "E_CONTRACT_INVALID");
    const noPreset = await send("b", { dur: 0.5 });
    assert.equal(noPreset.status, 400);
    assert.equal(noPreset.json.code, "E_BODY_INVALID");
    const gap = await send("a", { preset: "dissolver", dur: 0.5 });
    assert.equal(gap.status, 400);
    assert.equal(gap.json.code, "E_TRANSITION_GAP");
    assert.equal(await readFile(entry, "utf8"), initial, "pedidos recusados não tocam no arquivo");
  } finally {
    await server?.close();
  }
});


test("EDT-120: movimento em lote de áudio e vídeo é atômico e reversível", async (t) => {
  const dir = await tempDir(t, "ff-move-batch-");
  const entry = join(dir, "comp.html");
  const original = `<!doctype html><div data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="v" data-start="1" data-duration="2" data-track="1" src="v.mp4"></video><audio data-clip-id="a" data-start="2" data-duration="2" data-track="2" src="a.mp3"></audio></div>`;
  await writeFile(entry, original);
  const server = await startStudio({ entry });
  try {
    const info = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
    const post = (body: unknown) => fetch(`${server.url}api/clips/move-batch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    for (const body of [
      { ids: ["v", "missing"], delta: 1, revision: info.revision },
      { ids: ["v", "v"], delta: 1, revision: info.revision },
      { ids: ["v", "a"], delta: -2, revision: info.revision },
      { ids: ["v", "a"], delta: 1, revision: "stale" },
    ]) {
      assert.ok((await post(body)).status >= 400);
      assert.equal(await readFile(entry, "utf8"), original);
    }
    assert.equal((await post({ ids: ["v", "a"], delta: 1, revision: info.revision })).status, 200);
    const clips = loadComposition(await readFile(entry, "utf8")).clips;
    assert.deepEqual(clips.map(c => [c.id, c.start, c.track]), [["v", 2, 1], ["a", 3, 2]]);
    assert.equal((await fetch(`${server.url}api/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
  } finally { await server.close(); }
});

test("EDT-120: cadeias relativas preservam tempos fora da seleção e undo", async (t) => {
  const dir = await tempDir(t, "ff-move-relative-");
  const entry = join(dir, "comp.html");
  const original = `<!doctype html><div data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="a" data-start="1" data-duration="1"></div><div data-clip-id="b" data-start="a + 0.5" data-duration="1"></div><div data-clip-id="c" data-start="b" data-duration="1"></div><div data-clip-id="d" data-start="c - 0.25" data-duration="1"></div></div>`;
  await writeFile(entry, original);
  const server = await startStudio({ entry });
  try {
    const post = (ids: string[], delta: number, revision: string) => fetch(`${server.url}api/clips/move-batch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, delta, revision }) });
    for (const [ids, delta] of [[ ["a"], 0.25 ], [ ["b"], -0.25 ], [ ["a", "c"], 0.1 ], [ ["a", "b", "c", "d"], 0.25 ]] as Array<[string[], number]>) {
      const { revision } = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
      assert.equal((await post(ids, delta, revision)).status, 200);
      const changed = await readFile(entry, "utf8");
      const before = loadComposition(original).clips;
      const after = loadComposition(changed).clips;
      for (let i = 0; i < before.length; i++) {
        assert.ok(Math.abs(after[i]!.start! - (before[i]!.start! + (ids.includes(before[i]!.id) ? delta : 0))) < 1e-12);
        if (before[i]!.startExpr.kind === "reference") assert.equal(after[i]!.startExpr.kind, "reference");
      }
      if (ids.length === 4) assert.match(changed, /data-start="a \+ 0\.5"/);
      assert.equal((await fetch(`${server.url}api/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), original);
    }
    const { revision } = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
    assert.equal((await post(["a"], -2, revision)).status, 400);
    assert.equal(await readFile(entry, "utf8"), original);
  } finally { await server.close(); }
});

test("EDT-120: referências cruzadas com descendentes preservam tempos e undo", async (t) => {
  const dir = await tempDir(t, "ff-move-nested-");
  const entry = join(dir, "comp.html");
  const original = `<!doctype html><div data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="30"><div data-clip-id="a" data-start="1" data-duration="1"></div><div data-clip-id="sub" data-composition-id="sub" data-start="0" data-duration="10"><div data-clip-id="child" data-start="a + 1" data-duration="1"></div><div data-clip-id="deep-host" data-composition-id="deep" data-start="0" data-duration="5"><div data-clip-id="deep-child" data-start="child + 1" data-duration="1"></div></div></div><div data-clip-id="b" data-start="child + 1" data-duration="1"></div></div>`;
  await writeFile(entry, original);
  const server = await startStudio({ entry });
  try {
    const flatten = (clips: ReturnType<typeof loadComposition>["clips"]): typeof clips => clips.flatMap(c => [c, ...flatten(c.children)]);
    for (const id of ["a", "b", "sub"]) {
      const { revision } = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
      const response = await fetch(`${server.url}api/clips/move-batch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [id], delta: 0.5, revision }) });
      assert.equal(response.status, 200, await response.text());
      const before = flatten(loadComposition(original).clips);
      const after = flatten(loadComposition(await readFile(entry, "utf8")).clips);
      for (const clip of before) {
        const actual = after.find(c => c.id === clip.id)!;
        assert.ok(Math.abs(actual.start! - (clip.start! + (clip.id === id ? 0.5 : 0))) < 1e-12, clip.id);
        if (clip.startExpr.kind === "reference") {
          assert.equal(actual.startExpr.kind, "reference");
          if (actual.startExpr.kind === "reference") assert.equal(actual.startExpr.refId, clip.startExpr.refId);
        }
      }
      assert.equal((await fetch(`${server.url}api/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 200);
      assert.equal(await readFile(entry, "utf8"), original);
    }
  } finally { await server.close(); }
});

test("EDT-120: descendente sem ID editável recusa movimento sem gravar", async (t) => {
  const dir = await tempDir(t, "ff-move-nested-invalid-");
  const entry = join(dir, "comp.html");
  const original = `<!doctype html><div data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="a" data-start="1" data-duration="1"></div><div data-composition-id="sub" data-start="0" data-duration="10"><div data-start="a + 1" data-duration="1"></div></div></div>`;
  await writeFile(entry, original);
  const server = await startStudio({ entry });
  try {
    const { revision } = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
    const response = await fetch(`${server.url}api/clips/move-batch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: ["a"], delta: 1, revision }) });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, "E_MOVE_RELATIVE");
    assert.equal(await readFile(entry, "utf8"), original);
  } finally { await server.close(); }
});

test("colisão no temporário preserva arquivo e histórico (EDT-125)", async (t) => {
  const { link, unlink } = await import("node:fs/promises");
  const dir = await tempDir(t, "ff-studio-atomic-");
  const entry = join(dir, "comp.html");
  await writeFile(entry, HTML);
  const server = await startStudio({ entry });
  const uuid = "00000000-0000-4000-8000-000000000125";
  t.mock.method(crypto, "randomUUID", () => uuid);
  const post = (path: string, body: object = {}) => fetch(`${server.url}api/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const edit = () => post("clips/a", { attributes: { "data-duration": "0.5" } });
  const tmp = join(dir, `.comp.html.${uuid}.tmp`);
  try {
    await link(entry, tmp);
    assert.equal((await edit()).status, 500);
    assert.equal(await readFile(entry, "utf8"), HTML);
    assert.equal(await readFile(tmp, "utf8"), HTML);
    assert.equal((await (await fetch(`${server.url}api/history`)).json() as { canUndo: boolean }).canUndo, false);
    await unlink(tmp);
    assert.equal((await edit()).status, 200);
    const changed = await readFile(entry, "utf8");
    assert.notEqual(changed, HTML);
    const undoTmp = tmp;
    await link(entry, undoTmp);
    assert.equal((await post("undo")).status, 500);
    assert.equal(await readFile(entry, "utf8"), changed);
    assert.equal(await readFile(undoTmp, "utf8"), changed);
    assert.equal((await (await fetch(`${server.url}api/history`)).json() as { canUndo: boolean }).canUndo, true);
    await unlink(undoTmp);
    assert.equal((await post("undo")).status, 200);
    assert.equal(await readFile(entry, "utf8"), HTML);
    assert.equal((await post("redo")).status, 200);
    assert.equal(await readFile(entry, "utf8"), changed);
  } finally { await server.close(); }
});

test("leituras concorrentes da composição não impedem desfazer e refazer", { timeout: 45000 }, async (t) => {
  const dir = await tempDir(t, "ff-history-read-");
  const entry = join(dir, "comp.html");
  await writeFile(entry, HTML);
  const server = await startStudio({ entry });
  const post = (path: string, body: object = {}) => fetch(`${server.url}api/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  let running = true;
  const readers: Promise<void>[] = [];
  try {
    assert.equal((await post("clips/a", { attributes: { "data-duration": "0.5" } })).status, 200);
    const changed = await readFile(entry, "utf8");
    for (let i = 0; i < 8; i++) readers.push((async () => {
      while (running) {
        const response = await fetch(`${server.url}api/composition`);
        assert.equal(response.status, 200, await response.text());
      }
    })());
    for (let i = 0; i < 40; i++) {
      for (const direction of ["undo", "redo"]) {
        const response = await post(direction);
        assert.equal(response.status, 200, await response.text());
      }
    }
    assert.equal(await readFile(entry, "utf8"), changed);
  } finally {
    running = false;
    await Promise.all(readers);
    await server.close();
  }
});


test("preview lento não bloqueia edição", { timeout: 30000 }, async (t) => {
  const dir = await tempDir(t, "ff-preview-slow-");
  const entry = join(dir, "comp.html");
  await writeFile(entry, HTML);
  let release!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const server = await startStudio({ entry, beforePreviewAudio: async () => { entered(); await gate; } });
  let request: Promise<Response> | undefined;
  try {
    request = fetch(`${server.url}preview`);
    await Promise.race([paused, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("preview não iniciou")), 10000))]);
    const edit = await fetch(`${server.url}api/clips/a`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { "data-duration": "0.5" } }), signal: AbortSignal.timeout(3000) });
    assert.equal(edit.status, 200, await edit.text());
  } finally {
    release();
    if (request) await request;
    await server.close();
  }
});
