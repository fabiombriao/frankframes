// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { appendFile, readFile } from "node:fs/promises";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { generateProxy, interpolatedProxyArgs, runProxyFfmpeg } from "../src/proxy.ts";
import { makeGradeShader } from "../src/video-grade.ts";
import { fileDigest } from "@frankframes/engine";
import { vulkanDecodeArgs, vulkanDeviceArgs, vulkanEncoderArgs } from "../src/layered-vram.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);

test("EDT-153: gerador de proxy interpolado preserva fonte e isola o cache por janela e qualidade", {timeout:120_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const {ffmpeg,ffprobe}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-interpolation-cache-");
  const source=join(dir,"source.mp4"),cacheDir=join(dir,"cache");
  await run(ffmpeg,["-v","error",...vulkanDeviceArgs,"-f","lavfi","-i","testsrc2=size=256x144:rate=24:duration=2","-vf","format=nv12,hwupload",...vulkanEncoderArgs({width:256,height:144},{num:24,den:1},"standard"),"-y",source],{windowsHide:true});
  const original=await readFile(source);
  const options={ffmpeg,ffprobe,source,cacheDir,interpolation:{start:.25,duration:1,fps:48,quality:"medium" as const}};
  const first=await generateProxy(options);
  assert.equal(first.route,"nvidia"); assert.equal(first.cached,false);
  const {stdout}=await run(ffprobe,["-v","error","-select_streams","v:0","-count_frames","-show_entries","stream=codec_name,nb_read_frames,avg_frame_rate","-of","json",first.file],{windowsHide:true});
  const stream=JSON.parse(stdout).streams[0];
  assert.deepEqual([stream.codec_name,Number(stream.nb_read_frames),stream.avg_frame_rate],["av1",48,"48/1"]);
  assert.deepEqual(await generateProxy(options),{...first,cached:true});
  const other=await generateProxy({...options,interpolation:{...options.interpolation,start:.5}});
  assert.notEqual(other.key,first.key);
  const quality=await generateProxy({...options,interpolation:{...options.interpolation,quality:"fast"}});
  assert.notEqual(quality.key,first.key);
  const shader=makeGradeShader({contrast:.25})!;
  const grade={...shader,mode:"vulkan" as const};
  const graded=await generateProxy({...options,interpolation:{...options.interpolation,grade}});
  assert.notEqual(graded.key,first.key);assert.notEqual(await fileDigest(graded.file),await fileDigest(first.file));
  const altered=await generateProxy({...options,interpolation:{...options.interpolation,grade:{...grade,text:grade.text.replace("vec4 hook()", "// revision\nvec4 hook()")}}});
  assert.notEqual(altered.key,graded.key);
  await assert.rejects(generateProxy({...options,interpolation:{...options.interpolation,grade:{...grade,text:"//!HOOK MAIN\n//!BIND HOOKED\nvec4 hook() { texto inválido }"}}}),{code:"E_PROXY_GPU_UNSUPPORTED"});
  await assert.rejects(generateProxy({...options,interpolation:{...options.interpolation,grade:{...grade,mode:"cpu"}}}),{code:"E_PROXY_INTERPOLATION"});
  assert.deepEqual(await readFile(source),original);
  await assert.rejects(generateProxy({...options,interpolation:{...options.interpolation,start:1.5}}),{code:"E_PROXY_INTERPOLATION"});
  await assert.rejects(generateProxy({...options,interpolation:{...options.interpolation,fps:0}}),{code:"E_PROXY_INTERPOLATION"});
  await assert.rejects(generateProxy({...options,signal:AbortSignal.abort()}),{code:"E_PROXY_CANCELED"});
  await appendFile(source,Buffer.from("mudança"));
  const changed=await generateProxy(options);
  assert.notEqual(changed.key,first.key);
});

test("EDT-153: gerador de proxy interpolado aceita trecho real A001", {timeout:120_000}, async t => {
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !source) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const pair=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-real-");
  const before=await fileDigest(source);
  const options={...pair,source,cacheDir:join(dir,"cache"),interpolation:{start:.25,duration:.5,fps:60,quality:"medium" as const}};
  const first=await generateProxy(options);
  assert.deepEqual([first.route,first.cached],["nvidia",false]);
  const {stdout}=await run(pair.ffprobe,["-v","error","-select_streams","v:0","-count_frames","-show_entries","stream=codec_name,nb_read_frames,avg_frame_rate,width,height","-of","json",first.file],{windowsHide:true});
  const stream=JSON.parse(stdout).streams[0];
  assert.deepEqual([stream.codec_name,Number(stream.nb_read_frames),stream.avg_frame_rate],["av1",30,"60/1"]);
  assert.ok(Math.max(stream.width,stream.height)<=960);
  assert.deepEqual(await generateProxy(options),{...first,cached:true});
  assert.equal(await fileDigest(source),before);
});

