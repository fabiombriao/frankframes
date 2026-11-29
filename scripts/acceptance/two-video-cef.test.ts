import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../test-support/temp.ts';
import { resolveFfmpeg } from '../../packages/producer/src/ffmpeg.ts';
import { renderComposition } from '../../packages/producer/src/render.ts';
const run=promisify(execFile);
test('duas fontes com opacidade no CEF Vulkan', {timeout:300000}, async t => {
  if (process.env.FF_ACCEPT_BLEND_CEF !== '1') return t.skip('ative FF_ACCEPT_BLEND_CEF=1');
  const {ffmpeg,ffprobe}=await resolveFfmpeg(); const dir=await tempDir(t,'ff-blend-cef-');
  for (const fps of [4, 8]) {
  for (const color of ['red','blue']) await run(ffmpeg,['-v','error','-f','lavfi','-i',`color=${color}:s=256x256:r=${fps}:d=1.25`,'-c:v','h264_nvenc','-y',join(dir,`${color}.mp4`)]);
  const entry=join(dir,'index.html'); await writeFile(entry,`<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:fill}#b{animation:fade 1s linear both}@keyframes fade{0%,25%{opacity:0}75%,100%{opacity:1}}</style><main data-composition-id="main" data-root="true" data-width="256" data-height="256" data-fps="${fps}" data-duration="1.25"><video data-clip-id="a" src="red.mp4" data-start="0" data-duration="0.75" data-has-audio="false"></video><video id="b" data-clip-id="b" src="blue.mp4" data-start="0.25" data-duration="1" data-has-audio="false"></video></main>`);
  const outPath=join(dir,'out.mp4'); const messages:string[]=[];
  const result=await renderComposition({entry,outPath,ffmpeg,ffprobe,gpu:'hardware',vram:true,strictVram:true,workers:1,preset:'high',onProgress:(_s,_p,m)=>{if(m)messages.push(m)}});
  assert.equal(result.videoRoute,'cef-vulkan'); assert.match(messages.join('\n'),new RegExp(`${fps * 1.25} frames, \\d+ texturas, 0 software`));
  const pixels=(await run(ffmpeg,['-v','error','-i',outPath,'-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer'})).stdout;
  t.diagnostic(`RGB ${[...pixels]}`); assert.equal(pixels.length, fps * 1.25 * 3);
  const pixel = (frame:number) => [...pixels.subarray(frame*3,frame*3+3)];
  assert.ok(pixel(0)[0]! > 200 && pixel(0)[2]! < 30);
  assert.ok(pixel(fps/2)[0]! > 90 && pixel(fps/2)[2]! > 90);
  assert.ok(pixel(fps*1.25-1)[0]! < 30 && pixel(fps*1.25-1)[2]! > 200);
  for (const [startFrame,endFrame] of [[0,1],[1,fps],[fps/2,fps*1.25],[fps*0.75,fps*1.25]] as const) {
    const partial=join(dir,`partial-${fps}-${startFrame}.mp4`);
    const sliced=await renderComposition({entry,outPath:partial,ffmpeg,ffprobe,gpu:'hardware',vram:true,strictVram:true,workers:1,preset:'high',frameRange:{startFrame,endFrame}});
    assert.equal(sliced.videoRoute,'cef-vulkan');
    const actual=(await run(ffmpeg,['-v','error','-i',partial,'-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer'})).stdout;
    assert.equal(actual.length,(endFrame-startFrame)*3);
    for(let i=0;i<actual.length;i++) assert.ok(Math.abs(actual[i]!-pixels[i+startFrame*3]!)<=5, `fps ${fps} intervalo [${startFrame},${endFrame}) componente ${i}: ${actual[i]} versus ${pixels[i+startFrame*3]}`);
  }
  }
});
