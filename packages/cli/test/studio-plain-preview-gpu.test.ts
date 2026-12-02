// FrankFrames — proprietário. Aceite opt-in da prévia simples com GPU.
import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFile,readFile,readdir,stat,unlink,writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {join} from "node:path";
import puppeteer from "puppeteer-core";
import {probeVideoWithAudio,resolveChrome} from "@frankframes/engine";
import {generateProxy,renderComposition,resolveFfmpeg} from "@frankframes/producer";
import {tempDir} from "../../../scripts/test-support/temp.ts";
import {compareA001Quality} from "../../../scripts/bench/a001-quality.ts";
import {startStudio} from "../src/studio-server.ts";

test("Studio usa proxy simples em sobreposição com máscara",{timeout:180000},async t=>{
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!source)return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-plain-overlay-"),pair=await resolveFfmpeg(),entry=join(dir,"index.html"),master=join(dir,"master.mp4");
  execFileSync(pair.ffmpeg,["-v","error","-display_rotation","0","-i",source,"-map","0","-c","copy",join(dir,"source.mov")],{windowsHide:true});
  const inverted=process.env.FRANKFRAMES_ACCEPTANCE_OVERLAY_INVERTED==='1';
  const overlay=JSON.stringify(inverted?{rect:[.2,.2,.6,.6],opacity:.7,blend:'multiply',mask:{shape:'rectangle',rect:[.1,.1,.8,.8],feather:.2,invert:true}}:{rect:[.2,.2,.6,.6],opacity:.7,blur:3,mask:{shape:"ellipse",rect:[.1,.1,.8,.8],feather:.2}});
  await writeFile(entry,`<style>html,body{margin:0}main{position:relative;width:960px;height:540px;overflow:hidden}</style><main data-composition-id="c" data-width="960" data-height="540" data-fps="30" data-duration="1"><video data-clip-id="base" data-track="0" src="source.mov" data-duration="1" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><video data-clip-id="top" data-track="2" src="source.mov" data-duration="1" data-offset="0.5" data-has-audio="false" data-video-overlay='${overlay}' style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`);
  const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"proxy")});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu"]});
  let server:ReturnType<typeof createServer>|undefined;
  try{
    const page=await browser.newPage(),mediaSession=await page.createCDPSession(),players:Record<string,Record<string,string>>={};
    mediaSession.on('Media.playerPropertiesChanged',event=>{const properties=players[event.playerId]??={};for(const property of event.properties)properties[property.name]=property.value;});
    await mediaSession.send('Media.enable');await page.setViewport({width:960,height:540});await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    const state=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(500);await ff.settle();const el=document.querySelector('[data-ff-media="top"]')!;return {tag:el.tagName,mask:getComputedStyle(el).maskImage,opacity:getComputedStyle(el).opacity};});
    assert.equal(state.tag,'VIDEO');assert.match(state.mask,/gradient/);assert.equal(state.opacity,'0.7');
    const proxyPlayers=()=>Object.values(players).filter(properties=>properties.kVideoTracks?.includes('"codec":"av1"')&&properties.kIsRangeHeaderSupported==='true'&&properties.kIsPlatformVideoDecoder!==undefined);
    const deadline=Date.now()+5000;while(proxyPlayers().length<2&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(proxyPlayers().length,2,JSON.stringify(players));assert.ok(proxyPlayers().every(player=>player.kIsPlatformVideoDecoder==='true'),JSON.stringify(players));
    const cdp=await page.createCDPSession(),capture=async()=>{await page.evaluate(async()=>new Promise<void>(resolve=>(window as any).__ff.realSetTimeout(resolve,100)));return `data:image/png;base64,${(await cdp.send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:960,height:540,scale:.1}})).data}`;};
    const preview=await capture();await page.$eval('[data-ff-media="top"]',el=>(el as HTMLElement).style.setProperty('visibility','hidden','important'));const without=await capture();
    assert.equal((await renderComposition({entry,outPath:master,codec:'av1',preset:'draft',gpu:'hardware',vram:true,strictVram:true,workers:1,loudness:false,frameRange:{startFrame:14,endFrame:17}})).videoRoute,'cef-vulkan');
    const bytes=await readFile(master);server=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'video/mp4','Access-Control-Allow-Origin':'*','Content-Length':bytes.length});res.end(bytes);});await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));
    const port=(server.address() as {port:number}).port;
    const result=await page.evaluate(async({preview,without,url})=>{
      const load=async(src:string)=>{const img=new Image();img.src=src;await img.decode();return img;};
      const reference=document.createElement('video');reference.muted=true;reference.src=URL.createObjectURL(await (await fetch(url)).blob());reference.style.cssText='position:fixed;left:-10000px;top:0';document.body.appendChild(reference);await new Promise<void>((resolve,reject)=>{reference.onloadeddata=()=>resolve();reference.onerror=()=>reject(new Error('master indisponível'));});
      await new Promise<void>((resolve,reject)=>{reference.onseeked=()=>resolve();reference.onerror=()=>reject(new Error('seek do master falhou'));reference.currentTime=1.1/30;});
      await new Promise<void>(resolve=>(window as any).__ff.realSetTimeout(resolve,100));
      const canvas=document.createElement('canvas');canvas.width=96;canvas.height=54;const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
      const pixels=(image:CanvasImageSource)=>{ctx.clearRect(0,0,96,54);ctx.drawImage(image,0,0,96,54);return Uint8ClampedArray.from(ctx.getImageData(0,0,96,54).data);};
      const a=pixels(await load(preview)),b=pixels(reference),c=pixels(await load(without));
      const difference=(x:Uint8ClampedArray,y:Uint8ClampedArray)=>{let sum=0;for(let i=0;i<x.length;i+=4)for(let j=0;j<3;j++)sum+=Math.abs(x[i+j]!-y[i+j]!);return sum/(96*54*3);};
      const stats=(x:Uint8ClampedArray)=>{let sum=0,min=255,max=0;for(let i=0;i<x.length;i+=4){const v=x[i]!;sum+=v;min=Math.min(min,v);max=Math.max(max,v);}return {mean:sum/(x.length/4),range:max-min};};
      return {meanRgb:difference(a,b),effect:difference(a,c),preview:stats(a),reference:stats(b)};
    },{preview,without,url:`http://127.0.0.1:${port}/master.mp4`});
    t.diagnostic(JSON.stringify({inverted,...result,decoders:proxyPlayers().map(player=>player.kVideoDecoderName),readbackBytes:96*54*4*3}));assert.ok(result.preview.range>30&&result.reference.range>30,JSON.stringify(result));assert.ok(result.meanRgb<20,JSON.stringify(result));assert.ok(result.effect>.1,JSON.stringify(result));
  }finally{await browser.close();await studio.close();if(server){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));}}
});

