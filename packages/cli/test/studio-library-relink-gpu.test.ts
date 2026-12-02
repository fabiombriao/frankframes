// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { resolveFfmpeg } from "@frankframes/producer";
import { compareA001Quality } from "../../../scripts/bench/a001-quality.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import type { ExportJob } from "../src/studio-export.ts";
import { startStudio } from "../src/studio-server.ts";

test("EDT-126: relink verifica duração do áudio embutido sem rejeitar vídeo silencioso", {timeout:60000}, async t=>{
  const video=process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if(process.env.FRANKFRAMES_GPU_ACCEPTANCE!=="1"||!video) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE e FRANKFRAMES_GPU_TEST_VIDEO");
  await withTempDir("ff-relink-embedded-audio-",async dir=>{
    const pair=await resolveFfmpeg(),entry=join(dir,"index.html"),assets=join(dir,"assets"); await mkdir(assets);
    for(const [name,length] of [["curto.mp4",1],["completo.mp4",3]] as const) {
      execFileSync(pair.ffmpeg,["-v","error","-t","3","-i",video,"-f","lavfi","-i",`sine=frequency=440:duration=${length}`,"-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-y",join(assets,name)],{windowsHide:true});
    }
    execFileSync(pair.ffmpeg,["-v","error","-t","3","-i",video,"-map","0:v:0","-c:v","copy","-an","-y",join(assets,"silencioso.mp4")],{windowsHide:true});
    const source='<main data-composition-id="c" data-duration="3"><video data-clip-id="v" src="assets/antigo.mp4" data-start="0" data-duration="2"></video></main>'; await writeFile(entry,source);
    const studio=await startStudio({entry,rememberProject:false});
    const post=async(src:string)=>{
      const revision=((await (await fetch(new URL('/api/composition',studio.url))).json()) as {revision:string}).revision;
      const response=await fetch(new URL('/api/library/relink',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({clipId:'v',src,revision})});
      return {status:response.status,json:await response.json() as {code?:string}};
    };
    const undo=()=>fetch(new URL('/api/undo',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    try {
      const short=await post('assets/curto.mp4'); assert.equal(short.json.code,'E_MEDIA_TOO_SHORT'); assert.equal(await readFile(entry,'utf8'),source);
      const full=await post('assets/completo.mp4'); assert.equal(full.status,200,JSON.stringify(full.json)); assert.equal((await undo()).status,200);
      const silent=await post('assets/silencioso.mp4'); assert.equal(silent.status,200,JSON.stringify(silent.json)); assert.equal((await undo()).status,200);
      const disabled=source.replace('data-duration="2"','data-duration="2" data-has-audio="false"'); await writeFile(entry,disabled);
      const ignored=await post('assets/curto.mp4'); assert.equal(ignored.status,200,JSON.stringify(ignored.json));
    } finally {await studio.close();}
  });
});

test("EDT-126: relink de B-roll movido preserva os quadros nas duas bordas e o áudio vinculado", { timeout: 120000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("ative FRANKFRAMES_GPU_ACCEPTANCE=1");
  await withTempDir("ff-library-video-relink-", async dir => {
    const pair = await resolveFfmpeg();
    const { ffmpeg } = pair;
    const entry = join(dir, "index.html");
    const src = "assets/B-roll.mp4";
    const moved = "assets/Câmera/Plano de apoio.mp4";
    await mkdir(join(dir, "assets", "Câmera"), { recursive: true });
    for (const [name, pattern] of [["principal", "color=c=blue:s=640x360:r=30:d=1"], ["B-roll", "testsrc2=s=640x360:r=30:d=0.6"],
      ["curto", "testsrc2=s=640x360:r=30:d=0.55"]] as const) {
      execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-xerror", "-init_hw_device", "cuda=source", "-filter_hw_device", "source",
        "-f", "lavfi", "-i", pattern, "-vf", "format=nv12,hwupload", "-c:v", "av1_nvenc", "-n", join(dir, "assets", name + ".mp4")],
      { windowsHide: true });
    }
    execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
      "-c:a", "pcm_s16le", "-n", join(dir, "assets", "voz.wav")], { windowsHide: true });
    const style = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover";
    const html = `<!doctype html><html><body style="margin:0">
      <main data-composition-id="corte" data-width="640" data-height="360" data-fps="30" data-duration="0.8" data-audio-normalization="false">
        <video data-clip-id="inicio" data-start="0" data-duration="0.2" src="assets/principal.mp4" data-has-audio="false" style="${style}"></video>
        <video data-clip-id="apoio" data-start="0.2" data-duration="0.4" data-offset="0.2" src="${src}" data-ff-link-group="grupo" data-has-audio="false" style="${style}"></video>
        <video data-clip-id="fim" data-start="0.6" data-duration="0.2" data-offset="0.4" src="assets/principal.mp4" data-has-audio="false" style="${style}"></video>
        <audio data-clip-id="voz" data-start="0.2" data-duration="0.4" data-offset="0.1" src="assets/voz.wav" data-ff-link-group="grupo"></audio>
      </main></body></html>`;
    await writeFile(entry, html);
    const originalHash = createHash("sha256").update(await readFile(join(dir, src))).digest("hex");
    const studio = await startStudio({ entry, rememberProject: false });
    const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const exportMaster = async (name: string) => {
      const output = join(dir, name);
      const response = await post("/api/export", { output, preset: "draft", vram: true, strictVram: true });
      assert.equal(response.status, 202, await response.text());
      const deadline = Date.now() + 45000;
      for (;;) {
        const { job } = await (await fetch(new URL("/api/export", studio.url))).json() as { job: ExportJob };
        if (job.status === "done") {
          assert.deepEqual([job.result?.videoRoute, job.result?.frames, job.result?.hasAudio], ["cef-vulkan", 24, true]);
          return output;
        }
        assert.ok(Date.now() < deadline && (job.status === "running" || job.status === "queued"), JSON.stringify(job));
        await delay(100);
      }
    };
    try {
      const reference = await exportMaster("anterior.mp4");
      await rename(join(dir, src), join(dir, moved));
      const items = await (await fetch(new URL("/api/library", studio.url))).json() as Array<{ src: string; available: boolean }>;
      assert.ok(items.some(item => item.src === src && !item.available));
      assert.ok(items.some(item => item.src === moved && item.available));
      const { revision } = await (await fetch(new URL("/api/composition", studio.url))).json() as { revision: string };
      const tooShort = await post("/api/library/relink", { clipId: "apoio", src: "assets/curto.mp4", revision });
      assert.equal(tooShort.status, 400);
      assert.equal((await tooShort.json() as { code: string }).code, "E_MEDIA_TOO_SHORT");
      assert.equal(await readFile(entry, "utf8"), html);
      const relinked = await post("/api/library/relink", { clipId: "apoio", src: moved, revision });
      assert.equal(relinked.status, 200, await relinked.text());
      assert.equal(await readFile(entry, "utf8"), html.replace(src, moved));
      assert.equal(createHash("sha256").update(await readFile(join(dir, moved))).digest("hex"), originalHash);
      const candidate = await exportMaster("religado.mp4");
      const comparison = await compareA001Quality({ candidate, comparison: reference, sceneStarts: [0, 6, 18] }, pair);
      assert.equal(comparison.frames, 24);
      assert.equal(comparison.audio?.samePackets, true);
      assert.deepEqual(comparison.scenes.map(scene => [scene.startFrame, scene.endFrame, scene.minimumFrameDb]), [
        [0, 6, "inf"], [6, 18, "inf"], [18, 24, "inf"],
      ]);
    } finally { await studio.close(); }
  });
});
