// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveChrome, startServer, openSessionFor } from "@frankframes/engine";
import { loadComposition } from "@frankframes/contract";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { annotateCompiled } from "../src/compile.ts";
import { trimClipStart } from "../src/edit.ts";

const fps = { num: 30, den: 1 };
const frames = [39, 48, 57, 123, 132, 141];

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
