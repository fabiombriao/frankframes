// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import * as proxy from "../src/proxy.ts";
import { physicalVideoGpuPolicy } from "../src/video-gpu-policy.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("proxy temporal simples mantém vídeo na rota Vulkan",async()=>{
  const request={start:0.2,duration:1.5,fps:30000/1001,frameRate:{num:30000,den:1001},timelineRate:1.5,timelineStart:0.1,quality:"none" as const,plain:true as const};
  const args=proxy.interpolatedProxyArgs("nvidia","input.mov","output.mp4",request,{width:256,height:144},1_000_000).join(" ");
  assert.match(args,/fps=30000\/1001/);assert.match(args,/av1_vulkan/);assert.doesNotMatch(args,/hwdownload|fruc_vulkan|minterpolate|libsvtav1/);
  const held={...request,duration:.001,timelineRate:1,timelineStart:0,holdLastSourceFrame:true as const};
  const heldArgs=proxy.interpolatedProxyArgs("nvidia","input.mov","output.mp4",held,{width:256,height:144},1_000_000).join(" ");
  assert.match(heldArgs,/tpad=stop_mode=clone:stop_duration=0\.066733333,fps=30000\/1001/);assert.doesNotMatch(heldArgs,/hwdownload|hwupload/);
  const mirrored={...request,mirrorOrientation:{rotation:90,displayWidth:144,displayHeight:256}};
  const mirroredArgs=proxy.interpolatedProxyArgs("nvidia","input.mov","output.mp4",mirrored,{width:144,height:256},1_000_000).join(" ");
  assert.match(mirroredArgs,/rotate=270.*vflip_vulkan.*sidedata=mode=delete:type=DISPLAYMATRIX/);assert.doesNotMatch(mirroredArgs,/hwdownload|hwupload|libsvtav1/);
  assert.throws(()=>proxy.interpolatedProxyArgs("cpu","input.mov","output.mp4",mirrored,{width:144,height:256},1_000_000),{code:"E_PROXY_GPU_UNSUPPORTED"});
  for(const invalid of [{...request,quality:"fast" as const},{...request,denoise:1},{...request,frameRate:undefined},{...request,timelineRate:undefined},
    {...mirrored,mirrorOrientation:{rotation:45,displayWidth:144,displayHeight:256}},{...mirrored,mirrorOrientation:{rotation:0,displayWidth:0,displayHeight:256}},
    {...held,plain:undefined},{...held,timelinePhase:{elapsed:0,duration:1}}])
    await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:invalid}),{code:"E_PROXY_INTERPOLATION"});
});

test("geração de proxy encerra processo sem progresso e retorna erro", async () => {
  await assert.rejects(proxy.runProxyFfmpeg(process.execPath,["-e","setInterval(() => {}, 1000)"],undefined,undefined,false,50),/ficou inativo/);
  await assert.rejects(proxy.runProxyFfmpeg(process.execPath,["-e","setInterval(() => process.stderr.write('frame=0\\n'), 5)"],undefined,undefined,false,150),/ficou inativo/);
  await proxy.runProxyFfmpeg(process.execPath,["-e","let n=0;const h=setInterval(()=>{process.stderr.write('frame='+ ++n+'\\n');if(n===7)clearInterval(h)},30)"],undefined,undefined,false,150);
});

test("validação de proxy interrompe decodificador sem progresso", async () => {
  let called = false;
  const stalled: typeof proxy.runProxyFfmpeg = async (_file, args, signal, cwd, shader, idle) => {
    called = true;
    assert.ok(args.includes("-progress"));
    assert.equal(idle, 60_000);
    await proxy.runProxyFfmpeg(process.execPath, ["-e", "setInterval(() => process.stderr.write('frame=0\\n'), 5)"], signal, cwd, shader, 150);
  };
  await assert.rejects(proxy.validateProxyDecode("proxy.mp4", "ffmpeg", "nvidia", undefined, stalled), /ficou inativo/);
  assert.equal(called, true);
});