test("EDT-153: gerações Vulkan consecutivas de proxy não travam", {timeout:100_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const {ffmpeg,ffprobe}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-repeat-");
  const source=join(dir,"source.mp4"),cacheDir=join(dir,"cache");
  await run(ffmpeg,["-v","error",...vulkanDeviceArgs,"-f","lavfi","-i","testsrc2=size=256x144:rate=24:duration=2","-vf","format=nv12,hwupload",...vulkanEncoderArgs({width:256,height:144},{num:24,den:1},"standard"),"-y",source],{windowsHide:true});
  const elapsed:number[]=[];
  for(let i=0;i<4;i++){
    const start=performance.now();
    const quality=i%2 ? "fast" : "medium";
    let result;
    try { result=await generateProxy({ffmpeg,ffprobe,source,cacheDir,signal:AbortSignal.timeout(15000),interpolation:{start:i*.1,duration:1,fps:48,quality}}); }
    catch(error) { throw new Error(`proxy ${i}, janela ${i*.1}s, qualidade ${quality}, após ${Math.round(performance.now()-start)}ms`,{cause:error}); }
    assert.deepEqual([result.route,result.cached],["nvidia",false]);elapsed.push(Math.round(performance.now()-start));
  }
  t.diagnostic(JSON.stringify({elapsedMs:elapsed}));
});

