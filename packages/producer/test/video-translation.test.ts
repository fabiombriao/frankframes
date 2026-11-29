import { test } from "node:test";
import assert from "node:assert/strict";
import { openSessionFor, resolveChrome, startServer } from "@frankframes/engine";
import { inspectFrame } from "../src/layered-capture.ts";
import { sampleTranslatedVideoImages } from "../src/video-translation.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("inspeciona imagens deslocadas dentro e fora do quadro e rejeita outras transformações", async (t) => {
  try { await resolveChrome(); } catch { t.skip("Chrome não encontrado"); return; }
  const dir = await tempDir(t, "ff-translation-");
  const html = `<!doctype html><style>html,body{margin:0}img{position:absolute;left:0;top:0;width:320px;height:180px}</style><main data-composition-id="a" data-root="true"><img data-ff-media="a" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="><img data-ff-media="b" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></main>`;
  const server = await startServer(dir, { page: { path: "index.html", html } });
  const session = await openSessionFor(server, { url: `${server.url}index.html`, viewport: { width: 320, height: 180 }, gpu: "software" });
  const sample = () => session.evaluate<any>(`(${sampleTranslatedVideoImages.toString()})()`);
  try {
    await session.evaluate(`document.querySelector('[data-ff-media=a]').style.transform='translate(40px, -20px)'; document.querySelector('[data-ff-media=b]').style.translate='320px 180px'`);
    assert.deepEqual(await sample(), [{ clipId: "a", x: 40, y: -20 }, { clipId: "b", x: 320, y: 180 }]);
    await session.evaluate(`document.querySelector('[data-ff-media=a]').style.transform='translate(-320px, 0px)'`);
    assert.equal((await sample())[0].x, -320);
    for (const transform of ['scale(2)', 'rotate(10deg)', 'perspective(200px)', 'translateZ(2px)']) {
      await session.evaluate(`document.querySelector('[data-ff-media=a]').style.transform=${JSON.stringify(transform)}`);
      await assert.rejects(sample, /transformação/);
    }
    await session.evaluate(`document.querySelector('[data-ff-media=a]').style.transform='none'; document.querySelector('[data-ff-media=a]').style.rotate='10deg'`);
    await assert.rejects(sample, /transformação/);
  } finally { await session.close(); await server.close(); }
});

test("inspeção registra duas translações e rejeita transformações incompatíveis", async (t) => {
  try { await resolveChrome(); } catch { t.skip("Chrome não encontrado"); return; }
  const dir = await tempDir(t, "ff-inspect-translation-");
  const html = `<!doctype html><style>html,body{margin:0}img{position:absolute;left:0;top:0;width:320px;height:180px;object-fit:fill}</style><main data-composition-id="a" data-root="true"><img data-ff-media="a" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="><img data-ff-media="b" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></main>`;
  const server = await startServer(dir, { page: { path: "index.html", html } });
  const session = await openSessionFor(server, { url: `${server.url}index.html`, viewport: { width: 320, height: 180 }, gpu: "software" });
  const inspect = (allow: boolean) => session.evaluate<any>(`(${inspectFrame.toString()})(false, ${allow})`);
  try {
    await session.evaluate(`document.querySelector('[data-ff-media=a]').style.transform='translate(-80px, 20px)'; document.querySelector('[data-ff-media=b]').style.translate='75% -10px'; globalThis.__ff={settle:async()=>{}}`);
    assert.match((await inspect(false)).error, /vídeo/);
    const result = await inspect(true);
    assert.deepEqual(result.videoLayers.map((layer: any) => layer.video.translation), [[-80, 20], [240, -10]]);
    for (const transform of ['scale(2)', 'rotate(10deg)', 'translateZ(2px)']) {
      await session.evaluate(`document.querySelector('[data-ff-media=a]').style.transform=${JSON.stringify(transform)}`);
      assert.match((await inspect(true)).error, /transformação/);
    }
    await session.evaluate(`document.querySelector('[data-ff-media=a]').style.transform='none'; document.body.style.transform='scale(1)'`);
    assert.match((await inspect(true)).error, /transformação/);
    await session.evaluate(`document.body.style.transform='none'; document.querySelector('[data-ff-media=a]').style.scale='1'`);
    assert.match((await inspect(true)).error, /transformação/);
    await session.evaluate(`document.querySelector('main').setAttribute('data-portrait-stack',''); const a=document.querySelector('[data-ff-media=a]'), b=document.querySelector('[data-ff-media=b]'); a.style.scale='none'; a.style.height='90px'; b.style.translate='none'; b.style.height='90px'; b.style.top='90px';`);
    const portrait = await inspect(true);
    assert.equal(portrait.video?.clipId, 'a', JSON.stringify(portrait));
    assert.equal(portrait.bottomVideo?.clipId, 'b');
    await session.evaluate(`document.querySelector('[data-ff-media=b]').style.transform='translateX(5px)'`);
    assert.match((await inspect(true)).error, /translação incompatível no retrato/);
  } finally { await session.close(); await server.close(); }
});
