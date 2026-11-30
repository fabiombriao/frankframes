// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { renderComposition } from "../src/render.ts";
import assert from "node:assert/strict";
import { resolveChrome, startServer, openSessionFor } from "@frankframes/engine";
import { loadComposition } from "@frankframes/contract";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { annotateCompiled } from "../src/compile.ts";
import { splitClip, trimClipStart } from "../src/edit.ts";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";

const fps = { num: 30, den: 1 };
const frames = [39, 48, 57, 123, 132, 141];

test("divisão fora das transições preserva os quadros visíveis", { timeout: 120_000 }, async t => {
  try { await resolveChrome(); } catch { return t.skip("Chrome pinado indisponível"); }
  const dir = await tempDir(t, "ff-split-transition-visual-");
  for (const preset of ["dissolver", "empurrar"]) {
    const source = `<!doctype html><html><head><style>body{margin:0;background:#123}.box{position:absolute;width:320px;height:180px}.a{background:#f64}.b{background:#49c}.c{background:#fc4}</style></head><body><main data-composition-id="main" data-root="true" data-duration="9"><div class="box a" data-clip-id="a" data-start="0" data-duration="3"></div><div class="box b" data-clip-id="b" data-start="a - 1" data-duration="5" data-transition="${preset}"></div><div class="box c" data-clip-id="c" data-start="b - 1" data-duration="3" data-transition="${preset}"></div></main></body></html>`;
    const divided = splitClip(source, {clipId:"b", at:4.5, newId:"b2"});
    const capture = async (html:string) => {
      const composition = loadComposition(html); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
      const server = await startServer(dir, {page:{path:"index.html",html:annotateCompiled(html,composition).html}});
      const session = await openSessionFor(server,{url:`${server.url}index.html`,viewport:{width:320,height:180},gpu:"hardware",captureShots:3});
      try {
        const hashes:string[] = [];
        for (const frame of [65,75,85,130,134,136,145,185,195,205]) { await session.seekFrame(frame,fps); hashes.push((await session.capture()).sha256); }
        assert.deepEqual(session.pageErrors(), []); return hashes;
      } finally { await session.close(); await server.close(); }
    };
    const before = await capture(source);
    assert.deepEqual(await capture(divided), before, preset);
    assert.notEqual(before[0],before[2]); assert.notEqual(before[7],before[9]);
  }
});

test("aparo mantém pixels de entrada e saída no preview e na captura", { timeout: 300_000 }, async t => {
  try { await resolveChrome(); } catch { return t.skip("Chrome pinado indisponível"); }
  const dir = await tempDir(t, "ff-trim-visual-");
  for (const kind of ["own", "child", "static", "keys-own", "keys-child"]) {
    const motion = 'data-enter="surgir dur=2" data-exit="apagar dur=2"';
    const keys = `data-keyframes='[{"time":0,"opacity":0},{"time":2,"opacity":1},{"time":4,"opacity":0}]'`;
    const source = `<!doctype html><html><head><style>body{margin:0;background:#123}.box{width:150px;height:100px;background:#f64}</style></head><body><div data-composition-id="main" data-root="true" data-duration="6"><div data-clip-id="a" data-start="1" data-duration="4" ${kind === "own" ? motion : kind === "keys-own" ? keys : ""}><div class="box" ${kind === "child" ? motion : kind === "keys-child" ? keys : ""}></div></div></div></body></html>`;
    const trimmed = trimClipStart(trimClipStart(source, { clipId: "a", start: 1.1 }), { clipId: "a", start: 1.2 });
    for (const live of [false, true]) {
      const capture = async (html: string) => {
        const composition = loadComposition(html);
        assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
        const compiled = annotateCompiled(html, composition).html;
        const server = await startServer(dir, { ...(live ? { preview: { fps, frames: 180, autoplay: false } } : {}), page: { path: "index.html", html: compiled } });
        const session = await openSessionFor(server, { url: `${server.url}index.html`, viewport: { width: 320, height: 180 }, gpu: "software", captureShots: 3 });
        try {
          if (live) await session.evaluate("window.__ff.stopLive()");
          const hashes: string[] = [];
          for (const frame of frames) {
            await session.seekFrame(frame, fps);
            hashes.push((await session.capture()).sha256);
          }
          assert.deepEqual(session.pageErrors(), []);
          return hashes;
        } finally { await session.close(); await server.close(); }
      };
      const before = await capture(source);
      const after = await capture(trimmed);
      assert.deepEqual(after, before, `${kind}: ${live ? "preview" : "captura"}`);
      if (kind !== "static") {
        assert.notEqual(before[0], before[2], `${kind}: entrada deve mudar os pixels`);
        assert.notEqual(before[3], before[5], `${kind}: saída deve mudar os pixels`);
      }
    }
  }
});