test("geração de proxy encerra ao detectar erro do compilador de shader", async () => {
  await assert.rejects(proxy.runProxyFfmpeg(process.execPath,["-e","process.stderr.write(\"shaderc compile status 'error'\\n\"); setInterval(() => {}, 1000)"],undefined,undefined,true,1000),/shader de vídeo falhou/);
  await assert.doesNotReject(proxy.runProxyFfmpeg(process.execPath,["-e","process.stderr.write('shaderc compile status success (0 errors, 0 warnings)\\n')"],undefined,undefined,true,1000));
});

test("proxy interpolado Vulkan recusa falha de shader mesmo sem efeitos adicionais", async () => {
  const args = ['-e', 'process.stderr.write("shaderc compile status \'error\'\\n");'];
  await assert.doesNotReject(proxy.runProxyFfmpeg(process.execPath,args,undefined,undefined,false,1000));
  await assert.rejects(proxy.runProxyEncoder(process.execPath,args,'nvidia',true), /shader de vídeo falhou/);
  await assert.doesNotReject(proxy.runProxyEncoder(process.execPath,['-e', 'process.stderr.write("shaderc compile status success (0 errors)\\n")'],'nvidia',true));
});

test("proxy interpolado planeja Vulkan com GPU e CPU apenas sem GPU", async () => {
  const plan=(proxy as any).interpolatedProxyArgs;
  assert.equal(typeof plan,"function");
  const window={start:.25,duration:1,fps:48,quality:"medium" as const};
  const cpu=await physicalVideoGpuPolicy("PROXY",async()=>"[]","linux");
  const gpu=await physicalVideoGpuPolicy("PROXY",async()=>JSON.stringify(["PCI\\VEN_10DE&DEV_1234"]),"win32");
  const software=plan(cpu,"input.mp4","output.mp4",window,{width:256,height:144},1_000_000).join(" ");
  const hardware=plan(gpu,"input.mp4","output.mp4",window,{width:256,height:144},1_000_000).join(" ");
  assert.match(software,/minterpolate=fps=48/); assert.match(software,/libsvtav1/); assert.doesNotMatch(software,/fruc_vulkan/);
  assert.match(hardware,/fruc_vulkan=fps=48/); assert.match(hardware,/av1_vulkan/); assert.doesNotMatch(hardware,/minterpolate|libsvtav1|hwdownload/);
  const denoise={...window,denoise:10};
  assert.match(plan(gpu,"input.mp4","output.mp4",denoise,{width:256,height:144},1_000_000).join(" "),/nlmeans_vulkan=s=10:p=5:r=9:t=2/);
  assert.match(plan(cpu,"input.mp4","output.mp4",denoise,{width:256,height:144},1_000_000).join(" "),/nlmeans=s=10:p=5:r=9/);
  const stabilized={...window,stabilize:{intensity:75,fps:{num:24,den:1}}};
  assert.match(plan(gpu,"input.mp4","output.mp4",stabilized,{width:256,height:144},1_000_000).join(" "),/custom_shader_path=proxy-stabilize\.hook/);
  assert.throws(()=>plan(cpu,"input.mp4","output.mp4",stabilized,{width:256,height:144},1_000_000),{code:"E_PROXY_GPU_UNSUPPORTED"});
  const normal={...stabilized,fps:24,quality:"none" as const};
  const normalPlan=plan(gpu,"input.mp4","output.mp4",normal,{width:256,height:144},1_000_000).join(" ");
  assert.match(normalPlan,/custom_shader_path=proxy-stabilize\.hook/);assert.doesNotMatch(normalPlan,/fruc_vulkan|minterpolate/);
  const normalDenoise={start:0,duration:1,fps:24,quality:"none" as const,denoise:10};
  const denoiseGpu=plan(gpu,"input.mp4","output.mp4",normalDenoise,{width:256,height:144},1_000_000).join(" ");
  assert.match(denoiseGpu,/nlmeans_vulkan=s=10:p=5:r=9:t=2/);assert.match(denoiseGpu,/av1_vulkan/);assert.doesNotMatch(denoiseGpu,/fruc_vulkan|minterpolate|hwdownload/);
  const denoiseCpu=plan(cpu,"input.mp4","output.mp4",normalDenoise,{width:256,height:144},1_000_000).join(" ");
  assert.match(denoiseCpu,/nlmeans=s=10:p=5:r=9/);assert.doesNotMatch(denoiseCpu,/minterpolate|fruc_vulkan/);
  const fractionalDenoise={...normalDenoise,fps:30000/1001,frameRate:{num:30000,den:1001}};
  assert.match(plan(gpu,"input.mp4","output.mp4",fractionalDenoise,{width:256,height:144},1_000_000).join(" "),/fps=30000\/1001/);
  await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:{...fractionalDenoise,frameRate:{num:30,den:1}}}),{code:"E_PROXY_INTERPOLATION"});
  for (const frameRate of [{num:0,den:1},{num:30000,den:0},{num:NaN,den:1}])
    await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:{...fractionalDenoise,frameRate}}),{code:"E_PROXY_INTERPOLATION"});
  const paced={...fractionalDenoise,duration:1.5,timelineRate:1.5,timelineStart:1.001};
  const pacedPlan=plan(gpu,"input.mp4","output.mp4",paced,{width:256,height:144},1_000_000).join(" ");
  assert.ok(pacedPlan.indexOf("select=") < pacedPlan.indexOf("nlmeans_vulkan"));
  assert.doesNotMatch(pacedPlan,/fruc_vulkan|minterpolate|hwdownload/);
  for (const bad of [{...paced,timelineStart:-0.1},{...paced,timelineRate:0},{...paced,quality:"fast" as const}])
    await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:bad}),{code:"E_PROXY_INTERPOLATION"});
  const phased={...paced,timelinePhase:{elapsed:0.25,duration:1.25}};
  assert.match(plan(gpu,"input.mp4","output.mp4",phased,{width:256,height:144},1_000_000).join(" "),/nlmeans_vulkan/);
  for (const timelinePhase of [{elapsed:0.25,duration:1.1},{elapsed:NaN,duration:2}])
    await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:{...paced,timelinePhase}}),{code:"E_PROXY_INTERPOLATION"});
  const offsetPlan=plan(gpu,"input.mp4","output.mp4",{...normal,start:.137},{width:256,height:144},1_000_000).join(" ");
  assert.match(offsetPlan,/fps=24\/1,trim=start_frame=3:end_frame=27/);
  const fractional={...normal,fps:30000/1001,stabilize:{intensity:75,fps:{num:30000,den:1001}}};
  const fractionalPlan=plan(gpu,"input.mp4","output.mp4",fractional,{width:256,height:144},1_000_000).join(" ");
  assert.match(fractionalPlan,/fps=30000\/1001/);assert.match(fractionalPlan,/-r 30000\/1001/);
  assert.throws(()=>plan(gpu,"input.mp4","output.mp4",{...window,quality:"none"},{width:256,height:144},1_000_000),{code:"E_PROXY_INTERPOLATION"});
  await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:{...window,denoise:11}}),{code:"E_PROXY_INTERPOLATION"});
  await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:{...window,stabilize:{intensity:101,fps:{num:24,den:1}}}}),{code:"E_PROXY_INTERPOLATION"});
  await assert.rejects(proxy.generateProxy({source:"unused",cacheDir:"unused",ffmpeg:"unused",ffprobe:"unused",interpolation:{...fractional,fps:30}}),{code:"E_PROXY_INTERPOLATION"});
  await assert.rejects(physicalVideoGpuPolicy("PROXY",async()=>JSON.stringify(["PCI\\VEN_1002&DEV_1234"]),"win32"),{code:"E_PROXY_GPU_UNSUPPORTED"});
});