test("EDT-153: janela fracionária Vulkan conclui isoladamente", {timeout:30_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const {ffmpeg,ffprobe}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-isolated-");
  const source=process.env.FRANKFRAMES_PROXY_TEST_SOURCE ?? join(dir,"source.mp4"),output=join(dir,"out.mp4");
  if(!process.env.FRANKFRAMES_PROXY_TEST_SOURCE) await run(ffmpeg,["-v","error",...vulkanDeviceArgs,"-f","lavfi","-i","testsrc2=size=256x144:rate=24:duration=2","-vf","format=nv12,hwupload",...vulkanEncoderArgs({width:256,height:144},{num:24,den:1},"standard"),"-y",source],{windowsHide:true});
  const duration=Number(process.env.FRANKFRAMES_PROXY_TEST_DURATION ?? 1);
  const width=Number(process.env.FRANKFRAMES_PROXY_TEST_WIDTH ?? 256),height=Number(process.env.FRANKFRAMES_PROXY_TEST_HEIGHT ?? 144);
  assert.ok(Number.isFinite(duration) && duration>0 && duration<=10);
  assert.ok(Number.isInteger(width) && width>0 && Number.isInteger(height) && height>0);
  const args=interpolatedProxyArgs("nvidia",source,output,{start:Number(process.env.FRANKFRAMES_PROXY_TEST_START ?? .3),duration,fps:48,quality:process.env.FRANKFRAMES_PROXY_TEST_QUALITY === "medium" ? "medium" : "fast"},{width,height},1_000_000);
  if(process.env.FRANKFRAMES_PROXY_TEST_PRE_SCALE === "1") {
    const filter=args.indexOf("-vf")+1, finalScale=new RegExp(`,libplacebo=w=${width}:h=${height}:[^,]+,format=vulkan$`);
    const match=args[filter]!.match(finalScale);assert.ok(match);
    args[filter]=args[filter]!.replace(finalScale,"").replace(",fruc_vulkan=",`${match[0]},fruc_vulkan=`);
  }
  if(process.env.FRANKFRAMES_PROXY_TEST_NO_FRUC === "1") {
    const filter=args.indexOf("-vf")+1;
    args[filter]=args[filter]!.replace(/,fruc_vulkan=[^,]+/,"");
  }
  if(process.env.FRANKFRAMES_PROXY_TEST_NATIVE_SCALE === "1") {
    const filter=args.indexOf("-vf")+1;
    args[filter]=args[filter]!.replace(new RegExp(`libplacebo=w=${width}:h=${height}:[^,]+`),`scale_vulkan=w=${width}:h=${height}`);
  }
  if(process.env.FRANKFRAMES_PROXY_TEST_COLOR_FIRST === "1") {
    const filter=args.indexOf("-vf")+1;
    args[filter]=args[filter]!.replace(",fruc_vulkan=",",libplacebo=format=nv12:colorspace=smpte170m:range=tv:disable_linear=1:dithering=none,format=vulkan,fruc_vulkan=")
      .replace(new RegExp(`libplacebo=w=${width}:h=${height}:[^,]+`),`scale_vulkan=w=${width}:h=${height}`);
  }
  if(process.env.FRANKFRAMES_PROXY_TEST_NULL === "1") {
    const encoder=args.indexOf("-c:v");
    args.splice(encoder,args.length-encoder,"-c:v","wrapped_avframe","-f","null","-");
  }
  if(process.env.FRANKFRAMES_PROXY_TEST_SURFACES) args[args.indexOf("-extra_hw_frames")+1]=process.env.FRANKFRAMES_PROXY_TEST_SURFACES;
  if(process.env.FRANKFRAMES_PROXY_TEST_SERIAL === "1") args.splice(1,0,"-filter_threads","1","-threads","1");
  if(process.env.FRANKFRAMES_PROXY_TEST_ASYNC) args.splice(args.indexOf("-c:v")+2,0,"-async_depth",process.env.FRANKFRAMES_PROXY_TEST_ASYNC);
  args.splice(1,0,"-nostats","-stats_period","1","-progress","pipe:2");
  try {await runProxyFfmpeg(ffmpeg,args,AbortSignal.timeout(Number(process.env.FRANKFRAMES_PROXY_TEST_TIMEOUT ?? 8000)),undefined,false,10000);}
  catch(error){const stderr=(error as {stderr?:string}).stderr ?? "";t.diagnostic(stderr.split(/\r?\n/).filter(line=>/frame=|error|failed|stream mapping/i.test(line)).slice(-12).join("\n"));throw error;}
  if(process.env.FRANKFRAMES_PROXY_TEST_NULL!=="1") {
    const {stdout}=await run(ffprobe,["-v","error","-select_streams","v:0","-count_frames","-show_entries","stream=nb_read_frames,width,height,avg_frame_rate","-of","json",output],{windowsHide:true});
    const stream=JSON.parse(stdout).streams[0];
    assert.deepEqual([Number(stream.nb_read_frames),stream.width,stream.height,stream.avg_frame_rate],[Math.round(duration*48),width,height,"48/1"]);
  }
});

test("EDT-127: mede VRAM global de proxy A001 com e sem reserva", {timeout:100_000}, async t => {
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || process.env.FRANKFRAMES_VRAM_BENCHMARK!=="1" || !source) return t.skip("ative FRANKFRAMES_GPU_ACCEPTANCE, FRANKFRAMES_VRAM_BENCHMARK e informe A001");
  const duration=Number(process.env.FRANKFRAMES_VRAM_DURATION ?? 1);
  const denoise=Number(process.env.FRANKFRAMES_VRAM_DENOISE ?? 0);
  assert.ok(Number.isFinite(duration) && duration>0 && duration<=3);
  assert.ok(Number.isFinite(denoise) && denoise>=0 && denoise<=10);
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-vram-bench-");
  const memory=async()=>{
    const {stdout}=await run("nvidia-smi",["--query-gpu=memory.used","--format=csv,noheader,nounits"],{windowsHide:true,timeout:5000});
    const value=Number(stdout.trim().split(/\r?\n/)[0]);assert.ok(Number.isFinite(value));return value;
  };
  const observations:Array<{extra:number;startMiB:number;peakMiB:number;elapsedMs:number;ok:boolean;reason?:string}>=[];
  for(let repeat=0;repeat<3;repeat++) for(const extra of [0,8]){
    const args=interpolatedProxyArgs("nvidia",source,join(dir,`${repeat}-${extra}.mp4`),{start:.3,duration,fps:60,quality:"medium",...(denoise ? {denoise} : {})},{width:960,height:540},2_000_000_000);
    if(extra===0) args.splice(args.indexOf("-extra_hw_frames"),2);
    args.splice(1,0,"-nostats","-stats_period","1","-progress","pipe:2");
    const startMiB=await memory(),samples=[startMiB];let done=false;
    const watcher=(async()=>{while(!done){await new Promise(resolve=>setTimeout(resolve,200));if(!done) samples.push(await memory());}})();
    const started=performance.now();let ok=false,reason:string|undefined;
    try {await runProxyFfmpeg(ffmpeg,args,AbortSignal.timeout(15000),undefined,false,12000);ok=true;}
    catch(error) {reason=error instanceof Error ? error.message : String(error);}
    finally {done=true;await watcher;}
    observations.push({extra,startMiB,peakMiB:Math.max(...samples),elapsedMs:Math.round(performance.now()-started),ok,...(reason ? {reason} : {})});
  }
  t.diagnostic(JSON.stringify({duration,denoise,observations,scope:"VRAM global amostrada; inclui outros processos e pode perder picos"}));
  assert.ok(observations.filter(item=>item.extra===8).every(item=>item.ok));
});

