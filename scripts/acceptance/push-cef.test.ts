import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../test-support/temp.ts';
import { resolveFfmpeg } from '../../packages/producer/src/ffmpeg.ts';
import { renderComposition } from '../../packages/producer/src/render.ts';

const run = promisify(execFile);
test('duas fontes em deslocamento no CEF Vulkan', {timeout:300000}, async t => {
  if (process.env.FF_ACCEPT_PUSH_CEF !== '1') return t.skip('ative FF_ACCEPT_PUSH_CEF=1');
  const {ffmpeg,ffprobe} = await resolveFfmpeg();
  const dir = await tempDir(t, 'ff-push-cef-');
  for (const color of ['red','blue']) await run(ffmpeg, ['-v','error','-f','lavfi','-i',`color=${color}:s=256x256:r=4:d=1`,'-c:v','h264_nvenc','-y',join(dir,`${color}.mp4`)]);
  const entry = join(dir,'index.html');
  await writeFile(entry, `<!doctype html><head><style>html,body{margin:0;overflow:hidden}video{position:absolute;inset:0;width:100%;height:100%;object-fit:fill}#a{animation:out 1s linear both}#b{animation:in 1s linear both}@keyframes out{from{transform:translateX(0)}to{transform:translateX(-100%)}}@keyframes in{from{transform:translateX(100%)}to{transform:translateX(0)}}</style></head><body><main data-composition-id="main" data-root="true" data-width="256" data-height="256" data-fps="4" data-duration="1"><video id="a" data-clip-id="a" src="red.mp4" data-start="0" data-duration="1" data-has-audio="false"></video><video id="b" data-clip-id="b" src="blue.mp4" data-start="0" data-duration="1" data-has-audio="false"></video></main></body>`);
  const outPath = join(dir,'out.mp4'); const messages:string[] = [];
  const result = await renderComposition({entry,outPath,ffmpeg,ffprobe,gpu:'hardware',vram:true,strictVram:true,workers:1,preset:'high',onProgress:(_s,_p,m)=>{if(m)messages.push(m)}});
  assert.equal(result.videoRoute,'cef-vulkan');
  assert.match(messages.join('\n'), /4 frames, \d+ texturas, 0 software/);
  const pixels = (await run(ffmpeg,['-v','error','-i',outPath,'-vf','scale=4:1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer'})).stdout;
  assert.equal(pixels.length, 4*4*3);
  const rgb = (frame:number, x:number) => [...pixels.subarray((frame*4+x)*3,(frame*4+x)*3+3)];
  for (const [frame,x,color] of [[0,0,'red'],[0,3,'red'],[2,0,'red'],[2,3,'blue'],[3,2,'blue'],[3,3,'blue']] as const) {
    const p = rgb(frame,x); t.diagnostic(`quadro ${frame} posição ${x}: ${p}`);
    if (color === 'red') assert.ok(p[0]! > 180 && p[2]! < 50); else assert.ok(p[2]! > 180 && p[0]! < 50);
  }
  const partial = join(dir, 'partial.mp4');
  const sliced = await renderComposition({entry,outPath:partial,ffmpeg,ffprobe,gpu:'hardware',vram:true,strictVram:true,workers:1,preset:'high',frameRange:{startFrame:1,endFrame:4}});
  assert.equal(sliced.videoRoute, 'cef-vulkan');
  const cropped = (await run(ffmpeg,['-v','error','-i',partial,'-vf','scale=4:1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer'})).stdout;
  assert.equal(cropped.length, 3*4*3);
  for (let i = 0; i < cropped.length; i++) assert.ok(Math.abs(cropped[i]! - pixels[i+12]!) <= 8, `componente ${i}: ${cropped[i]} versus ${pixels[i+12]}`);
});

test('preset empurrar do FrankFrames no CEF Vulkan', {timeout:300000}, async t => {
  if (process.env.FF_ACCEPT_PUSH_CEF !== '1') return t.skip('ative FF_ACCEPT_PUSH_CEF=1');
  const {ffmpeg,ffprobe} = await resolveFfmpeg();
  const dir = await tempDir(t, 'ff-push-preset-cef-');
  for (const color of ['red','blue']) await run(ffmpeg, ['-v','error','-f','lavfi','-i',`color=${color}:s=256x256:r=4:d=1`,'-c:v','h264_nvenc','-y',join(dir,`${color}.mp4`)]);
  const entry = join(dir,'index.html');
  await writeFile(entry, `<!doctype html><html><head><style>html,body{margin:0;overflow:hidden}video{position:absolute;inset:0;width:100%;height:100%;object-fit:fill}</style></head><body><main data-composition-id="main" data-root="true" data-width="256" data-height="256" data-fps="4" data-duration="1"><video data-clip-id="a" src="red.mp4" data-start="0" data-duration="1" data-has-audio="false"></video><video data-clip-id="b" src="blue.mp4" data-start="a - 1" data-duration="1" data-transition="empurrar curve=linear" data-has-audio="false"></video></main></body></html>`);
  const outPath = join(dir,'out.mp4');
  const result = await renderComposition({entry,outPath,ffmpeg,ffprobe,gpu:'hardware',vram:true,strictVram:true,workers:1,preset:'high'});
  assert.equal(result.videoRoute,'cef-vulkan');
  const pixels = (await run(ffmpeg,['-v','error','-i',outPath,'-vf','scale=4:1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer'})).stdout;
  const rgb = (frame:number, x:number) => [...pixels.subarray((frame*4+x)*3,(frame*4+x)*3+3)];
  const left = rgb(2,0), right = rgb(2,3);
  t.diagnostic(`meio: esquerda ${left}, direita ${right}`);
  assert.ok(left[0]! > 180 && left[2]! < 50);
  assert.ok(right[2]! > 180 && right[0]! < 50);
});


