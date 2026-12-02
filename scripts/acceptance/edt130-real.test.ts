import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { resolveChrome } from '@frankframes/engine';
import { resolveFfmpeg, readCaptionFile } from '@frankframes/producer';
import { startStudio } from '../../packages/cli/src/studio-server.ts';

for (const [orientation, width, height] of [['vertical', 360, 640], ['horizontal', 640, 360]] as const) test(`EDT-130 aceite real CUDA e CEF (${orientation})`, { timeout: 600_000 }, async t => {
  const { FF_TEST_PYTHON, FF_TEST_MODEL, FF_TEST_CUDA_PATHS, FF_TEST_AUDIO } = process.env;
  if (!FF_TEST_PYTHON || !FF_TEST_MODEL || !FF_TEST_CUDA_PATHS || !FF_TEST_AUDIO) return t.skip('configure FF_TEST_PYTHON, FF_TEST_MODEL, FF_TEST_CUDA_PATHS e FF_TEST_AUDIO');
  const dir = await mkdtemp(join(tmpdir(), 'ff-edt130-private-'));
  console.log(`Artefatos privados: ${dir}`);
  await copyFile(FF_TEST_AUDIO, join(dir, 'source.mp4'));
  const entry = join(dir, 'index.html');
  await writeFile(entry, `<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style><main id="stage" data-composition-id="accept" data-width="${width}" data-height="${height}" data-fps="30" data-duration="3"><video data-clip-id="v" data-start="0" data-duration="3" data-offset="1" data-playback-rate="1.5" data-has-audio="true" src="source.mp4"></video></main>`);
  process.env.FRANKFRAMES_FASTER_WHISPER_PYTHON = FF_TEST_PYTHON;
  process.env.FRANKFRAMES_FASTER_WHISPER_MODEL = FF_TEST_MODEL;
  process.env.FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS = FF_TEST_CUDA_PATHS;
  const studio = await startStudio({ entry });
  try {
    const post = (path: string, body: object) => fetch(new URL(path, studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const response = await post('api/transcribe', { clipId: 'v', provider: 'faster-whisper', language: 'pt' });
    assert.equal(response.status, 200, 'transcrição CUDA falhou');
    const result = await response.json() as any;
    const expected = result.words.filter((w: any) => w.end > 1 && w.start < 5.5);
    assert.ok(expected.length > 0, 'trecho sem palavras');
    const applied = await post('api/transcribe/apply', { clipId: 'v', token: result.token, revision: result.revision, style: 'karaoke' });
    assert.equal(applied.status, 200, 'aplicação falhou');
    const appliedResult = await applied.json() as any;
    const captions = readCaptionFile(await readFile(join(dir, appliedResult.src), 'utf8'));
    const words = captions.cues.flatMap(c => c.words ?? []);
    assert.equal(words.length, expected.length);
    for (let i = 0; i < words.length; i++) {
      assert.ok(words[i]!.word === expected[i].word, 'texto de palavra divergente');
      assert.ok(Math.abs(words[i]!.start - Math.max(0, (expected[i].start - 1) / 1.5)) <= 0.002);
      assert.ok(Math.abs(words[i]!.end - Math.min(3, (expected[i].end - 1) / 1.5)) <= 0.002);
    }
    console.log(`Palavras temporizadas verificadas: ${words.length}`);
    const started = await post('api/export', { preset: 'high', output: 'export.mp4', overwrite: true, vram: true, strictVram: true });
    assert.equal(started.status, 202, 'exportação não iniciou');
    let job: any;
    do { await new Promise(r => setTimeout(r, 1000)); job = ((await (await fetch(new URL('api/export', studio.url))).json()) as any).job; } while (job?.status === 'running');
    assert.equal(job?.status, 'done', `exportação falhou: ${JSON.stringify(job)}`);
    assert.equal(job.result.videoRoute, 'cef-vulkan');
    assert.equal(job.result.hasAudio, true);
    console.log('Exportação cef-vulkan estrita com áudio concluída');
    const chrome = await resolveChrome();
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox', '--enable-gpu'], defaultViewport: { width, height } });
    try {
      const session = await browser.target().createCDPSession();
      try {
        const info = await session.send('SystemInfo.getInfo');
        const status = info.gpu.featureStatus as Record<string, string>;
        assert.ok(info.gpu.devices.some(device => device.vendorId === 0x10de), 'Chrome não identificou GPU NVIDIA');
        assert.equal(status.gpu_compositing, 'enabled');
        assert.equal(status.video_decode, 'enabled');
      } finally { await session.detach(); }
      const page = await browser.newPage(); await page.goto(new URL('preview', studio.url).href); await page.waitForSelector('[data-ff-scrub]');
      await page.$eval('[data-ff-ui]', el => { (el as HTMLElement).style.display = 'none'; });
      const ff = await resolveFfmpeg();
      const frames = [...new Set(words.slice(0, 3).map(w => Math.min(89, Math.max(0, Math.floor((w.start + w.end) * 15)))))];
      for (const frame of frames) {
        await page.evaluate(async n => {
          const ff = (window as any).__ff;
          ff.stopLive();
          await ff.seek(n * 1000 / 30);
          await ff.settle();
        }, frame);
        const boxes = await page.$$eval('.caption', elements => elements.flatMap(element => {
          const style = getComputedStyle(element), rect = element.getBoundingClientRect();
          return style.visibility === 'visible' && style.display !== 'none' && rect.width > 0 && rect.height > 0
            ? [{ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }] : [];
        }));
        assert.ok(boxes.length > 0, `legenda ausente no quadro ${frame}`);
        assert.ok(boxes.every(box => box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height), `legenda fora do quadro ${frame}: ${JSON.stringify(boxes)}`);
        await (await page.$('#stage'))!.screenshot({ path: join(dir, `preview-${frame}.png`) });
        const cmp = spawnSync(ff.ffmpeg, ['-hide_banner', '-i', join(dir, `preview-${frame}.png`), '-i', join(dir, 'export.mp4'), '-filter_complex', `[1:v]select=eq(n\\,${frame}),setpts=PTS-STARTPTS[v];[0:v][v]psnr`, '-frames:v', '1', '-f', 'null', '-'], { encoding: 'utf8' });
        assert.equal(cmp.status, 0, 'comparação de quadros falhou');
        const match = /average:(inf|[0-9.]+)/.exec(cmp.stderr); assert.ok(match, 'PSNR ausente');
        const psnr = match[1] === 'inf' ? Infinity : Number(match[1]);
        console.log(`Quadro ${frame}: PSNR ${match[1]} dB`);
        assert.ok(psnr >= 35, `fidelidade insuficiente no quadro ${frame}: ${psnr} dB < 35 dB`);
      }
      const probe = execFileSync(ff.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', join(dir, 'export.mp4')], { encoding: 'utf8' });
      const streams = JSON.parse(probe).streams; assert.ok(streams.some((s: any) => s.codec_type === 'audio' && Math.abs(Number(s.duration) - 3) < 0.2));
    } finally { await browser.close(); }
  } finally { await studio.close(); }
});
