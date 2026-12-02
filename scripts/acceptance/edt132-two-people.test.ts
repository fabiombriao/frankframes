// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadComposition } from '@frankframes/contract';
import { analyzeFaces, renderComposition, resolveFfmpeg } from '@frankframes/producer';
import { startStudio } from '../../packages/cli/src/studio-server.ts';
import { trackFaces } from '../../packages/producer/src/face-tracks.ts';
import { withTempDir } from '../test-support/temp.ts';

test('EDT-132: rostos reais distintos com oclusão, inversão e exportação GPU', {timeout:180000}, async t => {
  const left = process.env.FRANKFRAMES_FACE_PERSON_A, right = process.env.FRANKFRAMES_FACE_PERSON_B;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== '1' || !left || !right) return t.skip('configure aceite GPU e dois vídeos locais distintos');
  await withTempDir('ff-two-real-faces-', async dir => {
    const {ffmpeg, ffprobe} = await resolveFfmpeg(), run = promisify(execFile);
    const media = join(dir, 'two.mp4'), entry = join(dir, 'index.html'), output = join(dir, 'vertical.mp4');
    // Dois takes independentes; a segunda metade sai temporariamente do quadro por posição Vulkan.
    const graph = "[0:v][1:v]libplacebo=inputs=2:w=720:h=640:pos_x='if(eq(idx,1)*between(t,0.75,1.25),720,idx*360)':pos_y=0:pos_w=360:pos_h=640:format=nv12,format=vulkan[out]";
    await run(ffmpeg, ['-nostdin','-v','error','-xerror','-init_hw_device','vulkan=vk:NVIDIA','-filter_hw_device','vk',
      '-hwaccel','vulkan','-hwaccel_device','vk','-hwaccel_output_format','vulkan','-ss','1','-i',left,
      '-hwaccel','vulkan','-hwaccel_device','vk','-hwaccel_output_format','vulkan','-ss','1','-i',right,
      '-t','2.5','-filter_complex',graph,'-map','[out]','-map','0:a:0','-c:a','copy','-c:v','h264_vulkan','-b:v','3M',media], {windowsHide:true});
    const evidence = await analyzeFaces(media, 0, 2);
    assert.equal(evidence.videoDecoder, 'D3D11VideoDecoder'); assert.match(evidence.adapter, /NVIDIA/);
    const counts = evidence.samples.map(sample => ({time:sample.time, left:sample.faces.filter(face => face.x+face.width/2 < .5).length, right:sample.faces.filter(face => face.x+face.width/2 >= .5).length}));
    assert.ok(counts.some(sample => sample.time < .5 && sample.left && sample.right), JSON.stringify(counts));
    assert.ok(counts.some(sample => sample.time >= .75 && sample.time <= 1.25 && sample.left && !sample.right), JSON.stringify(counts));
    assert.ok(counts.some(sample => sample.time >= 1.5 && sample.left && sample.right), JSON.stringify(counts));
    const rightKeys = trackFaces(evidence.samples, evidence.aspect).right.keys;
    const focusAt = (time:number) => {
      const after = rightKeys.findIndex(key => key.time >= time);
      if (after <= 0) return rightKeys[Math.max(0, after)]!;
      const a = rightKeys[after - 1]!, b = rightKeys[after]!, f = (time - a.time) / (b.time - a.time);
      return {focusX:a.focusX + (b.focusX-a.focusX)*f, focusY:a.focusY + (b.focusY-a.focusY)*f};
    };
    const held = focusAt(.75);
    for (const time of [1, 1.25]) { const point = focusAt(time); assert.ok(Math.abs(point.focusX-held.focusX)<1e-6 && Math.abs(point.focusY-held.focusY)<1e-6, `foco oscilou na oclusão em ${time}`); }
    const source = '<main data-composition-id="base" data-width="720" data-height="640" data-fps="30" data-duration="2"><video data-clip-id="interview" src="two.mp4" data-start="0" data-duration="2"></video></main>';
    await writeFile(entry, source);
    let studio = await startStudio({entry,rememberProject:false});
    const post = (path:string, body:object) => fetch(new URL(path,studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const revision = async () => ((await (await fetch(new URL('/api/composition',studio.url))).json()) as {revision:string}).revision;
    try {
      const analysis = await post('/api/reframe/analyze', {clipId:'interview',start:0,end:2,revision:await revision()});
      const result = await analysis.json() as {token:string;decoder:string;adapter:string;left:number;right:number;review:boolean;missedRanges:{left:{start:number;end:number}[];right:{start:number;end:number}[]}};
      assert.equal(analysis.status,200,JSON.stringify(result)); assert.equal(result.decoder,'D3D11VideoDecoder'); assert.match(result.adapter,/NVIDIA/);
      assert.ok(result.left >= 2 && result.right >= 2); assert.equal(result.review,true, 'oclusão precisa pedir revisão');
      assert.ok(result.missedRanges.right.some(range => range.start <= 1 && range.end >= 1.25), JSON.stringify(result.missedRanges));
      const applied = await post('/api/reframe/apply',{token:result.token,swap:false}); assert.equal(applied.status,200,await applied.text());
      const before = await readFile(entry,'utf8'), initial = loadComposition(before).clips; assert.equal(initial.length,2); assert.equal(initial.filter(clip=>clip.hasAudio).length,1);
      assert.match(before, /data-tracking-review="occlusion"/);
      assert.equal(((await (await fetch(new URL('/api/composition',studio.url))).json()) as {trackingReview:boolean}).trackingReview,true);
      const first = await post('/api/reframe/swap',{revision:await revision()}); assert.equal(first.status,200,await first.text());
      const swapped = loadComposition(await readFile(entry,'utf8')).clips; assert.deepEqual(swapped[0]!.keyframes,initial[1]!.keyframes); assert.deepEqual(swapped[1]!.keyframes,initial[0]!.keyframes);
      const second = await post('/api/reframe/swap',{revision:await revision()}); assert.equal(second.status,200,await second.text()); assert.equal(await readFile(entry,'utf8'),before);
      await studio.close(); studio = await startStudio({entry,rememberProject:false});
      assert.equal(((await (await fetch(new URL('/api/composition',studio.url))).json()) as {trackingReview:boolean}).trackingReview,true);
      const rendered = await renderComposition({entry,outPath:output,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',loudness:false,workers:1,frameRange:{startFrame:0,endFrame:60}});
      assert.equal(rendered.videoRoute,'cef-vulkan'); assert.equal(rendered.frames,60); assert.equal(rendered.hasAudio,true);
      const {stdout} = await run(ffprobe,['-v','error','-show_entries','stream=codec_type','-of','json',output],{windowsHide:true});
      assert.equal((JSON.parse(stdout).streams as {codec_type:string}[]).filter(stream=>stream.codec_type==='audio').length,1);
      t.diagnostic(JSON.stringify({samples:counts,decoder:evidence.videoDecoder,route:rendered.videoRoute,frames:rendered.frames}));
    } finally { await studio.close(); }
  });
});