test("EDT-127: compara escala Vulkan nativa com libplacebo no proxy", {timeout:60_000}, async t => {
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || process.env.FRANKFRAMES_PROXY_SCALE_COMPARE!=="1" || !source)
    return t.skip("ative FRANKFRAMES_GPU_ACCEPTANCE, FRANKFRAMES_PROXY_SCALE_COMPARE e informe A001");
  const {ffmpeg,ffprobe}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-scale-compare-");
  const width=Number(process.env.FRANKFRAMES_PROXY_TEST_WIDTH ?? 960),height=Number(process.env.FRANKFRAMES_PROXY_TEST_HEIGHT ?? 540);
  assert.ok(Number.isInteger(width) && width>=2 && width%2===0 && Number.isInteger(height) && height>=2 && height%2===0);
  const requested=process.env.FRANKFRAMES_PROXY_COMPARE_VARIANT;
  assert.ok(requested===undefined || ["native","color-first","pre-scale"].includes(requested));
  const variants=["placebo",...(["native","color-first","pre-scale"] as const).filter(variant=>requested===undefined || variant===requested)];
  const outputs:string[]=[];
  for(const variant of variants) {
    const output=join(dir,variant+".mp4");
    const args=interpolatedProxyArgs("nvidia",source,output,{start:.3,duration:1,fps:48,quality:"medium"},{width,height},2_000_000_000);
    if(variant==="pre-scale") {
      const filter=args.indexOf("-vf")+1;
      const finalScale=new RegExp(`,libplacebo=w=${width}:h=${height}:[^,]+,format=vulkan$`);
      const match=args[filter]!.match(finalScale); assert.ok(match);
      args[filter]=args[filter]!.replace(finalScale,"").replace(",fruc_vulkan=",`${match[0]},fruc_vulkan=`);
    } else if(variant!=="placebo") {const filter=args.indexOf("-vf")+1;args[filter]=args[filter]!.replace(new RegExp(`libplacebo=w=${width}:h=${height}:[^,]+`),`scale_vulkan=w=${width}:h=${height}`);
      if(variant==="color-first") args[filter]=args[filter]!.replace(",fruc_vulkan=",",libplacebo=format=nv12:colorspace=smpte170m:range=tv:disable_linear=1:dithering=none,format=vulkan,fruc_vulkan=");}
    args.splice(1,0,"-nostats","-stats_period","1","-progress","pipe:2");
    await runProxyFfmpeg(ffmpeg,args,AbortSignal.timeout(15000),undefined,false,12000);
    outputs.push(output);
  }
  const read=async(file:string)=>{
    const {stdout}=await run(ffmpeg,["-v","error",...vulkanDeviceArgs,...vulkanDecodeArgs,"-i",file,"-vf","libplacebo=w=64:h=36:format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none,hwdownload,format=rgba","-frames:v","24","-f","rawvideo","-"],{encoding:"buffer",maxBuffer:300000,windowsHide:true});
    return stdout;
  };
  const images=await Promise.all(outputs.map(read));const a=images[0]!;assert.ok(a.length>0);
  const metadata=await Promise.all(outputs.map(async file=>JSON.parse((await run(ffprobe,["-v","error","-select_streams","v:0","-show_entries","stream=width,height,pix_fmt,color_space,color_transfer,color_primaries,color_range","-of","json",file],{windowsHide:true})).stdout).streams[0]));
  const means:number[]=[];
  for(const [index,b] of images.slice(1).entries()){
    assert.equal(a.length,b.length);let total=0,max=0;const differences:number[]=[];
    for(let i=0;i<a.length;i++) if(i%4!==3){const diff=Math.abs(a[i]!-b[i]!);total+=diff;max=Math.max(max,diff);differences.push(diff);}
    differences.sort((x,y)=>x-y);const delta=total/differences.length,p95=differences[Math.floor(differences.length*.95)]!;
    t.diagnostic(JSON.stringify({variant:variants[index+1],size:[width,height],meanRgbDifference:delta,p95RgbDifference:p95,maxRgbDifference:max,readbackBytes:a.length+b.length,metadata:[metadata[0],metadata[index+1]]}));
    means.push(delta);
  }
  assert.ok(means.every(delta=>delta<8),`diferença média de cor acima do limite exploratório: ${means}`);
});

