import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../test-support/temp.ts';
import { resolveFfmpeg } from '../../packages/producer/src/ffmpeg.ts';
import { renderComposition } from '../../packages/producer/src/render.ts';
import { rgbVulkan, vulkanDecodeArgs, vulkanDeviceArgs } from '../../packages/producer/src/layered-vram.ts';
import { compareA001Quality } from '../bench/a001-quality.ts';

const run = promisify(execFile);
test('CEF/Vulkan mantém o cursor translúcido e o fundo animado com confirmação de paint pelo marcador', { timeout: 120_000 }, async t => {
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, 'ff-cursor-gpu-');
  await run(ffmpeg, ['-v', 'error', ...vulkanDeviceArgs, '-f', 'lavfi', '-i', 'testsrc2=size=256x256:rate=12:duration=1',
    '-vf', 'format=nv12,hwupload', '-c:v', 'av1_vulkan', join(dir, 'source.mp4')]);
  const entry = join(dir, 'index.html');
  await writeFile(entry, `<!doctype html><style>
    html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
    .cursor{position:absolute;left:24px;top:24px;width:24px;height:24px;background:rgb(255 0 255 / 0.85);animation:move 1s steps(1,end) both}
    @keyframes move{0%{transform:translateX(0)} 25%{transform:translateX(64px)} 50%{transform:translateX(128px)} 75%{transform:translateX(192px)}}
    </style><main data-composition-id="cursor" data-width="256" data-height="256" data-fps="12" data-duration="1">
    <video src="source.mp4" data-duration="1" data-has-audio="false"></video><div class="cursor"></div></main>`);
  const render = async (settleFrames: number, scripted = false) => {
    const outPath = join(dir, scripted ? 'scripted.mp4' : `settle-${settleFrames}.mp4`);
    const previous = [process.env.FRANKFRAMES_CEF_PROFILE, process.env.FRANKFRAMES_CEF_SETTLE_FRAMES];
    process.env.FRANKFRAMES_CEF_PROFILE = '1';
    process.env.FRANKFRAMES_CEF_SETTLE_FRAMES = String(settleFrames);
    const progress: string[] = [];
    try {
      const result = await renderComposition({ entry, outPath, ffmpeg, ffprobe, vram: true, strictVram: true, gpu: 'hardware',
        workers: 1, preset: 'high', onProgress: (_stage, _percent, message) => { if (message) progress.push(message); } });
      assert.equal(result.videoRoute, 'cef-vulkan');
      assert.equal(result.frames, 12);
      assert.match(progress.join('\n'), /12 frames, \d+ texturas, 0 software/);
      assert.match(progress.join('\n'), /perfil-cef phase=scan seeks=12 copies=0 stale=0 marker_bytes=0/);
      const profile = /perfil-cef phase=encode seeks=12 copies=(\d+) stale=\d+ marker_bytes=(\d+).* settle_ms=([\d.]+)/.exec(progress.join('\n'));
      assert.ok(profile, progress.join('\n'));
      assert.equal(Number(profile[2]), 8 * Number(profile[1]));
      assert.equal(Number(profile[3]) < 10, settleFrames === 0 && !scripted, profile[0]);
      t.diagnostic(profile[0]);
      return outPath;
    } finally {
      for (const [index, key] of ['FRANKFRAMES_CEF_PROFILE', 'FRANKFRAMES_CEF_SETTLE_FRAMES'].entries()) {
        if (previous[index] === undefined) delete process.env[key];
        else process.env[key] = previous[index];
      }
    }
  };
  const baseline = await render(2), singleFrame = await render(1), outPath = await render(0);
  for (const candidate of [singleFrame, outPath]) {
    const comparison = await compareA001Quality({ candidate, comparison: baseline, sceneStarts: [0, 3, 6, 9] }, { ffmpeg, ffprobe });
    assert.equal(comparison.psnrDb, 'inf', JSON.stringify(comparison));
  }

  // O shader amostra os quatro alvos do cursor e a região inferior em uma faixa de 8×2.
  const shader = `//!HOOK MAIN
//!BIND HOOKED
//!WIDTH 8
//!HEIGHT 2
vec4 hook() {
    int col = int(gl_FragCoord.x);
    vec2 point = col < 4 ? vec2(36 + 64*col, 36) : vec2(33 + 44*(col - 4), 142 + 24*int(gl_FragCoord.y));
    return HOOKED_tex((point + 0.5) * HOOKED_pt);
}
`;
  const pixels = (await run(ffmpeg, ['-v', 'error', '-xerror', ...vulkanDeviceArgs, ...vulkanDecodeArgs,
    '-nofind_stream_info', '-i', outPath, '-map', '0:v:0', '-an', '-vf',
    `libplacebo=w=8:h=2:${rgbVulkan}:custom_shader_bin=${Buffer.from(shader).toString('hex')},hwdownload,format=rgba`,
    '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 4096 })).stdout;
  const frameBytes = 8 * 2 * 4;
  assert.equal(pixels.length, 12 * frameBytes);
  const background = [4, 5, 6, 7, 12, 13, 14, 15];
  const verify = (data: Buffer) => {
    const color = (frame: number, point: number) => {
      const start = frame * frameBytes + point * 4;
      return [...data.subarray(start, start + 3)];
    };
    for (let frame = 0; frame < 12; frame++) {
      for (let point = 0; point < 4; point++) {
        const [r, g, b] = color(frame, point);
        const magenta = r! > 180 && b! > 180 && g! < 90;
        assert.equal(magenta, point === Math.floor(frame / 3), `quadro ${frame}, posição ${point}: ${r},${g},${b}`);
      }
    }
    let change = 0;
    for (const point of background) {
      const first = color(0, point), last = color(11, point);
      change += first.reduce((sum, value, channel) => sum + Math.abs(value - last[channel]!), 0);
    }
    assert.ok(change > 20, `vídeo de fundo deve evoluir: ${change}`);
    return change;
  };
  t.diagnostic(`diferença de fundo entre quadros 0 e 11: ${verify(pixels)}`);
  const frozen = Buffer.from(pixels);
  pixels.copy(frozen, 3 * frameBytes, 2 * frameBytes, 3 * frameBytes);
  assert.throws(() => verify(frozen), /quadro 3/);
  const frozenBackground = Buffer.from(pixels);
  for (const point of background) {
    const start = point * 4;
    pixels.copy(frozenBackground, 11 * frameBytes + start, start, start + 4);
  }
  assert.throws(() => verify(frozenBackground), /vídeo de fundo deve evoluir/);
  await appendFile(entry, '<script>window.testScriptLoaded=true;</script>');
  await render(0, true);
});