test("Studio apresenta proxy rotacionado igual ao master",{timeout:180000},async t=>{
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!source)return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-plain-rotated-player-"),pair=await resolveFfmpeg(),entry=join(dir,"index.html"),master=join(dir,"master.mp4");
  const input=join(dir,"source.mov"),rotation=process.env.FRANKFRAMES_ACCEPTANCE_ROTATION,mirror=process.env.FRANKFRAMES_ACCEPTANCE_MIRROR==="1";
  if(rotation!==undefined||mirror)execFileSync(pair.ffmpeg,["-v","error",...(rotation!==undefined?["-display_rotation",rotation]:[]),...(mirror?["-display_vflip"]:[]),"-i",source,"-map","0","-c","copy",input],{windowsHide:true});
  else await copyFile(source,input);
  const original=(await probeVideoWithAudio(pair.ffprobe,input)).video;if(mirror)assert.equal(original.mirrored,true);else assert.notEqual(original.rotation,0);
  const portrait=original.displayHeight>original.displayWidth,width=portrait?540:960,height=portrait?960:540;
  const gradeEnabled=process.env.FRANKFRAMES_ACCEPTANCE_GRADE==='1',lut=process.env.FRANKFRAMES_ACCEPTANCE_LUT==='1';
  const freeze=process.env.FRANKFRAMES_ACCEPTANCE_FREEZE==='1';
  const freezeOffset=process.env.FRANKFRAMES_ACCEPTANCE_FREEZE_OFFSET??'0.7';
  if(lut)await writeFile(join(dir,'look.cube'),'LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n');
  const grade=gradeEnabled?`data-video-grade='${JSON.stringify({contrast:.25,temperature:.12,...(lut?{lut:{src:'look.cube',strength:.5}}:{})})}'`:'';
  await writeFile(entry,`<style>html,body{margin:0}</style><main data-composition-id="c" data-width="${width}" data-height="${height}" data-fps="30" data-duration="1"><video data-clip-id="v" src="source.mov" data-duration="1" data-has-audio="false" ${freeze?`data-freeze-frame="true" data-offset="${freezeOffset}"`:''} ${grade} style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`);
  const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:join(dir,"proxy")});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu"]});
  let server:ReturnType<typeof createServer>|undefined;
  try{
    if(process.env.FRANKFRAMES_ACCEPTANCE_TRIM==="1"){
      const trim=await fetch(new URL('/api/clips/v/trim',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({start:.2})});
      assert.equal(trim.status,200,await trim.clone().text());assert.match(await readFile(entry,'utf8'),/data-video-phase-elapsed/);
    }
    const page=await browser.newPage(),mediaSession=await page.createCDPSession(),players:Record<string,Record<string,string>>={};
    mediaSession.on("Media.playerPropertiesChanged",event=>{const properties=players[event.playerId]??={};for(const property of event.properties)properties[property.name]=property.value;});
    await mediaSession.send("Media.enable");await page.goto(new URL("preview",studio.url).href,{timeout:90000});
    await page.waitForFunction('window.__ff && window.__ff.ready',{timeout:90000});
    const proxy=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(200);await ff.settle();const v=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;return {tag:v.tagName,src:v.src,width:v.videoWidth,height:v.videoHeight};});
    assert.equal(proxy.tag,"VIDEO");assert.match(proxy.src,/\/proxy\.mp4$/);assert.equal(proxy.height>proxy.width,portrait,JSON.stringify(proxy));
    const findProxyPlayer=()=>Object.values(players).find(properties=>properties.kVideoTracks?.includes('"codec":"av1"')&&properties.kIsRangeHeaderSupported==="true"&&properties.kIsPlatformVideoDecoder!==undefined);
    const deadline=Date.now()+5000;while(!findProxyPlayer()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    const proxyPlayer=findProxyPlayer();
    assert.ok(proxyPlayer,JSON.stringify(players));assert.equal(proxyPlayer.kIsPlatformVideoDecoder,"true",JSON.stringify(proxyPlayer));
    if(mirror){
      const dirs=(await readdir(join(dir,"proxy"),{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name));assert.equal(dirs.length,1);
      const oriented=(await probeVideoWithAudio(pair.ffprobe,join(dir,"proxy",dirs[0]!.name,"proxy.mp4"))).video;
      assert.equal(oriented.mirrored,false);assert.equal(oriented.rotation,0);
    }
    const firstFrame=process.env.FRANKFRAMES_ACCEPTANCE_TRIM==="1"?6:0;
    const render=await renderComposition({entry,outPath:master,codec:"av1",preset:"draft",gpu:"hardware",vram:true,strictVram:true,workers:1,loudness:false,...(firstFrame?{frameRange:{startFrame:firstFrame,endFrame:30}}:{})});assert.equal(render.videoRoute,"cef-vulkan");
    if(gradeEnabled){
      const controlEntry=join(dir,'control.html'),control=join(dir,'control.mp4');
      const basic=lut?`data-video-grade='${JSON.stringify({contrast:.25,temperature:.12})}'`:'';
      const authored=await readFile(entry,'utf8'),controlHtml=authored.replace(/data-video-grade=(?:"[^"]*"|'[^']*')/,basic);
      assert.notEqual(controlHtml,authored);await writeFile(controlEntry,controlHtml);
      assert.equal((await renderComposition({entry:controlEntry,outPath:control,codec:'av1',preset:'draft',gpu:'hardware',vram:true,strictVram:true,workers:1,loudness:false,...(firstFrame?{frameRange:{startFrame:firstFrame,endFrame:30}}:{})})).videoRoute,'cef-vulkan');
      const effect=await compareA001Quality({candidate:master,comparison:control,sceneStarts:[0]},pair);
      t.diagnostic(JSON.stringify({gradeControlPsnr:effect.scenes[0]!.psnrDb,readbackBytes:effect.videoReadbackBytes}));
      assert.ok(effect.scenes[0]!.psnrDb!=='inf'&&Number(effect.scenes[0]!.psnrDb)<45,JSON.stringify(effect.scenes));
    }
    const bytes=await readFile(master);
    server=createServer((_req,res)=>{res.writeHead(200,{"Content-Type":"video/mp4","Access-Control-Allow-Origin":"*","Content-Length":bytes.length});res.end(bytes);});
    await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
    const port=(server.address() as {port:number}).port;
    const result=await page.evaluate(async ({url,firstFrame})=>{
      const ff=(window as any).__ff,preview=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;
      const reference=document.createElement('video');reference.muted=true;reference.src=URL.createObjectURL(await (await fetch(url)).blob());
      reference.style.cssText='position:fixed;left:-10000px;top:0';document.body.appendChild(reference);
      await new Promise<void>((resolve,reject)=>{reference.onloadeddata=()=>resolve();reference.onerror=()=>reject(new Error('master indisponível'));});
      const canvas=document.createElement('canvas');canvas.width=32;canvas.height=56;const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
      const differences:{index:number;neighbors:number[]}[]=[];
      for(const index of firstFrame?[9,15,24]:[6,12,24]){
        await ff.seek(index*1000/30);await ff.settle();
        ctx.clearRect(0,0,32,56);ctx.drawImage(preview,0,0,32,56);const a=ctx.getImageData(0,0,32,56).data;
        const neighbors:number[]=[];
        for(const other of [index-1,index,index+1]){
          await new Promise<void>((resolve,reject)=>{reference.onseeked=()=>resolve();reference.onerror=()=>reject(new Error('seek do master falhou'));reference.currentTime=(other-firstFrame+.1)/30;});
          await new Promise<void>(resolve=>ff.realSetTimeout(resolve,75));
          ctx.clearRect(0,0,32,56);ctx.drawImage(reference,0,0,32,56);const b=ctx.getImageData(0,0,32,56).data;
          let sum=0;for(let i=0;i<a.length;i+=4)for(let c=0;c<3;c++)sum+=Math.abs(a[i+c]!-b[i+c]!);
          neighbors.push(sum/(32*56*3));
        }
        differences.push({index,neighbors});
      }
      return differences;
    },{url:`http://127.0.0.1:${port}/master.mp4`,firstFrame});
    t.diagnostic(JSON.stringify({rotation:original.rotation,mirrored:original.mirrored,freeze,trimmed:process.env.FRANKFRAMES_ACCEPTANCE_TRIM==="1",grade:gradeEnabled,lut,meanRgbDifferences:result,readbackBytes:32*56*4*4*3,browserDecoder:proxyPlayer.kVideoDecoderName,browserPlatformDecoder:proxyPlayer.kIsPlatformVideoDecoder}));
    assert.ok(result.every(value=>value.neighbors[1]!<10 && value.neighbors[1]!<=value.neighbors[0]!+0.5 && value.neighbors[1]!<=value.neighbors[2]!+0.5),JSON.stringify(result));
    if(gradeEnabled&&lut){
      const sample=()=>page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;await ff.seek(500);await ff.settle();const video=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;const canvas=document.createElement('canvas');canvas.width=32;canvas.height=56;const ctx=canvas.getContext('2d',{willReadFrequently:true})!;ctx.drawImage(video,0,0,32,56);return {src:video.src,pixels:Array.from(ctx.getImageData(0,0,32,56).data)};});
      const before=await sample();
      await writeFile(join(dir,'look.cube'),'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
      await page.goto(new URL('preview',studio.url).href,{timeout:90000});const after=await sample();assert.notEqual(after.src,before.src);
      let sum=0;for(let i=0;i<before.pixels.length;i+=4)for(let c=0;c<3;c++)sum+=Math.abs(before.pixels[i+c]!-after.pixels[i+c]!);
      const difference=sum/(32*56*3);t.diagnostic(JSON.stringify({lutCacheChangeMeanRgb:difference,readbackBytes:32*56*4*2}));assert.ok(difference>2);
      await writeFile(join(dir,'look.cube'),'LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n');
      assert.equal((await fetch(after.src)).status,409);
      await page.goto(new URL('preview',studio.url).href,{timeout:90000});const restored=await sample();assert.equal(restored.src,before.src);
      await unlink(join(dir,'look.cube'));assert.equal((await fetch(restored.src)).status,409);
      assert.equal((await fetch(new URL('preview',studio.url))).status,500);
    }
  }finally{await browser.close();await studio.close();if(server){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));}}
});