test("EDT-127: alternativa de escala compara cruzamento de objetos", {timeout:60_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || process.env.FRANKFRAMES_PROXY_SCALE_COMPARE!=="1") return t.skip("ative FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_PROXY_SCALE_COMPARE");
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-crossing-");const source=join(dir,"source.mp4");
  const pattern="if(between(Y,40,100),if(between(X,20+6*N,60+6*N),222,if(between(X,196-6*N,236-6*N),140,32)),32)";
  const chroma="if(between(X,10+3*N,30+3*N),220,if(between(X,98-3*N,118-3*N),60,128))";
  await run(ffmpeg,["-v","error",...vulkanDeviceArgs,"-f","lavfi","-i",`color=s=256x144:r=24:d=2,geq=lum='${pattern}':cb='${chroma}':cr='256-${chroma}'`,"-vf","format=nv12,hwupload",...vulkanEncoderArgs({width:256,height:144},{num:24,den:1},"standard"),"-y",source],{windowsHide:true});
  const outputs:string[]=[];
  for(const alternative of [false,true]){
    const output=join(dir,alternative?"alternative.mp4":"original.mp4");
    const args=interpolatedProxyArgs("nvidia",source,output,{start:.3,duration:1,fps:48,quality:"medium"},{width:256,height:144},10_000_000);
    if(alternative){const filter=args.indexOf("-vf")+1;args[filter]=args[filter]!.replace(",fruc_vulkan=",",libplacebo=format=nv12:colorspace=smpte170m:range=tv:disable_linear=1:dithering=none,format=vulkan,fruc_vulkan=").replace(/libplacebo=w=256:h=144:[^,]+/,"scale_vulkan=w=256:h=144");}
    args.splice(1,0,"-nostats","-stats_period","1","-progress","pipe:2");await runProxyFfmpeg(ffmpeg,args,AbortSignal.timeout(15000),undefined,false,12000);outputs.push(output);
  }
  const read=async(file:string)=>Buffer.from((await run(ffmpeg,["-v","error",...vulkanDeviceArgs,...vulkanDecodeArgs,"-i",file,"-vf","scale_vulkan=w=128:h=72,hwdownload,format=nv12","-frames:v","48","-f","rawvideo","-"],{encoding:"buffer",maxBuffer:700_000,windowsHide:true})).stdout);
  const [a,b]=await Promise.all(outputs.map(read));assert.equal(a!.length,b!.length);assert.equal(a!.length,48*128*72*3/2);
  const frames=[];const chromaFrames=[];for(let frame=0;frame<48;frame++){let sum=0,color=0;const start=frame*128*72*3/2;for(let i=0;i<128*72;i++)sum+=Math.abs(a![start+i]!-b![start+i]!);for(let i=128*72;i<128*72*3/2;i++)color+=Math.abs(a![start+i]!-b![start+i]!);frames.push(sum/(128*72));chromaFrames.push(color/(128*72/2));}
  const mean=frames.reduce((x,y)=>x+y,0)/frames.length,max=Math.max(...frames),chromaMean=chromaFrames.reduce((x,y)=>x+y,0)/chromaFrames.length,chromaMax=Math.max(...chromaFrames);
  t.diagnostic(JSON.stringify({meanLumaDifference:mean,maxFrameLumaDifference:max,meanChromaDifference:chromaMean,maxFrameChromaDifference:chromaMax,worstFrame:frames.indexOf(max),readbackBytes:a!.length+b!.length}));
  assert.ok(mean<8 && max<15 && chromaMean<8 && chromaMax<15,`diferença no cruzamento acima do limite exploratório: luma ${mean}/${max}, croma ${chromaMean}/${chromaMax}`);
});

