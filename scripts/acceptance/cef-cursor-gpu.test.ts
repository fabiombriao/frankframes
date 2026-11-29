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
test('CEF Vulkan captura o primeiro quadro do movimento do cursor sobre vídeo animado', { timeout: 120_000 }, async (t) => {
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, 'ff-cursor-gpu-');
  await run(ffmpeg, ['-v','error','-f','lavfi','-i','testsrc2=size=256x256:rate=12:duration=1', '-c:v','h264_nvenc','-y',join(dir,'source.mp4')]);
  const entry = join(dir, 'index.html'), outPath = join(dir, 'out.mp4');
  await writeFile(entry, `<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.cursor{position:absolute;left:24px;top:24px;width:24px;height:24px;background:#ff00ff;animation:move 1s steps(1,end) both}@keyframes move{0%{transform:translateX(0)} 25%{transform:translateX(64px)} 50%{transform:translateX(128px)} 75%{transform:translateX(192px)}}</style><main data-composition-id="cursor" data-width="256" data-height="256" data-fps="12" data-duration="1"><video src="source.mp4" data-duration="1" data-has-audio="false"></video><div class="cursor"></div></main>`);
  const progress: string[] = [];
  const result = await renderComposition({ entry, outPath, ffmpeg, ffprobe, vram:true, strictVram:true, gpu:'hardware', workers:1, preset:'high', onProgress: (_s,_p,m) => { if (m) progress.push(m); } });
  t.diagnostic(`rota=${result.videoRoute}; ${progress.filter(x => /CEF|Vulkan/.test(x)).join('; ')}`);
  assert.equal(result.videoRoute, 'cef-vulkan');
  assert.equal(result.frames, 12);
  assert.match(progress.join('\n'), /12 frames, \d+ texturas, 0 software/);
  const pixels = (await run(ffmpeg,['-v','error','-i',outPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:3<<20})).stdout;
  assert.equal(pixels.length, 12*256*256*3);
  const verify = (data: Buffer) => {
  const color = (frame:number,x:number,y:number) => { const i=3*(frame*256*256+y*256+x); return [...data.subarray(i,i+3)]; };
  for (let frame=0;frame<12;frame++) {
    const pos=Math.floor(frame/3);
    for(let p=0;p<4;p++) {
      const [r,g,b]=color(frame,36+64*p,36);
      const magenta=r!>180 && b!>180 && g!<90;
      assert.equal(magenta,p===pos,`quadro ${frame}, posição ${p}: ${r},${g},${b}`);
    }
  }
  let difference=0;
  for(let y=130;y<200;y++) for(let x=20;x<220;x++) { const a=color(0,x,y), b=color(11,x,y); difference+=Math.abs(a[0]!-b[0]!); }
  assert.ok(difference>10000,`vídeo de fundo deve evoluir: ${difference}`);
  return difference;
  };
  t.diagnostic(`diferença de fundo entre quadros 0 e 11: ${verify(pixels)}`);
  const frozen = Buffer.from(pixels);
  const frameBytes = 256*256*3;
  pixels.copy(frozen, 3*frameBytes, 2*frameBytes, 3*frameBytes);
  assert.throws(() => verify(frozen), /quadro 3/);
  const frozenBackground = Buffer.from(pixels);
  for (let y=130;y<200;y++) for (let x=20;x<220;x++) {
    const start=3*(y*256+x); pixels.copy(frozenBackground, 11*frameBytes+start, start, start+3);
  }
  assert.throws(() => verify(frozenBackground), /vídeo de fundo deve evoluir/);
});