test("proxy temporal preserva orientação de fonte real",{timeout:120000},async t=>{
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!source)return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-plain-orientation-"),pair=await resolveFfmpeg();
  const original=(await probeVideoWithAudio(pair.ffprobe,source)).video;
  assert.notEqual(original.rotation,0,"fonte de teste precisa de rotação");
  await assert.rejects(generateProxy({...pair,source,cacheDir:join(dir,"bad-cache"),interpolation:{start:0,duration:1,fps:30,frameRate:{num:30,den:1},timelineRate:1,timelineStart:0,quality:"none",plain:true,mirrorOrientation:{rotation:original.rotation,displayWidth:original.displayWidth,displayHeight:original.displayHeight}}}),{code:"E_PROXY_INTERPOLATION"});
  const proxy=await generateProxy({...pair,source,cacheDir:join(dir,"cache"),interpolation:{start:0,duration:1,fps:30,frameRate:{num:30,den:1},timelineRate:1,timelineStart:0,quality:"none",plain:true}});
  assert.equal(proxy.route,"nvidia");
  const actual=(await probeVideoWithAudio(pair.ffprobe,proxy.file)).video;
  t.diagnostic(JSON.stringify({original:{rotation:original.rotation,width:original.displayWidth,height:original.displayHeight},proxy:{rotation:actual.rotation,width:actual.displayWidth,height:actual.displayHeight}}));
  assert.equal(actual.rotation,original.rotation);
  assert.ok(Math.abs(actual.displayWidth/actual.displayHeight-original.displayWidth/original.displayHeight)<0.01);
});