test("EDT-127: redução antecipada compara cruzamento colorido", {timeout:60_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || process.env.FRANKFRAMES_PROXY_SCALE_COMPARE!=="1") return t.skip("ative FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_PROXY_SCALE_COMPARE");
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-prescale-crossing-"),source=join(dir,"source.mp4");
  const pattern="if(between(Y,80,200),if(between(X,40+12*N,120+12*N),222,if(between(X,392-12*N,472-12*N),140,32)),32)";
  const chroma="if(between(X,20+6*N,60+6*N),220,if(between(X,196-6*N,236-6*N),60,128))";
  await run(ffmpeg,["-v","error",...vulkanDeviceArgs,"-f","lavfi","-i",`color=s=512x288:r=24:d=2,geq=lum='${pattern}':cb='${chroma}':cr='256-${chroma}'`,"-vf","format=nv12,hwupload",...vulkanEncoderArgs({width:512,height:288},{num:24,den:1},"standard"),"-y",source],{windowsHide:true});
  const outputs:string[]=[];
  for(const preScale of [false,true]) {
    const output=join(dir,preScale?"pre-scale.mp4":"current.mp4"),args=interpolatedProxyArgs("nvidia",source,output,{start:.3,duration:1,fps:48,quality:"medium"},{width:256,height:144},10_000_000);
    if(preScale) {const filter=args.indexOf("-vf")+1,finalScale=/,libplacebo=w=256:h=144:[^,]+,format=vulkan$/;const match=args[filter]!.match(finalScale);assert.ok(match);args[filter]=args[filter]!.replace(finalScale,"").replace(",fruc_vulkan=",`${match[0]},fruc_vulkan=`);}
    args.splice(1,0,"-nostats","-stats_period","1","-progress","pipe:2");await runProxyFfmpeg(ffmpeg,args,AbortSignal.timeout(15000),undefined,false,12000);outputs.push(output);
  }
  const read=async(file:string)=>Buffer.from((await run(ffmpeg,["-v","error",...vulkanDeviceArgs,...vulkanDecodeArgs,"-i",file,"-vf","libplacebo=w=128:h=72:format=rgba,hwdownload,format=rgba","-frames:v","48","-f","rawvideo","-"],{encoding:"buffer",maxBuffer:2_000_000,windowsHide:true})).stdout);
  const [a,b]=await Promise.all(outputs.map(read));assert.equal(a!.length,b!.length);assert.equal(a!.length,48*128*72*4);
  const means:number[]=[];for(let frame=0;frame<48;frame++){let total=0;const start=frame*128*72*4;for(let i=0;i<128*72*4;i++)if(i%4!==3)total+=Math.abs(a![start+i]!-b![start+i]!);means.push(total/(128*72*3));}
  const mean=means.reduce((x,y)=>x+y,0)/means.length,max=Math.max(...means);
  t.diagnostic(JSON.stringify({meanRgbDifference:mean,maxFrameMeanRgbDifference:max,worstFrame:means.indexOf(max),readbackBytes:a!.length+b!.length}));
  assert.ok(mean<3 && max<10,`diferença exploratória: média ${mean}, pior quadro ${max}`);
});