test("aparo da entrada preserva pixels dos dois lados da transição", { timeout: 300_000 }, async t => {
  try { await resolveChrome(); } catch { return t.skip("Chrome pinado indisponível"); }
  const dir = await tempDir(t, "ff-trim-transition-");
  for (const preset of ["dissolver", "empurrar"]) {
    const source = `<!doctype html><html><head><style>body{margin:0;background:#123}.box{position:absolute;width:320px;height:180px}.a{background:#f64}.b{background:#49c}</style></head><body><div data-composition-id="main" data-root="true" data-duration="6"><div class="box a" data-clip-id="a" data-start="0" data-duration="4"></div><div class="box b" data-clip-id="b" data-start="a - 1" data-duration="2" data-transition="${preset}"></div></div></body></html>`;
    const trimmed = trimClipStart(source, { clipId: "b", start: 3.5 });
    for (const live of [false, true]) {
      const capture = async (html: string) => {
        const composition = loadComposition(html);
        assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
        const server = await startServer(dir, { ...(live ? { preview: { fps, frames: 180, autoplay: false } } : {}), page: { path: "index.html", html: annotateCompiled(html, composition).html } });
        const session = await openSessionFor(server, { url: `${server.url}index.html`, viewport: { width: 320, height: 180 }, gpu: "software", captureShots: 3 });
        try {
          if (live) await session.evaluate("window.__ff.stopLive()");
          const hashes: string[] = [];
          for (const frame of [105, 110, 115, 119, 120, 130]) {
            await session.seekFrame(frame, fps);
            hashes.push((await session.capture()).sha256);
          }
          assert.deepEqual(session.pageErrors(), []);
          return hashes;
        } finally { await session.close(); await server.close(); }
      };
      const before = await capture(source);
      assert.deepEqual(await capture(trimmed), before, `${preset}: ${live ? "preview" : "captura"}`);
      assert.notEqual(before[0], before[3]);
    }
  }
});

test("aparo da saída preserva pixels restantes da transição", { timeout: 120_000 }, async t => {
  try { await resolveChrome(); } catch { return t.skip("Chrome pinado indisponível"); }
  const dir = await tempDir(t, "ff-trim-outgoing-transition-");
  for (const preset of ["dissolver", "empurrar"]) {
    const source = `<!doctype html><style>body{margin:0;background:#123}.box{position:absolute;width:320px;height:180px}.a{background:#f64}.b{background:#49c}</style><main data-composition-id="main" data-duration="6"><div class="box a" data-clip-id="a" data-start="0" data-duration="4"></div><div class="box b" data-clip-id="b" data-start="a - 1" data-duration="2" data-transition="${preset}"></div></main>`;
    const trimmed = trimClipStart(source, { clipId: "a", start: 3.5 });
    for (const live of [false, true]) {
      const capture = async (html: string) => {
        const composition = loadComposition(html);
        assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
        const server = await startServer(dir, { ...(live ? { preview: { fps, frames: 180, autoplay: false } } : {}), page: { path: "index.html", html: annotateCompiled(html, composition).html } });
        const session = await openSessionFor(server, { url: `${server.url}index.html`, viewport: { width: 320, height: 180 }, gpu: "hardware", captureShots: 3 });
        try {
          if (live) await session.evaluate("window.__ff.stopLive()");
          const hashes: string[] = [];
          for (const frame of [105, 110, 115, 119, 120, 130]) {
            await session.seekFrame(frame, fps);
            hashes.push((await session.capture()).sha256);
          }
          assert.deepEqual(session.pageErrors(), []);
          return hashes;
        } finally { await session.close(); await server.close(); }
      };
      const before = await capture(source);
      assert.deepEqual(await capture(trimmed), before, `${preset}: ${live ? "preview" : "captura"}`);
      assert.notEqual(before[0], before[3]);
    }
  }
});