test("prévia simples usa proxy Vulkan e busca quadros do A001",{timeout:180000},async t=>{
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!source)return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const dir=await tempDir(t,"ff-plain-preview-gpu-"),pair=await resolveFfmpeg(),video=join(dir,"source.mov"),entry=join(dir,"index.html"),cache=join(dir,"proxy");
  execFileSync(pair.ffmpeg,["-v","error","-display_rotation","0","-i",source,"-map","0","-c","copy",video],{windowsHide:true});
  assert.equal((await probeVideoWithAudio(pair.ffprobe,video)).video.rotation,0);
  await writeFile(entry,'<main data-composition-id="c" data-width="960" data-height="540" data-fps="30000/1001" data-duration="1.5"><video data-clip-id="v" src="source.mov" data-duration="1.5" data-offset="0.1" data-playback-rate="1.25" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>');
  let studio=await startStudio({entry,rememberProject:false,proxyCacheDir:cache});
  const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:["--no-sandbox","--enable-gpu"]});
  try{
    const browserSession=await browser.target().createCDPSession();const system=await browserSession.send("SystemInfo.getInfo");await browserSession.detach();
    assert.ok(system.gpu.devices.some(device=>device.vendorId===0x10de));assert.equal(system.gpu.featureStatus.video_decode,"enabled");
    const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url,{timeout:90000});
    const frame=await (await page.waitForSelector("#player"))!.contentFrame();assert.ok(frame);
    await frame.waitForFunction('window.__ff && window.__ff.ready',{timeout:90000});
    for(const index of [3,24,9,40]){
      const actual:{tag:string;src:string;currentTime:number;readyState:number}|null=await frame.evaluate(async index=>{const clock=(window as any).__ff;await clock.ready;await clock.seek(index*1000*1001/30000);await clock.settle();const video=document.querySelector('video[data-ff-media="v"]') as HTMLVideoElement;return video&&{tag:video.tagName,src:video.src,currentTime:video.currentTime,readyState:video.readyState};},index);
      assert.ok(actual&&actual.tag==="VIDEO"&&actual.src.includes("/proxy.mp4")&&actual.readyState>=2,JSON.stringify(actual));
      assert.ok(Math.abs(actual.currentTime-(index+0.1)*1001/30000)<0.002,JSON.stringify({index,actual}));
    }
    const entries=await readdir(cache,{withFileTypes:true}),directories=entries.filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name));
    assert.equal(directories.length,1);const proxy=join(cache,directories[0]!.name,"proxy.mp4"),master=join(dir,"master.mp4");
    const render=await renderComposition({entry,outPath:master,codec:"av1",preset:"draft",gpu:"hardware",vram:true,strictVram:true,workers:1,loudness:false});assert.equal(render.videoRoute,"cef-vulkan");
    const comparison=await compareA001Quality({candidate:proxy,comparison:master,sceneStarts:[0,15,30]},pair);
    t.diagnostic(JSON.stringify({scenes:comparison.scenes,readbackBytes:comparison.videoReadbackBytes,featureStatus:system.gpu.featureStatus.video_decode}));
    assert.ok(comparison.scenes.every(scene=>scene.minimumFrameDb==="inf"||Number(scene.minimumFrameDb)>=30),JSON.stringify(comparison.scenes));
    const cached=await stat(proxy);await studio.close();studio=await startStudio({entry,rememberProject:false,proxyCacheDir:cache});
    await page.goto(studio.url,{timeout:90000});const reopened=await (await page.waitForSelector("#player"))!.contentFrame();assert.ok(reopened);
    await reopened.waitForFunction('window.__ff && window.__ff.ready',{timeout:90000});
    const restored=await reopened.evaluate(async()=>{const clock=(window as any).__ff;await clock.ready;await clock.seek(500);await clock.settle();const video=document.querySelector('video[data-ff-media="v"]') as HTMLVideoElement;return video?.src;});
    assert.ok(restored?.includes('/proxy.mp4'));assert.equal((await stat(proxy)).mtimeMs,cached.mtimeMs);
    assert.equal((await readdir(cache,{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name)).length,1);
  }finally{await browser.close();await studio.close();}
});

