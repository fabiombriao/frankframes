// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { buildCaptionComposition, readCaptionFile, resolveFfmpeg } from "@frankframes/producer";
import { fileDigest } from "@frankframes/engine";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-131: transcrição Groq real orienta corte não destrutivo com voz real",{timeout:180000},async t=>{
  const fixture=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||process.env.FRANKFRAMES_GROQ_ACCEPTANCE!=="1"||!fixture)return t.skip("requer aceite GPU, Groq e vídeo autorizado");
  const dir=await tempDir(t,"ff-transcript-groq-real-"),media=join(dir,"source.mov"),entry=join(dir,"index.html");await copyFile(fixture,media);
  const initialHash=await fileDigest(media);
  const duration=Number(process.env.FRANKFRAMES_TRANSCRIPT_SECONDS??'2.6');assert.ok(Number.isFinite(duration)&&duration>=1&&duration<=10);
  const source=`<main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="${duration}" data-audio-normalization="false"><video data-clip-id="v" data-ff-link-group="g" src="source.mov" data-duration="${duration}" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video><audio data-clip-id="a" data-ff-link-group="g" src="source.mov" data-duration="${duration}"></audio></main>`;
  await writeFile(entry,source);const studio=await startStudio({entry,rememberProject:false,audioCacheDir:join(dir,'audio'),proxyCacheDir:join(dir,'proxy')});
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const output=join(dir,name),request=await post('/api/export',{output,preset:'draft',vram:true,strictVram:true,frameRange:{startFrame,endFrame:startFrame+6}});
    assert.equal(request.status,202,await request.clone().text());const deadline=Date.now()+65000;
    for(;;){const {job}=await (await fetch(new URL('/api/export',studio.url))).json() as {job:ExportJob};
      if(job.status==='done'){assert.deepEqual([job.result?.videoRoute,job.result?.frames,job.result?.hasAudio],['cef-vulkan',6,true]);return output;}
      assert.ok(Date.now()<deadline&&(job.status==='queued'||job.status==='running'),JSON.stringify(job));await delay(150);}
  };
  try{
    const response=await post('/api/transcribe',{clipId:'a',provider:'groq',language:'pt'});assert.equal(response.status,200,await response.clone().text());
    const session=await response.json() as {token:string;revision:string;clipId:string;words:Array<{start:number;end:number}>;provider:string};
    assert.equal(session.provider,'groq');assert.ok(session.words.length>=2,'reconhecimento não retornou palavras suficientes');
    const untouchedHistory=await (await fetch(new URL('/api/history',studio.url))).text();
    const initialReview=await post('/api/transcribe/review',{...session,selected:[]});assert.equal(initialReview.status,200,await initialReview.clone().text());
    const {words}=await initialReview.json() as {words:Array<{index:number;start:number;end:number}>};
    let selected:number|undefined,cut:{startFrame:number;endFrame:number}|undefined;
    for(const word of words.filter(word=>word.start>.2&&word.end<duration-.4)){
      const attempt=await post('/api/transcribe/review',{...session,selected:[word.index]});if(!attempt.ok)continue;
      const data=await attempt.json() as {cuts:Array<{startFrame:number;endFrame:number}>};const candidate=data.cuts[0];
      if(data.cuts.length===1&&candidate&&candidate.startFrame>5&&candidate.endFrame+6<=Math.floor(duration*30)){selected=word.index;cut=candidate;break;}
    }
    assert.ok(selected!==undefined&&cut,'nenhuma palavra permitiu corte e comparação no trecho');
    t.diagnostic(JSON.stringify({selectedIndex:selected,cutFrames:cut,wordCount:words.length}));
    assert.equal(await readFile(entry,'utf8'),source);assert.equal(await fileDigest(media),initialHash);assert.equal(await (await fetch(new URL('/api/history',studio.url))).text(),untouchedHistory);
    const before=await render('before.mp4',cut.endFrame);
    const applied=await post('/api/transcribe/cuts',{...session,selected:[selected]});assert.equal(applied.status,200,await applied.clone().text());
    const edited=await readFile(entry,'utf8');assert.notEqual(edited,source);
    const after=await render('after.mp4',cut.startFrame);
    const pair=await resolveFfmpeg(),compared=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0]},pair);
    assert.equal(compared.frames,6);t.diagnostic(JSON.stringify({wordCount:words.length,cutFrames:cut,minimumFrameDb:compared.scenes[0]!.minimumFrameDb,videoReadbackBytes:compared.videoReadbackBytes}));
    const psnr=compared.scenes[0]!.minimumFrameDb;assert.ok(psnr==='inf'||Number(psnr)>30,JSON.stringify(compared.scenes));
    const pcm=(file:string)=>execFileSync(pair.ffmpeg,['-v','error','-i',file,'-vn','-ac','1','-ar','48000','-f','s16le','pipe:1'],{maxBuffer:200000});
    const a=pcm(before),b=pcm(after);assert.equal(a.length,b.length);let error=0,signal=0;const count=a.length/2;
    for(let i=0;i<count;i++){const x=a.readInt16LE(i*2),y=b.readInt16LE(i*2);error+=Math.abs(x-y);signal+=Math.abs(x);}
    t.diagnostic(JSON.stringify({audioSamples:count,meanDifference:error/count,meanSignal:signal/count}));
    assert.ok(count>=9000&&signal/count>100);assert.ok(error/signal<.15,`diferença relativa de áudio ${error/signal}`);
    assert.equal(await fileDigest(media),initialHash);assert.equal((await post('/api/undo',{})).status,200);assert.equal(await readFile(entry,'utf8'),source);
    assert.equal((await post('/api/redo',{})).status,200);assert.equal(await readFile(entry,'utf8'),edited);
  }finally{await studio.close();}
});

