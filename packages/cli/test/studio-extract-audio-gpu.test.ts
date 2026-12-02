// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { renderComposition, resolveFfmpeg } from '@frankframes/producer';
import { compareA001Quality } from '../../../scripts/bench/a001-quality.ts';
import { tempDir } from '../../../scripts/test-support/temp.ts';
import { startStudio } from '../src/studio-server.ts';

test('EDT-137: separar áudio automatizado de A001 preserva vídeo e som em CEF/Vulkan', {timeout:120_000}, async t => {
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=='1' || !video) return t.skip('defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO');
  const dir=await tempDir(t,'ff-extract-a001-'),entry=join(dir,'index.html'),media=join(dir,'source.mov');
  await copyFile(video,media);
  const hash=async()=>createHash('sha256').update(await readFile(media)).digest('hex');const originalHash=await hash();
  const source=`<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2" data-audio-normalization="false"><video data-clip-id="v" src="source.mov" data-start="0" data-duration="2" data-offset="1" data-fade-in="1" data-fade-out="0.5" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":2,"rate":1.5}]}' data-keyframes='[{"time":0,"volume":0.3,"opacity":0.3},{"time":1,"volume":0.9,"opacity":0.8},{"time":2,"volume":0.4,"opacity":1}]' style="position:absolute;inset:0;width:640px;height:360px;object-fit:cover"></video></main>`;
  await writeFile(entry,source);const studio=await startStudio({entry,rememberProject:false});const pair=await resolveFfmpeg();
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const render=async(name:string)=>{const outPath=join(dir,name);const result=await renderComposition({entry,...pair,outPath,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false,frameRange:{startFrame:18,endFrame:30}});assert.deepEqual([result.videoRoute,result.frames,result.hasAudio],['cef-vulkan',12,true]);return outPath;};
  try {
    const trim=await post('/api/clips/v/trim',{start:.25});assert.equal(trim.status,200,await trim.clone().text());
    const trimmed=await readFile(entry,'utf8'),before=await render('before.mp4');
    const {revision}=await (await fetch(new URL('/api/composition',studio.url))).json() as {revision:string};
    const separated=await post('/api/clips/v/extract-audio',{revision});assert.equal(separated.status,200,await separated.clone().text());
    const after=await render('after.mp4');const comparison=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0,6,11]},pair);
    t.diagnostic(JSON.stringify({frames:comparison.frames,scenes:comparison.scenes,audio:comparison.audio,readbackBytes:comparison.videoReadbackBytes}));
    assert.equal(comparison.frames,12);assert.deepEqual(comparison.scenes.map(scene=>scene.minimumFrameDb),['inf','inf','inf']);assert.equal(comparison.audio?.samePackets,true);
    assert.equal((await post('/api/undo',{})).status,200);assert.equal(await readFile(entry,'utf8'),trimmed);assert.equal(await hash(),originalHash);
  } finally {await studio.close();}
});
