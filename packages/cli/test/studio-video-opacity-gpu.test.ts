// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { resolveChrome } from '@frankframes/engine';
import { renderComposition, resolveFfmpeg } from '@frankframes/producer';
import { tempDir } from '../../../scripts/test-support/temp.ts';
import { startStudio } from '../src/studio-server.ts';

test('EDT-144: exportação em GPU recusa fundo observável sem gerar vídeo', {timeout:120_000}, async t => {
  const video = process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== '1' || process.env.FRANKFRAMES_BASE_OPACITY_ACCEPTANCE !== '1' || !video)
    return t.skip('defina as variáveis de aceite de GPU e a fonte de vídeo');
  const dir = await tempDir(t, 'ff-observed-background-gpu-');
  await copyFile(video, join(dir, 'source.mov'));
  const pair = await resolveFfmpeg();
  for (const mode of ['atributo', 'script'] as const) {
    const entry = join(dir, `${mode}.html`), outPath = join(dir, `${mode}.mp4`);
    await writeFile(entry, `<style>html,body{margin:0}main{position:relative;width:640px;height:360px}.back{position:absolute;inset:0;background:#123456}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.5}${mode === 'atributo' ? '.back[style] ~ .label{color:red}' : ''}</style><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration=".2"><div class="back"></div><video data-clip-id="v" src="source.mov" data-duration=".2" data-has-audio="false"></video><span class="label">Texto</span></main>${mode === 'script' ? '<script>window.loaded=true</script>' : ''}`);
    await assert.rejects(renderComposition({entry,...pair,outPath,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false}), /fundo atrás do vídeo.*(seletores CSS por atributo|scripts ou eventos)/);
    await assert.rejects(stat(outPath), {code:'ENOENT'});
  }
});