test("EDT-131: corte de transcrição preserva mídia real, legendas e quadros pela GPU", {timeout:180000}, async t => {
  const project = process.env.FRANKFRAMES_PODCAST_LEGACY_PROJECT;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !project) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE=1 e FRANKFRAMES_PODCAST_LEGACY_PROJECT");
  const dir = await tempDir(t, "ff-transcript-real-");
  await mkdir(join(dir, "assets"));
  const media = join(dir, "assets", "source.mp4"), entry = join(dir, "index.html"), captionsPath = join(dir, "captions.html");
  await copyFile(join(project, "assets", "source.mp4"), media);
  const hash = async () => createHash("sha256").update(await readFile(media)).digest("hex");
  const beforeHash = await hash();
  const words = [{word:"antes",start:.6,end:.9},{word:"hã",start:1,end:1.2},{word:"depois",start:1.3,end:1.8}];
  const captions = buildCaptionComposition(words.map(word=>({start:word.start,end:word.end,text:word.word,words:[word]})), {width:640,height:360,fps:30,style:"karaoke"});
  const source = '<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3" data-audio-normalization="false"><video data-clip-id="v" data-ff-link-group="g" src="assets/source.mp4" data-start="0" data-duration="3" data-has-audio="false" style="position:absolute;inset:0;width:640px;height:360px;object-fit:cover"></video><audio data-clip-id="a" data-ff-link-group="g" src="assets/source.mp4" data-start="0" data-duration="3"></audio><div data-clip-id="legenda" data-composition-src="captions.html" data-start="0" data-duration="3" data-track="2"></div></main>';
  await writeFile(entry, source); await writeFile(captionsPath, captions);
  const studio = await startStudio({entry, rememberProject:false, audioCacheDir:join(dir,"audio"), proxyCacheDir:join(dir,"proxies"),
    transcribeMeasure:async()=>3, transcribeExtract:async (file,_offset,_duration,signal,run)=>{signal.throwIfAborted();await run(file);},
    transcribeProvider:async()=>({name:"fake",transcribe:async()=>({provider:"fake",text:"antes hã depois",segments:[],words})})});
  const post=(path:string,body:object)=>fetch(new URL(path,studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const render=async(name:string,startFrame:number)=>{
    const output=join(dir,name), request=await post("/api/export",{output,preset:"draft",vram:true,strictVram:true,frameRange:{startFrame,endFrame:startFrame+6}});
    assert.equal(request.status,202,await request.clone().text());
    const deadline=Date.now()+65000;
    for (;;) {
      const {job}=await (await fetch(new URL("/api/export",studio.url))).json() as {job:ExportJob};
      if(job.status==="done"){assert.deepEqual([job.result?.videoRoute,job.result?.frames,job.result?.hasAudio],["cef-vulkan",6,true]);return output;}
      assert.ok(Date.now()<deadline && (job.status==="queued"||job.status==="running"),JSON.stringify(job));
      await delay(150);
    }
  };
  try {
    const transcription=await post("/api/transcribe",{clipId:"a",provider:"local"});
    assert.equal(transcription.status,200,await transcription.clone().text());
    const session=await transcription.json() as object;
    const review=await post("/api/transcribe/review",{...session,selected:[1]});
    assert.equal(review.status,200,await review.clone().text());
    assert.deepEqual((await review.json() as {cuts:unknown}).cuts,[{startFrame:30,endFrame:36}]);
    assert.equal(await readFile(entry,"utf8"),source); assert.equal(await readFile(captionsPath,"utf8"),captions); assert.equal(await hash(),beforeHash);
    const before=await render("before.mp4",39);
    const applied=await post("/api/transcribe/cuts",{...session,selected:[1]});
    assert.equal(applied.status,200,await applied.clone().text());
    const edited=await readFile(entry,"utf8"), changedCaptions=await readFile(captionsPath,"utf8");
    assert.equal(loadComposition(edited).duration.kind,"authored");
    assert.deepEqual(readCaptionFile(changedCaptions).cues.flatMap(cue=>cue.words ?? []).map(word=>word.word),["antes","depois"]);
    const after=await render("after.mp4",33);
    const pair=await resolveFfmpeg();
    const compared=await compareA001Quality({candidate:after,comparison:before,sceneStarts:[0]},pair);
    t.diagnostic(JSON.stringify({frames:compared.frames,scenes:compared.scenes,audio:compared.audio,readback:compared.videoReadbackBytes}));
    assert.equal(compared.frames,6);
    assert.deepEqual(compared.scenes.map(scene=>scene.minimumFrameDb),["inf"]);
    const decode=(file:string)=>execFileSync(pair.ffmpeg,["-v","error","-i",file,"-vn","-ac","1","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:2_000_000});
    const referenceAudio=decode(before), candidateAudio=decode(after);
    const count=Math.floor(Math.min(referenceAudio.length,candidateAudio.length)/2);
    let difference=0, signal=0;
    for(let i=0;i<count;i++){const a=referenceAudio.readInt16LE(i*2),b=candidateAudio.readInt16LE(i*2);difference+=Math.abs(a-b);signal+=Math.abs(a);}
    let bestLag=0,bestError=Number.POSITIVE_INFINITY;
    for(let lag=-512;lag<=512;lag++){
      let error=0,n=0;
      for(let i=512;i<count-512;i+=4){error+=Math.abs(referenceAudio.readInt16LE(i*2)-candidateAudio.readInt16LE((i+lag)*2));n++;}
      if(error/n<bestError){bestError=error/n;bestLag=lag;}
    }
    t.diagnostic(JSON.stringify({audioSamples:count,meanDifference:difference/count,meanSignal:signal/count,bestLag,bestError}));
    assert.equal(referenceAudio.length,candidateAudio.length);
    assert.ok(count>=9000 && signal/count>100,"trecho de áudio insuficiente ou silencioso");
    assert.equal(bestLag,0,"áudio deslocado após o corte");
    assert.ok(difference/signal<.10,`diferença relativa no AAC: ${difference/signal}`);
    assert.equal(await hash(),beforeHash);
    assert.equal((await post("/api/undo",{})).status,200); assert.equal(await readFile(entry,"utf8"),source); assert.equal(await readFile(captionsPath,"utf8"),captions);
    assert.equal((await post("/api/redo",{})).status,200); assert.equal(await readFile(entry,"utf8"),edited); assert.equal(await readFile(captionsPath,"utf8"),changedCaptions);
  } finally {await studio.close();}
});