test("proxy interpolado funciona em máquina sem GPU física", {timeout:120_000}, async t => {
  if(await physicalVideoGpuPolicy("PROXY")!=="cpu") return t.skip("teste de CPU exige máquina sem GPU física");
  const {ffmpeg,ffprobe}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-no-gpu-");
  const source=join(dir,"source.mp4");
  execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","testsrc2=size=256x144:rate=24:duration=2","-c:v","mpeg4","-y",source],{windowsHide:true});
  const result=await proxy.generateProxy({ffmpeg,ffprobe,source,cacheDir:join(dir,"cache"),interpolation:{start:.25,duration:1,fps:48,quality:"medium"}});
  assert.equal(result.route,"cpu");
  const stream=JSON.parse(execFileSync(ffprobe,["-v","error","-select_streams","v:0","-count_frames","-show_entries","stream=codec_name,nb_read_frames,avg_frame_rate","-of","json",result.file],{encoding:"utf8",windowsHide:true})).streams[0];
  assert.deepEqual([stream.codec_name,Number(stream.nb_read_frames),stream.avg_frame_rate],["av1",48,"48/1"]);
});

test("EDT-127: proxy interpolado recusa janela após fim do vídeo com áudio mais longo", {timeout:90000}, async t=>{
  const fixture=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1" || !fixture)return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  const {ffmpeg,ffprobe}=await resolveFfmpeg(),dir=await tempDir(t,"ff-proxy-audio-long-"),source=join(dir,"source.mp4");
  execFileSync(ffmpeg,["-v","error","-t","2","-i",fixture,"-f","lavfi","-i","sine=frequency=440:duration=4","-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-y",source],{windowsHide:true});
  const raw=JSON.parse(execFileSync(ffprobe,["-v","error","-select_streams","v:0","-show_entries","stream=duration:format=duration","-of","json",source],{encoding:"utf8",windowsHide:true})) as {streams:Array<{duration:string}>;format:{duration:string}};
  const videoDuration=Number(raw.streams[0]?.duration),containerDuration=Number(raw.format.duration);
  assert.ok(videoDuration>0 && containerDuration>videoDuration+0.5,JSON.stringify(raw));
  await assert.rejects(proxy.generateProxy({ffmpeg,ffprobe,source,cacheDir:join(dir,"cache"),interpolation:{start:videoDuration-0.2,duration:0.5,fps:30,quality:"fast"}}),{code:"E_PROXY_INTERPOLATION"});
  const valid=await proxy.generateProxy({ffmpeg,ffprobe,source,cacheDir:join(dir,"cache"),interpolation:{start:videoDuration-0.5,duration:0.5,fps:30,quality:"fast"}});
  assert.equal(valid.route,"nvidia");assert.equal(valid.cached,false);
});