for(const mode of ['um vídeo','dois vídeos','máscara','translação','translação animada','translação e máscara','translação e blend','translação animada e blend','gradiente','gradiente translúcido','gradiente e translação','gradiente opaco transladado','gradiente opaco transladado e blend','gradiente e máscara','gradiente no body','gradientes em camadas','imagem','imagem PNG','imagem WebP','retângulo atrás','retângulo atrás e translação','retângulo atrás opaco','elemento anterior acima'] as const) test(`EDT-103: opacidade animada do fundo preserva prévia em CEF/Vulkan (${mode})`, {timeout:120_000}, async t=>{
  const video=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=='1' || process.env.FRANKFRAMES_BASE_OPACITY_ACCEPTANCE!=='1' || !video)
    return t.skip('defina FRANKFRAMES_GPU_ACCEPTANCE, FRANKFRAMES_BASE_OPACITY_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO');
  const dir=await tempDir(t,'ff-base-opacity-gpu-'),entry=join(dir,'index.html');await copyFile(video,join(dir,'source.mov'));
  const pair=await resolveFfmpeg();
  if(mode==='imagem') execFileSync(pair.ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=1:duration=1','-frames:v','1','-y',join(dir,'still.jpg')],{windowsHide:true});
  if(mode==='imagem PNG') execFileSync(pair.ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=1:duration=1','-vf','format=rgba,colorchannelmixer=aa=0.5','-frames:v','1','-y',join(dir,'still.png')],{windowsHide:true});
  if(mode==='imagem WebP') execFileSync(pair.ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=1:duration=1','-vf','format=rgba,colorchannelmixer=aa=0.5','-frames:v','1','-c:v','libwebp','-y',join(dir,'still.webp')],{windowsHide:true});
  const masked=mode==='máscara'||mode==='translação e máscara'||mode==='gradiente e máscara';
  const overlay=masked ? `data-video-overlay='{"rect":[0.2,0.2,0.6,0.6],"opacity":0.7,"mask":{"shape":"ellipse","rect":[0.1,0.1,0.8,0.8],"feather":0.2}}'` : '';
  const keys=mode==='retângulo atrás opaco' ? '[{"time":0,"opacity":1},{"time":1,"opacity":1}]' : mode.startsWith('gradiente opaco transladado') ? '[{"time":0,"x":0},{"time":1,"x":80}]' : mode.startsWith('translação animada') ? '[{"time":0,"opacity":0,"x":0},{"time":1,"opacity":1,"x":80}]' : '[{"time":0,"opacity":0},{"time":1,"opacity":1}]';
  const upperKeys=mode==='translação animada e blend' ? `data-keyframes='[{"time":0,"x":0},{"time":0.5,"x":-40}]'` : '';
  const background=mode==='imagem' ? 'url("still.jpg") center / cover no-repeat' : mode==='imagem PNG' ? 'url("still.png") center / cover no-repeat' : mode==='imagem WebP' ? 'url("still.webp") center / cover no-repeat' : mode==='gradientes em camadas' ? 'rgba(20,200,40,.3)' : mode==='gradiente no body' ? 'transparent' : mode==='gradiente translúcido' ? 'linear-gradient(90deg,transparent,rgba(32,64,192,.7))' : mode.startsWith('gradiente') ? 'linear-gradient(90deg,#b02020,#2040c0)' : '#b02020';
  const ancestor=mode==='gradientes em camadas' ? 'html{background:linear-gradient(90deg,#b02020,#2040c0)}body{background:linear-gradient(0deg,transparent,rgba(240,220,20,.6))}' : mode==='gradiente no body' ? 'body{background:linear-gradient(90deg,#b02020,#2040c0)}' : '';
  const behind=mode.startsWith('retângulo atrás') ? '<div style="position:absolute;inset:0;background:#123456"></div>' : mode==='elemento anterior acima' ? '<div style="position:absolute;z-index:2;left:400px;top:80px;width:80px;height:80px;background:#ffff00"></div>' : '';
  await writeFile(entry,`<style>html,body{margin:0;overflow:hidden;background:#b02020}${ancestor}main{position:relative;width:640px;height:360px;background:${background}}</style><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="1.2">${behind}<video data-clip-id="v" src="source.mov" data-offset="1" data-duration="1.2" data-keyframes='${keys}' style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;${mode==='translação'||mode==='translação e máscara'||mode==='translação e blend'||mode==='gradiente e translação'||mode==='retângulo atrás e translação' ? 'transform:translateX(80px)' : ''}"></video>${mode==='dois vídeos'||masked||mode.endsWith('blend') ? `<video data-clip-id="v2" src="source.mov" data-start="0.25" data-offset="2" data-duration="0.5" data-has-audio="false" ${overlay} ${upperKeys} style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.45;${mode==='translação e blend' ? 'transform:translateX(-40px)' : ''}"></video>` : ''}<div data-clip-id="top" data-duration="1.2" style="position:absolute;left:20px;top:20px;width:40px;height:40px;background:#00ff00"></div></main>`);
  const studio=await startStudio({entry,rememberProject:false}),browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:['--no-sandbox','--enable-gpu'],defaultViewport:{width:640,height:360}});
  try {
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(new URL('preview',studio.url).href);await page.waitForFunction('window.__ff && window.__ff.ready');
    await page.addStyleTag({content:'[data-ff-ui]{visibility:hidden!important}'});
    const messages:string[]=[];
    const output=join(dir,'out.mp4'),result=await renderComposition({entry,...pair,outPath:output,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false,frameRange:{startFrame:0,endFrame:36},onProgress:(_stage,_percent,message)=>{if(message)messages.push(message);}});
    assert.equal(result.videoRoute,'cef-vulkan');assert.ok(messages.some(message=>/CEF em VRAM:.*0 software/.test(message)),messages.join('\n'));
    const sample=(file:string,frame=0)=>execFileSync(pair.ffmpeg,['-v','error','-i',file,'-vf',`select='eq(n,${frame})',scale=64:36,format=rgb24`,'-frames:v','1','-f','rawvideo','pipe:1'],{maxBuffer:64*36*3,windowsHide:true});
    for(const frame of [0,15,29,35]) {
      await page.evaluate(async(frame)=>{const ff=(window as any).__ff;await ff.ready;ff.stopLive();await ff.seek(frame*1000/30);await ff.settle();},frame);
      const reference=join(dir,`preview-${frame}.png`);await page.screenshot({path:reference,clip:{x:0,y:0,width:640,height:360}});
      const a=sample(reference),b=sample(output,frame);assert.equal(a.length,b.length);const difference=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
      t.diagnostic(JSON.stringify({frame,meanRgbDifference:difference,readbackBytes:a.length+b.length}));assert.ok(difference<15,`quadro ${frame}: prévia/exportação divergiram ${difference}`);
      const green=(3*64+3)*3;assert.ok(b[green+1]!>b[green]!+80 && b[green+1]!>b[green+2]!+80,'elemento superior deve continuar visível');
      if(mode==='elemento anterior acima') {
        const yellow=(12*64+44)*3;
        assert.ok(b[yellow]!>180 && b[yellow+1]!>180 && b[yellow+2]!<80,'elemento anterior com z-index positivo deve ficar acima');
      }
      if(mode.startsWith('retângulo atrás') && mode!=='retângulo atrás opaco' && (frame===0 || (mode.endsWith('translação') && frame===35))) {
        const back=(20*64+4)*3;
        assert.ok(b[back+2]!>b[back]!+40 && b[back+2]!>b[back+1]!+20,'fundo azul deve aparecer por trás do vídeo');
      }
      if(mode.startsWith('translação') && frame===35) {
        const background=(20*64+4)*3;
        assert.ok(b[background]!>b[background+1]!+50 && b[background]!>b[background+2]!+50,'área descoberta deve manter o fundo vermelho');
      }
    }
    if(mode==='translação e blend'||mode==='gradiente e máscara'||mode==='imagem'||mode==='imagem PNG'||mode==='imagem WebP'||mode==='retângulo atrás e translação') {
      const partial=join(dir,'partial.mp4');
      const one=await renderComposition({entry,...pair,outPath:partial,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false,frameRange:{startFrame:15,endFrame:16}});
      assert.deepEqual([one.videoRoute,one.frames],['cef-vulkan',1]);
      const a=sample(output,15),b=sample(partial);const difference=a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
      t.diagnostic(JSON.stringify({singleFrameMeanRgbDifference:difference,readbackBytes:a.length+b.length}));assert.ok(difference<10,`quadro parcial divergente: ${difference}`);
    }
    if(mode==='imagem') {
      await writeFile(join(dir,'still.jpg'),Buffer.from('não é imagem JPEG'));
      await assert.rejects(renderComposition({entry,...pair,outPath:join(dir,'invalid.mp4'),gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false,frameRange:{startFrame:0,endFrame:1}}),/não é JPEG válido/);
    }
    if(mode==='imagem PNG') {
      execFileSync(pair.ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=2:duration=1','-plays','0','-f','apng','-y',join(dir,'still.png')],{windowsHide:true});
      await assert.rejects(renderComposition({entry,...pair,outPath:join(dir,'animated.mp4'),gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false,frameRange:{startFrame:0,endFrame:1}}),/imagem PNG animada não suportada/);
    }
    if(mode==='imagem WebP') {
      execFileSync(pair.ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=2:duration=1','-c:v','libwebp_anim','-loop','0','-y',join(dir,'still.webp')],{windowsHide:true});
      await assert.rejects(renderComposition({entry,...pair,outPath:join(dir,'animated.mp4'),gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false,frameRange:{startFrame:0,endFrame:1}}),/imagem WebP animada não suportada/);
    }
  } finally {await browser.close();await studio.close();}
});