test("aceite GPU: aparo da saída preserva quadros exportados pela rota CEF/Vulkan", { timeout: 180_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE=1 em máquina com GPU compatível");
  const pair = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-trim-outgoing-gpu-");
  const entry = join(dir, "index.html");
  const source = `<!doctype html><style>body{margin:0;background:#123}.box{position:absolute;width:320px;height:180px}.a{background:#f64}.b{background:#49c}</style><main data-composition-id="main" data-width="320" data-height="180" data-fps="30" data-duration="6"><div class="box a" data-clip-id="a" data-start="0" data-duration="4"></div><div class="box b" data-clip-id="b" data-start="a - 1" data-duration="2" data-transition="empurrar"></div></main>`;
  const render = async (html: string, name: string) => {
    await writeFile(entry, html);
    const output = join(dir, `${name}.mp4`), messages: string[] = [];
    const result = await renderComposition({ entry, ...pair, outPath: output, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "draft", workers: 1,
      frameRange: { startFrame: 105, endFrame: 120 }, onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan");
    assert.equal(result.frames, 15);
    assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join("\n"));
    return output;
  };
  const before = await render(source, "before");
  const after = await render(trimClipStart(source, { clipId: "a", start: 3.5 }), "after");
  const audit = await compareA001Quality({ candidate: after, comparison: before, sceneStarts: [0] }, pair);
  assert.equal(audit.frames, 15);
  assert.deepEqual(audit.scenes.map(scene => scene.minimumFrameDb), ["inf"]);
});


test("transição em vídeo sintético preserva quadros renderizados após aparo", { timeout: 300_000 }, async t => {
  let pair;
  try { pair = await resolveFfmpeg(); await resolveChrome(); } catch { return t.skip("FFmpeg ou Chrome pinado indisponível"); }
  const dir = await tempDir(t, "ff-transition-video-");
  await promisify(execFile)(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=128x64:rate=10:duration=4", "-c:v", "mpeg4", "-y", join(dir, "source.mp4")]);
  const source = `<!doctype html><html><head><style>body{margin:0}video,div.clip{position:absolute;width:128px;height:64px}.clip{background:red}</style></head><body><main data-composition-id="main" data-root="true" data-width="128" data-height="64" data-fps="10" data-duration="5"><div class="clip" data-clip-id="a" data-start="0" data-duration="3"></div><video data-has-audio="false" data-clip-id="b" src="source.mp4" data-start="a - 1" data-duration="3" data-transition="empurrar"></video></main></body></html>`;
  const entry = join(dir, "index.html");
  const common = { entry, ...pair, gpu: "software" as const, workers: 1, preset: "draft" as const, frameRange: { startFrame: 25, endFrame: 35 } };
  await writeFile(entry, source);
  const before = await renderComposition({ ...common, outPath: join(dir, "before.mp4") });
  await writeFile(entry, trimClipStart(source, { clipId: "b", start: 2.5 }));
  const after = await renderComposition({ ...common, outPath: join(dir, "after.mp4") });
  assert.equal(before.hashes.size, 10);
  assert.deepEqual(after.hashes, before.hashes);
});
