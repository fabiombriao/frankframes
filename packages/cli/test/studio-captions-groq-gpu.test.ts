// FrankFrames — proprietário. Aceite opt-in com áudio autorizado e serviço remoto.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import puppeteer from 'puppeteer-core';
import {loadComposition} from '@frankframes/contract';
import {fileDigest,resolveChrome} from '@frankframes/engine';
import {readCaptionFile,renderComposition} from '@frankframes/producer';
import {tempDir} from '../../../scripts/test-support/temp.ts';
import {startStudio} from '../src/studio-server.ts';

test('EDT-130: botão gera legenda Groq real e exporta em CEF/Vulkan',{timeout:180000},async t=>{
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=='1'||process.env.FRANKFRAMES_GROQ_ACCEPTANCE!=='1'||!source)return t.skip('requer aceite GPU, Groq e vídeo autorizado');
  const vertical=process.env.FRANKFRAMES_CAPTIONS_VERTICAL==='1',width=vertical?360:320,height=vertical?640:180;
  const dir=await tempDir(t,'ff-groq-captions-'),entry=join(dir,'index.html'),media=join(dir,'source.mov'),output=join(dir,'master.mp4');
  await copyFile(source,media);const hash=await fileDigest(media);
  await writeFile(entry,`<style>html,body{margin:0}main{position:relative;width:${width}px;height:${height}px;overflow:hidden}</style><main id="stage" data-composition-id="c" data-width="${width}" data-height="${height}" data-fps="30" data-duration="2.6"><video data-clip-id="v" src="source.mov" data-duration="2.6" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`);
  const studio=await startStudio({entry,rememberProject:false,audioCacheDir:join(dir,'audio'),proxyCacheDir:join(dir,'proxy')});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:['--no-sandbox','--enable-gpu'],defaultViewport:{width:1600,height:900}});
  let server:ReturnType<typeof createServer>|undefined;
  try{
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url,{timeout:90000});const clip='.clip-bar[data-clip-id="v"]';await page.waitForSelector(clip);
    await page.$eval(clip,el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));await page.waitForSelector('#generateCaptionsButton',{visible:true});
    await page.select('#transcribeProvider','groq');await page.click('input[name="captionPreset"][value="karaoke"]');
    const requested=page.waitForResponse(response=>response.url().endsWith('/api/transcribe')&&response.request().method()==='POST');
    await page.click('#generateCaptionsButton');const transcription=await requested;assert.equal(transcription.status(),200,await transcription.text());
    const result=JSON.parse(await transcription.text()) as {words:Array<{word:string;start:number;end:number}>;warnings?:string[]};assert.ok(result.words.length>1);
    await page.waitForFunction(()=>document.querySelector('#transcribeResult')?.textContent?.includes('Legendas aplicadas'),{timeout:90000});
    if(result.warnings?.length)assert.match(await page.$eval('#transcribeResult',el=>el.textContent!),/última palavra/);
    const edited=await readFile(entry,'utf8'),composition=loadComposition(edited),host=composition.clips.find(clip=>clip.isSubComposition&&clip.src);assert.ok(host?.src);
    const captions=readCaptionFile(await readFile(join(dir,host.src),'utf8')),words=captions.cues.flatMap(cue=>cue.words??[]);
    assert.equal(words.length,result.words.length);for(let i=0;i<words.length;i++){assert.equal(words[i]!.word,result.words[i]!.word);assert.ok(Math.abs(words[i]!.start-result.words[i]!.start)<.002);assert.ok(Math.abs(words[i]!.end-result.words[i]!.end)<.002);}
    const frames=[...new Set(words.slice(0,3).map(word=>Math.min(77,Math.max(0,Math.floor((word.start+word.end)*15)))))];assert.ok(frames.length>=2);
    const rendered=await renderComposition({entry,outPath:output,gpu:'hardware',vram:true,strictVram:true,codec:'av1',preset:'draft',workers:1,loudness:false});
    assert.deepEqual([rendered.videoRoute,rendered.hasAudio],['cef-vulkan',true]);
    const bytes=await readFile(output);server=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'video/mp4','Access-Control-Allow-Origin':'*','Content-Length':bytes.length});res.end(bytes);});await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port;
    const cdp=await page.createCDPSession(),players:Record<string,Record<string,string>>={};
    cdp.on('Media.playerPropertiesChanged',event=>{const properties=players[event.playerId]??={};for(const property of event.properties)properties[property.name]=property.value;});await cdp.send('Media.enable');
    await page.setViewport({width,height});await page.goto(new URL('preview',studio.url).href,{timeout:90000});await page.waitForFunction('window.__ff && window.__ff.ready');
    await page.$eval('[data-ff-ui]',el=>(el as HTMLElement).style.display='none');
    const shots:string[]=[];
    for(const frame of frames){
      await page.evaluate(async n=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(n*1000/30);await ff.settle();await new Promise<void>(resolve=>ff.realSetTimeout(resolve,100));},frame);
      const boxes=await page.$$eval('.caption',elements=>elements.flatMap(element=>{const style=getComputedStyle(element),rect=element.getBoundingClientRect();return style.visibility==='visible'&&style.display!=='none'&&rect.width>0&&rect.height>0?[{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom}]:[];}));
      assert.ok(boxes.length&&boxes.every(box=>box.left>=0&&box.top>=0&&box.right<=width&&box.bottom<=height),JSON.stringify({frame,boxes}));
      const highlighted=await page.$$eval('.caption .w',elements=>elements.filter(element=>{const parent=element.closest('.caption')!,style=getComputedStyle(parent);return style.visibility==='visible'&&style.display!=='none'&&getComputedStyle(element).color==='rgb(255, 212, 0)';}).length);
      assert.equal(highlighted,1,`quadro ${frame}: ${highlighted} palavras destacadas`);
      const image=await cdp.send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width,height,scale:vertical?.15:.3}});shots.push('data:image/png;base64,'+image.data);
    }
    const findProxy=()=>Object.values(players).find(properties=>properties.kVideoTracks?.includes('"codec":"av1"')&&properties.kIsRangeHeaderSupported==='true'&&properties.kIsPlatformVideoDecoder!==undefined);
    const deadline=Date.now()+5000;while(!findProxy()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    const player=findProxy();assert.ok(player,JSON.stringify(players));assert.equal(player.kIsPlatformVideoDecoder,'true',JSON.stringify(player));
    const comparison=await page.evaluate(async({url,shots,frames,vertical})=>{
      const ff=(window as any).__ff,reference=document.createElement('video');reference.muted=true;reference.style.cssText='position:fixed;left:-10000px;top:0';reference.src=URL.createObjectURL(await (await fetch(url)).blob());document.body.appendChild(reference);
      await new Promise<void>((resolve,reject)=>{reference.onloadeddata=()=>resolve();reference.onerror=()=>reject(new Error('master indisponível'));});
      const canvas=document.createElement('canvas');canvas.width=vertical?54:96;canvas.height=vertical?96:54;const ctx=canvas.getContext('2d',{willReadFrequently:true})!;const samples:Array<{error:number;range:number}>=[];
      for(let i=0;i<frames.length;i++){
        await new Promise<void>((resolve,reject)=>{reference.onseeked=()=>resolve();reference.onerror=()=>reject(new Error('seek falhou'));reference.currentTime=(frames[i]!+.1)/30;});await new Promise<void>(resolve=>ff.realSetTimeout(resolve,100));
        const image=new Image();image.src=shots[i]!;await image.decode();ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);const a=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(reference,0,0,canvas.width,canvas.height);const b=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        let sum=0,min=255,max=0;for(let p=0;p<a.length;p+=4){min=Math.min(min,b[p]!);max=Math.max(max,b[p]!);for(let c=0;c<3;c++)sum+=Math.abs(a[p+c]!-b[p+c]!);}samples.push({error:sum/(canvas.width*canvas.height*3),range:max-min});
      }return samples;
    },{url:`http://127.0.0.1:${port}/master.mp4`,shots,frames,vertical});
    t.diagnostic(JSON.stringify({orientation:vertical?'vertical':'horizontal',wordCount:words.length,frames,comparison,decoder:player.kVideoDecoderName,readbackBytes:frames.length*96*54*4*2}));
    assert.ok(comparison.every(value=>value.error<20&&value.range>30),JSON.stringify(comparison));assert.equal(await fileDigest(media),hash);
    assert.equal((await fetch(new URL('api/undo',studio.url),{method:'POST',body:'{}'})).status,200);assert.notEqual(await readFile(entry,'utf8'),edited);
    assert.equal((await fetch(new URL('api/redo',studio.url),{method:'POST',body:'{}'})).status,200);assert.equal(await readFile(entry,'utf8'),edited);
  }finally{await browser.close();await studio.close();if(server){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));}}
});