test("proxy simples preserva quadros com FPS e velocidade diferentes",{timeout:180000},async t=>{
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1")return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const dir=await tempDir(t,"ff-plain-preview-timing-"),pair=await resolveFfmpeg(),signal=join(dir,"signal.html"),video=join(dir,"source.mp4"),entry=join(dir,"index.html"),cache=join(dir,"proxy");
  const colors=["230,25,25","25,230,25","25,25,230","230,230,25","230,25,230","25,230,230","25,25,25"];
  const keys=Array.from({length:60},(_,i)=>`${i*100/60}%{background:rgb(${colors[i%colors.length]})}`).join("");
  await writeFile(signal,`<style>html,body{margin:0}@keyframes signal{${keys}}.signal{position:absolute;inset:0;animation:signal 2.5s steps(1,end) infinite}</style><main data-composition-id="signal" data-width="256" data-height="256" data-fps="24" data-duration="2.5"><div class="signal" data-clip-id="signal" data-duration="2.5"></div></main>`);
  const gpu={codec:"av1" as const,preset:"draft" as const,gpu:"hardware" as const,vram:true,strictVram:true,workers:1,loudness:false as const};
  assert.equal((await renderComposition({entry:signal,outPath:video,...gpu})).videoRoute,"cef-vulkan");
  await writeFile(entry,'<main data-composition-id="c" data-width="256" data-height="256" data-fps="30000/1001" data-duration="1.5"><video data-clip-id="v" src="source.mp4" data-start="0.1" data-duration="1.2" data-offset="0.137" data-playback-rate="1.5" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>');
  const studio=await startStudio({entry,rememberProject:false,proxyCacheDir:cache});
  try{
    const response=await fetch(new URL("/preview",studio.url));assert.equal(response.status,200,await response.clone().text());assert.match(await response.text(),/"videoProxy"/);
    const dirs=(await readdir(cache,{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name));assert.equal(dirs.length,1);
    const proxy=join(cache,dirs[0]!.name,"proxy.mp4"),master=join(dir,"master.mp4");
    const rendered=await renderComposition({entry,outPath:master,...gpu,frameRange:{startFrame:3,endFrame:39}});assert.equal(rendered.videoRoute,"cef-vulkan");
    const trace=(file:string,frames:number)=>{const bytes=execFileSync(pair.ffmpeg,["-v","error","-init_hw_device","vulkan=vk:NVIDIA","-filter_hw_device","vk","-hwaccel","vulkan","-hwaccel_device","vk","-hwaccel_output_format","vulkan","-i",file,"-vf","scale_vulkan=w=2:h=2,hwdownload,format=nv12","-frames:v",String(frames),"-f","rawvideo","pipe:1"],{maxBuffer:1024,windowsHide:true});assert.equal(bytes.length,frames*6);return Array.from({length:frames},(_,i)=>bytes[i*6]!);};
    const actual=trace(proxy,36),expected=trace(master,36);assert.ok(new Set(expected).size>4);assert.ok(expected.every((value,i)=>Math.abs(value-actual[i]!)<8),JSON.stringify({expected,actual}));
    const trim=await fetch(new URL('/api/clips/v/trim',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({start:.5})});
    assert.equal(trim.status,200,await trim.clone().text());assert.match(await readFile(entry,'utf8'),/data-video-phase-elapsed/);
    const after=await fetch(new URL('/preview',studio.url));assert.equal(after.status,200,await after.clone().text());assert.match(await after.text(),/"videoProxy"/);
    const afterDirs=(await readdir(cache,{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name));
    const trimmedDir=afterDirs.find(item=>item.name!==dirs[0]!.name);assert.ok(trimmedDir);const trimmedProxy=join(cache,trimmedDir.name,'proxy.mp4'),trimmedMaster=join(dir,'trimmed.mp4');
    assert.equal((await renderComposition({entry,outPath:trimmedMaster,...gpu,frameRange:{startFrame:15,endFrame:39}})).videoRoute,'cef-vulkan');
    const trimmedActual=trace(trimmedProxy,24),trimmedExpected=trace(trimmedMaster,24);
    assert.ok(trimmedExpected.every((value,i)=>Math.abs(value-trimmedActual[i]!)<8),JSON.stringify({trimmedExpected,trimmedActual}));
    const split=await fetch(new URL('/api/clips/v/split',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({at:.8})});
    assert.equal(split.status,200,await split.clone().text());
    const splitPreview=await fetch(new URL('/preview',studio.url));assert.equal(splitPreview.status,200,await splitPreview.clone().text());
    const html=await splitPreview.text();assert.equal((html.match(/"videoProxy"/g)??[]).length,2);
    const splitDirs=(await readdir(cache,{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name)&&!afterDirs.some(old=>old.name===item.name));
    assert.equal(splitDirs.length,2);const pieces=new Map<number,string>();
    for(const item of splitDirs){const path=join(cache,item.name,'proxy.mp4');const metadata=JSON.parse(execFileSync(pair.ffprobe,['-v','error','-select_streams','v:0','-show_entries','stream=nb_frames','-of','json',path],{encoding:'utf8',windowsHide:true}));pieces.set(Number(metadata.streams[0].nb_frames),path);}
    assert.ok(pieces.has(9)&&pieces.has(15),JSON.stringify([...pieces.keys()]));
    const splitActual=[...trace(pieces.get(9)!,9),...trace(pieces.get(15)!,15)];
    assert.ok(trimmedExpected.every((value,i)=>Math.abs(value-splitActual[i]!)<8),JSON.stringify({trimmedExpected,splitActual}));
    const extendedEntry=join(dir,'extended.html'),extendedCache=join(dir,'extended-cache');
    await writeFile(extendedEntry,'<main data-composition-id="c" data-width="256" data-height="256" data-fps="30000/1001" data-duration="1.5"><video data-clip-id="v" src="source.mp4" data-start="0.1" data-duration="1.2" data-offset="0.5" data-playback-rate="1.5" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>');
    const extensionStudio=await startStudio({entry:extendedEntry,rememberProject:false,proxyCacheDir:extendedCache});
    try{
      const extend=await fetch(new URL('/api/clips/v/trim',extensionStudio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({start:0})});
      assert.equal(extend.status,200,await extend.clone().text());assert.match(await readFile(extendedEntry,'utf8'),/data-video-phase-elapsed="-/);
      const preview=await fetch(new URL('/preview',extensionStudio.url));assert.equal(preview.status,200,await preview.clone().text());assert.ok((await preview.text()).includes('"videoProxy"'));
      const entries=(await readdir(extendedCache,{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name));assert.equal(entries.length,1);
      const extendedProxy=join(extendedCache,entries[0]!.name,'proxy.mp4'),extendedMaster=join(dir,'extended.mp4');
      assert.equal((await renderComposition({entry:extendedEntry,outPath:extendedMaster,...gpu,frameRange:{startFrame:0,endFrame:39}})).videoRoute,'cef-vulkan');
      const extendedActual=trace(extendedProxy,39),extendedExpected=trace(extendedMaster,39);
      assert.ok(extendedExpected.every((value,i)=>Math.abs(value-extendedActual[i]!)<8),JSON.stringify({extendedExpected,extendedActual}));
    }finally{await extensionStudio.close();}
    const freezeEntry=join(dir,'freeze.html'),freezeCache=join(dir,'freeze-cache');
    const freezeOffset=process.env.FRANKFRAMES_FREEZE_LAST_SAMPLE==='1'?2.499:process.env.FRANKFRAMES_FREEZE_NEAR_END==='1'?2.475:.731;
    await writeFile(freezeEntry,`<main data-composition-id="c" data-width="256" data-height="256" data-fps="30000/1001" data-duration="1.5"><video data-clip-id="v" src="source.mp4" data-start="0.1" data-duration="1.2" data-offset="${freezeOffset}" data-freeze-frame="true" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main>`);
    const freezeStudio=await startStudio({entry:freezeEntry,rememberProject:false,proxyCacheDir:freezeCache});
    try{
      const preview=await fetch(new URL('/preview',freezeStudio.url));assert.equal(preview.status,200,await preview.clone().text());assert.ok((await preview.text()).includes('"videoProxy"'));
      const entries=(await readdir(freezeCache,{withFileTypes:true})).filter(item=>item.isDirectory()&&/^[a-f0-9]{64}$/.test(item.name));assert.equal(entries.length,1);
      const freezeProxy=join(freezeCache,entries[0]!.name,'proxy.mp4'),freezeMaster=join(dir,'freeze.mp4');
      assert.equal((await renderComposition({entry:freezeEntry,outPath:freezeMaster,...gpu,frameRange:{startFrame:3,endFrame:39}})).videoRoute,'cef-vulkan');
      const actualFreeze=trace(freezeProxy,1)[0]!,expectedFreeze=trace(freezeMaster,36);
      assert.ok(expectedFreeze.every(value=>Math.abs(value-actualFreeze)<8),JSON.stringify({actualFreeze,expectedFreeze}));
      if(process.env.FRANKFRAMES_FREEZE_LAST_SAMPLE==='1'||process.env.FRANKFRAMES_FREEZE_NEAR_END==='1'){
        const native=trace(video,60);assert.ok(Math.abs(actualFreeze-native.at(-1)!)<8,JSON.stringify({actualFreeze,lastSource:native.at(-1),previousSource:native.at(-2)}));
        t.diagnostic(`Último quadro da fonte ${native.at(-1)}, proxy ${actualFreeze}; 360 bytes adicionais lidos ao host.`);
      }
      const browser=await puppeteer.launch({executablePath:(await resolveChrome()).path,headless:true,args:['--no-sandbox','--enable-gpu']});
      try{
        const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(new URL('preview',freezeStudio.url).href,{timeout:90000});
        const samples=await page.evaluate(async()=>{const ff=(window as any).__ff;await ff.ready;const samples=[];for(const ms of [200,700,1100]){await ff.seek(ms);await ff.settle();const video=document.querySelector('[data-ff-media="v"]') as HTMLVideoElement;const canvas=document.createElement('canvas');canvas.width=2;canvas.height=2;const ctx=canvas.getContext('2d')!;ctx.drawImage(video,0,0,2,2);samples.push({tag:video.tagName,src:video.src,time:video.currentTime,ready:video.readyState,pixels:Array.from(ctx.getImageData(0,0,2,2).data)});}return samples;});
        assert.ok(samples.every(sample=>sample.tag==='VIDEO'&&sample.src.endsWith('/proxy.mp4')&&sample.ready>=2));
        assert.ok(samples.every(sample=>sample.time===samples[0]!.time&&JSON.stringify(sample.pixels)===JSON.stringify(samples[0]!.pixels)),JSON.stringify(samples));
        assert.ok(samples[0]!.pixels.some((value,index)=>index%4!==3&&value>20),JSON.stringify(samples));
      }finally{await browser.close();}
    }finally{await freezeStudio.close();}
    t.diagnostic("36 quadros originais, 24 após aparo/divisão, 39 após extensão e 36 congelados comparados por luma; 1554 bytes e 48 bytes do player lidos ao host.");
  }finally{await studio.close();}
});
