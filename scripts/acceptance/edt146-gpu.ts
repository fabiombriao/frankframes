import { mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveFfmpeg } from '@frankframes/producer';
import { startStudio } from '../../packages/cli/src/studio-server.ts';
const dir=await mkdtemp(join(tmpdir(), 'ff-edt146-acceptance-')), {ffmpeg,ffprobe}=await resolveFfmpeg();
console.log('Artefatos do aceite:', dir);
const run=(args: string[])=>execFileSync(ffmpeg,args,{encoding:'utf8',maxBuffer:20_000_000});
run(['-v','error','-f','lavfi','-i','testsrc2=size=256x256:rate=12:duration=2','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=2','-c:v','libopenh264','-c:a','aac','-y',dir+'/source.mp4']);
await writeFile(dir+'/index.html',`<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.box{position:absolute;top:30px;left:20px;width:50px;height:50px;background:red;animation:move 2s linear both}@keyframes move{to{transform:translateX(150px)}}</style><main data-composition-id="accept" data-width="256" data-height="256" data-fps="12" data-duration="2"><video src="source.mp4" data-duration="2" data-has-audio="true"></video><div class="box"></div></main>`);
const server=await startStudio({entry:dir+'/index.html'});
try {for (const [name,range] of [['master',undefined],['cut',{startFrame:6,endFrame:18}]]) {
 const response=await fetch(server.url+'api/export',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({preset:'high',output:name+'.mp4',overwrite:true,vram:true,strictVram:true,...(range?{frameRange:range}:{})})}); console.log(name,'start',response.status,await response.text());
 let job; do {await new Promise(r=>setTimeout(r,1000)); job=(await (await fetch(server.url+'api/export')).json()).job;} while(job?.status==='running'); console.log(name,JSON.stringify(job)); if(job?.status!=='done'||job.result.videoRoute!=='cef-vulkan'||!job.result.hasAudio) throw Error('export failed');
 }
} finally {await server.close()}
console.log('probe',execFileSync(ffprobe,['-v','error','-show_entries','stream=codec_type,codec_name,nb_frames,duration','-of','json',dir+'/cut.mp4'],{encoding:'utf8'}));
for (const [master,cut] of [[6,0],[17,11]]) {
  const result=spawnSync(ffmpeg,['-hide_banner','-i',dir+'/master.mp4','-i',dir+'/cut.mp4','-filter_complex',`[0:v]select=eq(n\\,${master}),setpts=PTS-STARTPTS[a];[1:v]select=eq(n\\,${cut}),setpts=PTS-STARTPTS[b];[a][b]psnr`,'-frames:v','1','-f','null','-'],{encoding:'utf8'});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Comparação de quadros falhou: ${result.stderr}`);
  const match=/average:(inf|[0-9.]+)/.exec(result.stderr);
  const psnr=match?.[1] === 'inf' ? Infinity : Number(match?.[1]);
  if (Number.isNaN(psnr) || psnr < 35) throw new Error(`Quadro ${master} divergente: PSNR ${match?.[1] ?? 'ausente'}`);
  console.log(`Quadro ${master} → ${cut}: PSNR ${psnr} dB`);
}

