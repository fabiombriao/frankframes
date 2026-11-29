import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../test-support/temp.ts';
import { resolveFfmpeg } from '../../packages/producer/src/ffmpeg.ts';
import { renderComposition } from '../../packages/producer/src/render.ts';
import { planVideoFrames } from '../../packages/producer/src/video-timing.ts';

const run = promisify(execFile);
test('índices independentes em cortes nas rotas CEF e camadas', {timeout: 600000}, async t => {
  if (process.env.FF_ACCEPT_BLEND_CEF !== '1') return t.skip('ative FF_ACCEPT_BLEND_CEF=1');
  const {ffmpeg, ffprobe} = await resolveFfmpeg();
  const dir = await tempDir(t, 'ff-independent-');
  const lum = "if(mod(floor(N/pow(2,floor(Y/32))),2),192,64)";
  await run(ffmpeg, ['-v','error','-f','lavfi','-i',`nullsrc=size=256x256:rate=4:duration=6,geq=lum='${lum}':cb=128:cr=128`,'-c:v','h264_nvenc','-pix_fmt','yuv420p','-y',join(dir,'source.mp4')]);
  for (const rate of [.75, 1.25]) for (const cef of [false, true]) {
    const entry = join(dir, 'index.html');
    await writeFile(entry, `<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:fill}</style><main data-composition-id="main" data-root="true" data-width="256" data-height="256" data-fps="4" data-duration="2"><video data-clip-id="a" src="source.mp4" data-start="0" data-duration="2" data-offset="0.5" data-playback-rate="${rate}" data-has-audio="false"></video></main>`);
    const outPath = join(dir, `out-${rate}-${cef}.mp4`);
    const result = await renderComposition({entry,outPath,ffmpeg,ffprobe,gpu:cef?'hardware':'software', ...(cef ? {vram:true,strictVram:true} : {layered:true}), workers:1,preset:'high',...(cef ? {frameRange:{startFrame:1,endFrame:8}} : {})});
    assert.equal(result.videoRoute, cef ? 'cef-vulkan' : 'camadas');
    const pixels = (await run(ffmpeg,['-v','error','-i',outPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:8_000_000})).stdout;
    const stride = 256*256*3;
    const start = cef ? 1 : 0, count = 8 - start;
    assert.equal(pixels.length, count*stride);
    const plan = planVideoFrames({start:0,offset:.5,duration:2,playbackRate:rate},{num:4,den:1},0,count,start);
    for (let f=0; f<count; f++) {
      const req = plan.requested.filter(x => x.output <= f).at(-1)!;
      const expected = plan.seekFrame + req.raw;
      let actual = 0;
      for (let bit=0; bit<8; bit++) if (pixels[f*stride+((bit*32+16)*256+128)*3]! > 128) actual |= 1<<bit;
      assert.equal(actual, expected, `rota=${result.videoRoute} velocidade=${rate} quadro=${f+start}`);
    }
    t.diagnostic(`rota=${result.videoRoute}, velocidade=${rate}, quadros=${start}..7`);
  }
});