test("EDT-152: proxy de denoise longo usa arquivo de filtros e publica cache limpo", {timeout:240000}, async t => {
  const source = process.env.FRANKFRAMES_DENOISE_LONG_VIDEO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !source) return t.skip("requer GPU NVIDIA e fonte de ao menos 70 segundos");
  const {ffmpeg,ffprobe} = await resolveFfmpeg(), dir = await tempDir(t,"ff-denoise-long-");
  const interpolation = {start:0,duration:70,fps:30,frameRate:{num:30,den:1},timelineRate:1.5,timelineStart:0,quality:"none" as const,denoise:1};
  const args = proxy.interpolatedProxyArgs("nvidia",source,"proxy.mp4",interpolation,{width:640,height:360},2*1024**3);
  const length = args[args.indexOf("-vf")+1]!.length; assert.ok(length > 32767);
  const started = Date.now();
  const result = await proxy.generateProxy({source,cacheDir:join(dir,"cache"),ffmpeg,ffprobe,interpolation});
  assert.equal(result.route,"nvidia"); assert.equal(result.cached,false);
  assert.deepEqual((await readdir(join(dir,"cache",result.key))).sort(),["proxy.mp4","sha256"]);
  const metadata = JSON.parse(execFileSync(ffprobe,["-v","error","-select_streams","v:0","-show_entries","stream=codec_name,avg_frame_rate,nb_frames:format=duration","-of","json",result.file],{encoding:"utf8",windowsHide:true}));
  assert.equal(metadata.streams[0].codec_name,"av1"); assert.equal(metadata.streams[0].avg_frame_rate,"30/1");
  assert.equal(Number(metadata.streams[0].nb_frames),1400);
  t.diagnostic(JSON.stringify({ filterChars:length, frames:1400, elapsedSeconds:(Date.now()-started)/1000, route:result.route }));
});
