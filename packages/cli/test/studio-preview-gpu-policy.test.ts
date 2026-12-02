import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileDigest, frameCacheKey, probeVideo } from "@frankframes/engine";
import { resolveFfmpeg } from "@frankframes/producer";
import { vulkanRotation } from "../../producer/src/layered-vram.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("Studio usa proxy ou extração Vulkan conforme a prévia suportada", { timeout: 120_000 }, async t => {
  const video = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!video || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const pair = await resolveFfmpeg(), dir = await tempDir(t, "ff-studio-preview-gpu-");
  const entry = join(dir, "index.html"), input = join(dir, "source.mp4"), home = join(dir, "home");
  await copyFile(video, input);
  await writeFile(entry, '<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="0.2"><video data-clip-id="v" data-start="0" data-duration="0.2" data-has-audio="false" src="source.mp4"></video></main>');
  const info = await probeVideo(pair.ffprobe, input);
  const expected = frameCacheKey({ digest: await fileDigest(input), fps: { num: 30, den: 1 }, offset: 0, duration: 0.2, vulkan: true, vulkanFilters: vulkanRotation(info.rotation, info.displayWidth, info.displayHeight) });
  const oldHome = process.env.FRANKFRAMES_HOME;
  process.env.FRANKFRAMES_HOME = home;
  let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
  try {
    studio = await startStudio({ entry, rememberProject: false });
    const response = await fetch(new URL('/preview', studio.url));
    assert.equal(response.status, 200, await response.clone().text());
    const html = await response.text();
    if([0,90,-90,180,-180,270,-270].includes(info.rotation)){
      assert.match(html,/"videoProxy"/);assert.ok(!html.includes(expected));
      const dirs=(await readdir(join(home,'cache','proxies'),{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name));
      assert.equal(dirs.length,1);assert.ok((await readFile(join(home,'cache','proxies',dirs[0]!.name,'proxy.mp4'))).length>0);
      t.diagnostic(`Studio usou proxy Vulkan para rotação ${info.rotation}.`);
    }else{
      assert.ok(html.includes(expected));const jpeg = await readFile(join(home, 'cache', 'frames', expected, '000000.jpg'));
      assert.equal(jpeg[0], 0xff); assert.equal(jpeg[1], 0xd8);
      t.diagnostic(`Studio usou cache Vulkan; JPEG de ${jpeg.length} bytes no host`);
    }
  } finally {
    await studio?.close();
    if (oldHome === undefined) delete process.env.FRANKFRAMES_HOME; else process.env.FRANKFRAMES_HOME = oldHome;
  }
});
