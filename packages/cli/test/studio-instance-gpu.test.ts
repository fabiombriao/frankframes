// FrankFrames — proprietário. Aceite opt-in de restauração por instância em CEF/Vulkan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renderComposition, resolveFfmpeg } from "@frankframes/producer";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-115: restauração isolada por instância chega ao MP4 CEF/Vulkan", { timeout: 120000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE=1 e o helper CEF");
  const pair = await resolveFfmpeg();
  await withTempDir("ff-instance-reset-gpu-", async dir => {
    const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
    const source = '<main data-composition-id="sub"><style>.box{position:absolute;inset:0;background-color:#0000ff}</style><div class="box" data-clip-id="box" data-start="0" data-duration="1"></div></main>';
    await writeFile(sub, source);
    await writeFile(entry, '<main data-composition-id="root" data-width="256" data-height="128" data-fps="12" data-duration="1" style="position:relative;width:256px;height:128px;background:#000"><div data-clip-id="a" data-composition-src="sub.html" data-start="0" data-duration="1" style="position:absolute;left:0;top:0;width:128px;height:128px"></div><div data-clip-id="b" data-composition-src="sub.html" data-start="0" data-duration="1" style="position:absolute;left:128px;top:0;width:128px;height:128px"></div></main>');
    const studio = await startStudio({ entry, rememberProject: false });
    const post = (body: object) => fetch(new URL('/api/instances/property', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const revisions = async () => await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string; instanceRevision: string };
    const render = async (name: string) => {
      const output = join(dir, name + '.mp4'), messages: string[] = [];
      const result = await renderComposition({ entry, outPath: output, ...pair, gpu: 'hardware', vram: true, strictVram: true, codec: 'av1', preset: 'draft', workers: 1,
        frameRange: { startFrame: 3, endFrame: 4 }, onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
      assert.equal(result.videoRoute, 'cef-vulkan'); assert.equal(result.frames, 1);
      assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join('\n'));
      const pixel = (x: number) => execFileSync(pair.ffmpeg, ['-v', 'error', '-xerror', '-init_hw_device', 'vulkan=vk:NVIDIA', '-filter_hw_device', 'vk',
        '-hwaccel', 'vulkan', '-hwaccel_device', 'vk', '-hwaccel_output_format', 'vulkan', '-i', output,
        '-vf', `libplacebo=w=2:h=2:crop_x=${x}:crop_y=64:crop_w=2:crop_h=2:format=rgba:colorspace=gbr:range=pc,hwdownload,format=rgba`,
        '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1024 });
      return [pixel(64), pixel(192)];
    };
    try {
      assert.equal((await post({ instanceId: 'a/box', property: 'background-color', value: '#ff0000', ...(await revisions()) })).status, 200);
      assert.equal((await post({ instanceId: 'a/box', property: 'opacity', value: '0.25', ...(await revisions()) })).status, 200);
      const edited = await render('editado');
      assert.ok(edited[0]![0]! > edited[0]![2]! + 25, 'primeira instância deve ficar vermelha');
      assert.ok(edited[1]![2]! > edited[1]![0]! + 80, 'segunda instância deve continuar azul');
      assert.equal((await post({ instanceId: 'a/box', property: 'opacity', value: null, ...(await revisions()) })).status, 200);
      const opacityReset = await render('opacidade-restaurada');
      assert.ok(opacityReset[0]![0]! > edited[0]![0]! + 60, 'restaurar opacidade deve recuperar a intensidade');
      assert.ok(Math.abs(opacityReset[1]![2]! - edited[1]![2]!) < 12, 'a segunda instância deve permanecer azul');
      assert.equal((await post({ instanceId: 'a/box', property: 'background-color', value: null, ...(await revisions()) })).status, 200);
      const reset = await render('restaurado');
      for (const sample of reset) assert.ok(sample[2]! > sample[0]! + 80, 'ambas devem voltar a azul');
      assert.deepEqual(await readFile(sub, 'utf8'), source);
    } finally { await studio.close(); }
  });
});
