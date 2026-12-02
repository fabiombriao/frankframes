// Aceite GPU opt-in: $env:FRANKFRAMES_IPHONE_MASTER = 'C:\caminho\master-av1.mp4'
// Execute: node --test packages/cli/test/studio-iphone-acceptance.test.ts
// O master deve conter vídeo AV1 e áudio; requer NVIDIA e FFmpeg LGPL com CUDA/NVENC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { assertDistributionSafe, detectFfmpeg } from "@frankframes/encode";
import { resolveFfmpeg } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);
async function hash(file: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk as Buffer);
  return digest.digest("hex");
}
type Stream = { codec_type: string; codec_name: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string };
async function streams(ffprobe: string, file: string): Promise<Stream[]> {
  const { stdout } = await run(ffprobe, ["-v", "error", "-nofind_stream_info", "-show_entries", "stream=codec_type,codec_name,width,height,avg_frame_rate,duration", "-of", "json", file], { windowsHide: true });
  return (JSON.parse(stdout) as { streams: Stream[] }).streams;
}

async function verifyStudioReview(master: string, expected?: { width: number; height: number; avg_frame_rate: string }) {
  const pair = await resolveFfmpeg();
  assertDistributionSafe(await detectFfmpeg(pair.ffmpeg));
  const inputStreams = await streams(pair.ffprobe, master);
  assert.ok(inputStreams.some(s => s.codec_type === "video" && s.codec_name === "av1"), "master deve ser AV1");
  assert.ok(inputStreams.some(s => s.codec_type === "audio"), "master deve ter áudio para verificar AAC");
  const before = await hash(master);
  const chrome = await resolveChrome();
  await withTempDir("ff-iphone-acceptance-", async dir => {
    const entry = join(dir, "index.html"), output = join(dir, "revisao.mp4");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio = await startStudio({ entry });
    try {
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        await page.goto(studio.url);
        await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
        await page.click('#exportButton');
        await page.select('#exportKind', 'review');
        assert.match(await page.$eval('#reviewFields', e => e.textContent || ''), /patentes/i);
        await page.type('#reviewInput', master);
        await page.$eval('#exportOutput', (e, value) => { (e as HTMLInputElement).value = value; }, output);
        await page.click('#reviewConsent');
        const response = page.waitForResponse(r => r.url().endsWith('/api/export/iphone-review') && r.request().method() === 'POST');
        await page.click('#exportStart');
        assert.equal((await response).status(), 202);
        await page.waitForFunction(() => /Exportado:|O export falhou|limpeza falhou|Export cancelado/.test(document.querySelector('#exportMessage')?.textContent || ''), { timeout: 840_000 });
        const message = await page.$eval('#exportMessage', e => e.textContent || '');
        const diagnostics = await page.$eval('#exportDiagnostics', e => e.textContent || '');
        assert.match(message, /Exportado:/, diagnostics);
        assert.ok(message.includes(output), message);
        assert.match(message, /CUDA.*NVENC/, "resultado deve informar a rota solicitada para revisão");
        const outputStreams = await streams(pair.ffprobe, output);
        const video = outputStreams.find(s => s.codec_type === 'video');
        assert.equal(video?.codec_name, 'h264');
        assert.ok(outputStreams.some(s => s.codec_type === 'audio' && s.codec_name === 'aac'));
        if (expected) {
          assert.deepEqual({ width: video.width, height: video.height, avg_frame_rate: video.avg_frame_rate }, expected);
          assert.ok(Math.abs(Number(video.duration) - 0.6) < 0.034);
        }
        const bytes = await readFile(output);
        const moov = bytes.indexOf('moov'), mdat = bytes.indexOf('mdat');
        assert.ok(moov > 0 && mdat > moov, 'metadados antes do vídeo para início rápido');
        await run(pair.ffmpeg, ['-v', 'error', '-xerror', '-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-nofind_stream_info',
          '-ss', String(Math.max(0, Number(video.duration) - 0.2)), '-i', output, '-map', '0:v:0', '-frames:v', '1',
          '-vf', 'scale_cuda=w=64:h=64:format=nv12,hwdownload,format=nv12', '-c:v', 'rawvideo', '-f', 'rawvideo', join(dir, 'seek.nv12')], { windowsHide: true });
        assert.equal((await readFile(join(dir, 'seek.nv12'))).length, 64 * 64 * 3 / 2);
      } finally { await browser.close(); }
    } finally {
      await studio.close();
      assert.equal(await hash(master), before, 'master deve permanecer intacto');
    }
  });
}

const opts = { timeout: 900_000, skip: !process.env.FRANKFRAMES_IPHONE_MASTER && "defina FRANKFRAMES_IPHONE_MASTER para executar o aceite GPU" };
test("EDT-147: CLI gera revisão H.264 com áudio e busca CUDA", opts, async () => {
  const master = resolve(process.env.FRANKFRAMES_IPHONE_MASTER!);
  const before = await hash(master), pair = await resolveFfmpeg();
  await withTempDir('ff-iphone-cli-acceptance-', async dir => {
    const output = join(dir, 'revisao.mp4');
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    await run(process.execPath, [cli, 'iphone-review', master, '-o', output, '--allow-h264'], { windowsHide: true, timeout: 120000 });
    const result = await streams(pair.ffprobe, output), video = result.find(s => s.codec_type === 'video');
    assert.equal(video?.codec_name, 'h264');
    assert.ok(result.some(s => s.codec_type === 'audio' && s.codec_name === 'aac'));
    const bytes = await readFile(output);
    assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('mdat') > bytes.indexOf('moov'));
    await run(pair.ffmpeg, ['-v','error','-xerror','-hwaccel','cuda','-hwaccel_output_format','cuda','-nofind_stream_info',
      '-ss',String(Math.max(0,Number(video.duration)-0.2)),'-i',output,'-map','0:v:0','-frames:v','1',
      '-vf','scale_cuda=w=64:h=64:format=nv12,hwdownload,format=nv12','-c:v','rawvideo','-f','rawvideo',join(dir,'seek.nv12')], {windowsHide:true});
    assert.equal((await readFile(join(dir,'seek.nv12'))).length,64*64*3/2);
  });
  assert.equal(await hash(master), before);
});
test("aceite opt-in: revisão iPhone de um master real pelo Studio", opts, async () => {
  await verifyStudioReview(resolve(process.env.FRANKFRAMES_IPHONE_MASTER!));
});

test("aceite opt-in: Studio adapta master 1440×2560 a 60 fps para revisão iPhone", opts, async () => {
  const { ffmpeg } = await resolveFfmpeg();
  await withTempDir('ff-iphone-large-master-', async dir => {
    const master = join(dir, 'master.mp4');
    await run(ffmpeg, ['-v', 'error', '-xerror', '-init_hw_device', 'cuda=ffgpu', '-filter_hw_device', 'ffgpu',
      '-f', 'lavfi', '-i', 'color=c=0x252441:s=1440x2560:r=60:d=0.6', '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=0.6',
      '-vf', 'format=nv12,hwupload', '-c:v', 'av1_nvenc', '-c:a', 'aac', '-shortest', master], { windowsHide: true });
    await verifyStudioReview(master, { width: 1080, height: 1920, avg_frame_rate: '30/1' });
  });
});
