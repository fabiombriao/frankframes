// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { renderComposition } from "../src/render.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { splitClip, trimClipStart } from "../src/edit.ts";

test("vídeo sem efeito mantém quadros após divisão e aparo na GPU", { timeout: 120000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("requer NVIDIA e CEF/Vulkan");
  const dir = await tempDir(t, "ff-edit-phase-gpu-");
  const sourceEntry = join(dir, "source.html");
  const colors = ["230,25,25", "25,230,25", "25,25,230", "230,230,25", "230,25,230", "25,230,230", "25,25,25"];
  const keys = Array.from({ length: 60 }, (_, i) => `${i * 100 / 60}%{background:rgb(${colors[i % colors.length]})}`).join("");
  await writeFile(sourceEntry, `<style>html,body{margin:0}@keyframes signal{${keys}}.signal{position:absolute;inset:0;animation:signal 2.5s steps(1,end) infinite}</style><main data-composition-id="signal" data-width="360" data-height="640" data-fps="24" data-duration="2.5"><div class="signal" data-clip-id="signal" data-duration="2.5"></div></main>`);
  const sourceRender = await renderComposition({ entry: sourceEntry, outPath: join(dir, "source.mp4"), gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "draft", workers: 1, loudness: false });
  assert.equal(sourceRender.videoRoute, "cef-vulkan");
  const original = `<html><head><style>html,body{margin:0}main{position:relative;width:360px;height:640px}</style></head><body><main data-composition-id="c" data-width="360" data-height="640" data-fps="30000/1001" data-duration="1"><video data-clip-id="v" src="source.mp4" data-start="0" data-offset="0.137" data-duration="1" data-playback-rate="1.5" data-has-audio="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body></html>`;
  const render = async (name: string, html: string, range?: {startFrame:number;endFrame:number}) => {
    const entry = join(dir, `${name}.html`), outPath = join(dir, `${name}.mp4`);
    await writeFile(entry, html);
    const result = await renderComposition({ entry, outPath, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "draft", workers: 1, loudness: false, ...(range ? { frameRange: range } : {}) });
    assert.equal(result.videoRoute, "cef-vulkan");
    return outPath;
  };
  const master = await render("master", original);
  const split = await render("split", splitClip(original, { clipId: "v", at: 0.5, newId: "v2" }));
  const trimmed = await render("trimmed", trimClipStart(original, { clipId: "v", start: 0.5 }), { startFrame: 15, endFrame: 30 });
  const { ffmpeg } = await resolveFfmpeg();
  const trace = (file: string, frames: number) => {
    const bytes = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-hwaccel", "vulkan", "-hwaccel_device", "vk", "-hwaccel_output_format", "vulkan", "-i", file, "-vf", "scale_vulkan=w=2:h=2,hwdownload,format=nv12", "-frames:v", String(frames), "-f", "rawvideo", "pipe:1"], { maxBuffer: 1024, windowsHide: true });
    assert.equal(bytes.length, frames * 6);
    return Array.from({ length: frames }, (_, i) => bytes[i * 6]!);
  };
  const a = trace(master, 30), b = trace(split, 30), c = trace(trimmed, 15);
  assert.ok(new Set(a).size > 4, "a fonte precisa mudar entre quadros");
  assert.ok(a.every((value, i) => Math.abs(value - b[i]!) < 8), `divisão mudou quadros: ${JSON.stringify({a,b})}`);
  assert.ok(c.every((value, i) => Math.abs(value - a[i + 15]!) < 8), `aparo mudou quadros: ${JSON.stringify({a,c})}`);
  // Corte alinhado à timeline de 30 fps, mas não à fonte de 24 fps.
  const mismatch = original.replace('data-fps="30000/1001"', 'data-fps="30"').replace('data-playback-rate="1.5"', 'data-playback-rate="1"');
  const cut = 1 / 30;
  const mismatchMaster = await render("mismatch-master", mismatch);
  const mismatchSplit = await render("mismatch-split", splitClip(mismatch, { clipId:"v", at:cut, newId:"v2" }));
  const mismatchTrim = await render("mismatch-trim", trimClipStart(mismatch, { clipId:"v", start:cut }), {startFrame:1,endFrame:30});
  const x=trace(mismatchMaster,30), y=trace(mismatchSplit,30), z=trace(mismatchTrim,29);
  assert.ok(x.every((value,i)=>Math.abs(value-y[i]!)<8),`divisão com FPS diferentes: ${JSON.stringify({x,y})}`);
  assert.ok(z.every((value,i)=>Math.abs(value-x[i+1]!)<8),`aparo com FPS diferentes: ${JSON.stringify({x,z})}`);
  const late=mismatch.replace('data-start="0" data-offset="0.137" data-duration="1"', 'data-start="0.033333333333" data-offset="0.5" data-duration="0.966666666667"');
  const lateMaster=await render("late-master",late,{startFrame:1,endFrame:30});
  const extended=await render("extended",trimClipStart(late,{clipId:"v",start:0}));
  const p=trace(lateMaster,29),q=trace(extended,30);
  assert.ok(p.every((value,i)=>Math.abs(value-q[i+1]!)<8),`extensão com FPS diferentes: ${JSON.stringify({p,q})}`);
  t.diagnostic(`Quadros avaliados por luma reduzida; 1338 bytes transferidos à RAM para comparação.`);
});
