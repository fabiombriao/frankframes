import { test } from "node:test";
import assert from "node:assert/strict";
import { openSessionFor, resolveChrome, startServer } from "@frankframes/engine";
import { planExperimentalVideoBlend } from "../src/video-blend-plan.ts";
import { inspectBrowserVideoLayers } from "../src/video-scene.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("inspeção experimental lê vídeos reais em ordem e opacidade, sem ativar produção", async (t) => {
  try { await resolveChrome(); } catch { t.skip("Chrome não encontrado"); return; }
  const dir = await tempDir(t, "ff-scene-");
  const html = `<!doctype html><style>html,body{margin:0} video{position:absolute;inset:0;width:320px;height:180px;object-fit:fill;object-position:50% 50%}</style><div data-composition-id="main" data-root="true"><video data-clip-id="a"></video><video data-clip-id="b" style="opacity:.5"></video></div>`;
  const server = await startServer(dir, { page: { path: "index.html", html } });
  const session = await openSessionFor(server, { url: `${server.url}index.html`, viewport: { width: 320, height: 180 }, gpu: "software" });
  try {
    const clips = [{ clipId: "a", start: 0, duration: 3, offset: 1, playbackRate: 1 }, { clipId: "b", start: 0, duration: 3, offset: 0, playbackRate: 1 }];
    const scene = await inspectBrowserVideoLayers(session, clips, { num: 4, den: 1 }, 1);
    assert.deepEqual(scene.videoLayers?.map((x) => [x.video.clipId, x.opacity, x.sourceFrame]), [["a", 1, 5], ["b", .5, 1]]);
    const plan = await planExperimentalVideoBlend(session, clips, { num: 4, den: 1 }, 1, [
      { clipId: "a", path: "a.mp4", alpha: "opaque", width: 320, height: 180 },
      { clipId: "b", path: "b.mp4", alpha: "straight", width: 320, height: 180 },
    ], { width: 320, height: 180 }, true);
    assert.deepEqual(plan.inputs.map((input) => [input.path, input.sourceFrame]), [["a.mp4", 5], ["b.mp4", 1]]);
    assert.match(plan.shader, /0\.500000000/);
    await session.evaluate(`document.querySelector('[data-clip-id="b"]').style.zIndex = '2'`);
    await assert.rejects(() => inspectBrowserVideoLayers(session, clips, { num: 4, den: 1 }, 1), /empilhamento/);
  } finally { await session.close(); await server.close(); }
});