test("EDT-153: protótipo de proxy interpolado usa superfícies Vulkan até o encoder", {timeout:120_000}, async t => {
  const source=process.env.FRANKFRAMES_ACCEPTANCE_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !source) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_ACCEPTANCE_VIDEO");
  const {ffmpeg,ffprobe}=await resolveFfmpeg(),dir=await tempDir(t,"ff-interpolated-proxy-");
  const file=join(dir,"proxy.mp4");
  const filter="trim=start=0:end=1,settb=AVTB,setpts=PTS-STARTPTS,fruc_vulkan=fps=60:perf=medium,fps=fps=60:start_time=0,libplacebo=w=320:h=180:fit_mode=contain:format=nv12:colorspace=smpte170m:range=tv:disable_linear=1:dithering=none,format=vulkan";
  const {stderr}=await run(ffmpeg,["-hide_banner","-loglevel","verbose","-xerror",...vulkanDeviceArgs,...vulkanDecodeArgs,"-noautorotate","-i",source,"-an","-vf",filter,"-frames:v","24",...vulkanEncoderArgs({width:320,height:180},{num:60,den:1},"standard"),"-y",file],{maxBuffer:8*1024*1024,windowsHide:true});
  assert.match(stderr,/graph.*input.*pixfmt:vulkan/i);
  assert.match(stderr,/Using input frames context \(format vulkan\) with av1_vulkan encoder/i);
  assert.doesNotMatch(stderr,/hwdownload|hwupload|auto_scale/i);
  const {stdout}=await run(ffprobe,["-v","error","-select_streams","v:0","-count_frames","-show_entries","stream=codec_name,nb_read_frames,width,height","-of","json",file],{windowsHide:true});
  const stream=JSON.parse(stdout).streams[0];
  assert.deepEqual([stream.codec_name,stream.width,stream.height,Number(stream.nb_read_frames)],["av1",320,180,24]);
  await run(ffmpeg,["-v","error","-xerror",...vulkanDeviceArgs,...vulkanDecodeArgs,"-i",file,"-f","null","-"],{windowsHide:true});
  t.diagnostic("decodificação, fluxo óptico, redução e AV1 operaram em Vulkan; sem prova de cópias internas do driver");
});

test("EDT-153: proxy Vulkan interpola movimento em vez de repetir quadros", {timeout:120_000}, async t => {
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE");
  const {ffmpeg}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-motion-");
  const source=join(dir,"source.mp4"),filter="if(between(Y,80,140),if(between(X,25+6*N,65+6*N),222,if(between(X,200-4*N,240-4*N),140,32)),32)";
  await run(ffmpeg,["-v","error",...vulkanDeviceArgs,"-f","lavfi","-i",`color=s=256x256:r=24:d=2.2,geq=lum='${filter}':cb=128:cr=128`,"-vf","format=nv12,hwupload",...vulkanEncoderArgs({width:256,height:256},{num:24,den:1},"standard"),"-y",source],{windowsHide:true});
  const outputs:string[]=[];
  for(const interpolated of [false,true]){
    const file=join(dir,interpolated ? "interpolated.mp4" : "repeated.mp4");
    const graph=`trim=start=0:end=2,settb=AVTB,setpts=PTS-STARTPTS,${interpolated ? "fruc_vulkan=fps=48:perf=medium," : ""}fps=fps=48:start_time=0,libplacebo=w=256:h=256:format=nv12:colorspace=smpte170m:range=tv:disable_linear=1:dithering=none,format=vulkan`;
    const {stderr}=await run(ffmpeg,["-hide_banner","-loglevel","verbose","-xerror",...vulkanDeviceArgs,...vulkanDecodeArgs,"-i",source,"-vf",graph,"-frames:v","48",...vulkanEncoderArgs({width:256,height:256},{num:48,den:1},"standard"),"-y",file],{maxBuffer:8*1024*1024,windowsHide:true});
    assert.match(stderr,/Using input frames context \(format vulkan\) with av1_vulkan encoder/i);
    assert.doesNotMatch(stderr,/hwdownload|hwupload|auto_scale/i);
    outputs.push(file);
  }
  const frames:Buffer[]=[];
  for(const file of outputs){
    const {stdout}=await run(ffmpeg,["-v","error",...vulkanDeviceArgs,...vulkanDecodeArgs,"-ss",String(14/48-.0001),"-i",file,"-vf","scale_vulkan=w=64:h=64,hwdownload,format=nv12","-frames:v","3","-f","rawvideo","-"],{encoding:"buffer",maxBuffer:18432,windowsHide:true});
    frames.push(stdout);
  }
  const luma=(buffer:Buffer,i:number)=>buffer.subarray(i*6144,i*6144+4096);
  const difference=(a:Buffer,b:Buffer)=>a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]!),0)/a.length;
  const repeated=difference(luma(frames[0]!,0),luma(frames[0]!,1));
  const first=difference(luma(frames[1]!,0),luma(frames[1]!,1));
  const second=difference(luma(frames[1]!,1),luma(frames[1]!,2));
  t.diagnostic(JSON.stringify({repeated,first,second,validationReadbackBytes:frames.reduce((sum,b)=>sum+b.length,0)}));
  assert.ok(first>repeated+.1 && second>.1,"fluxo óptico precisa produzir movimento entre os quadros");
});
