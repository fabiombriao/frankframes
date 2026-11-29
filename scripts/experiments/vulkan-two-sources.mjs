// Experimento isolado: execute com FFMPEG_PATH apontando para um FFmpeg com Vulkan e NVENC.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { experimentalVideoFrameGraph, planExperimentalVideoBlend } from '../../packages/producer/src/video-blend-plan.ts';
import { experimentalOpaqueVideoBlend } from '../../packages/producer/src/video-opacity-shader.ts';

const ff = resolve(process.env.FFMPEG_PATH || 'vendor/ffmpeg/bin/ffmpeg.exe');
const dir = mkdtempSync(join(tmpdir(), 'ff-vulkan-blend-'));
function run(args) {
  const result = spawnSync(ff, ['-hide_banner', '-y', ...args], { cwd: dir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stderr;
}
try {
  const producerBlend = process.argv.includes('--producer-blend');
  const opacity = process.argv.includes('--negative-alpha') ? 1 : 0.5;
  const delay = process.argv.includes('--negative-delay') ? '0' : '0.5';
  const blend = experimentalOpaqueVideoBlend(true, opacity);
  writeFileSync(join(dir, 'opacity.hook'), producerBlend ? blend.shader : '//!HOOK MAIN\n//!BIND HOOKED\nvec4 hook() { vec4 c = HOOKED_tex(HOOKED_pos); return vec4(c.rgb, 0.5); }\n');
  for (const [file, source] of [['a', 'testsrc2=size=256x256:rate=4:duration=2'], ['b', 'testsrc2=size=256x256:rate=4:duration=2,hue=h=90']]) {
    run(['-loglevel', 'error', '-f', 'lavfi', '-i', source, '-c:v', 'h264_nvenc', '-bf', '0', `${file}.mp4`]);
  }
  const decode = ['-hwaccel', 'vulkan', '-hwaccel_device', 'ffgpu', '-hwaccel_output_format', 'vulkan'];
  const graph = producerBlend
    ? `[0:v]null[base];[1:v]setpts=PTS+${delay}/TB[top];` + blend.graph + ';[out]libplacebo=format=nv12:colorspace=bt709:range=tv:disable_linear=1,format=vulkan[v]'
    : '[1:v]setpts=PTS+0.5/TB,libplacebo=format=rgba:custom_shader_path=opacity.hook:disable_linear=1,format=vulkan[b];[0:v][b]libplacebo=inputs=2:w=256:h=256:format=nv12:disable_linear=1,format=vulkan[v]';
  const log = run(['-loglevel', 'verbose', '-init_hw_device', 'vulkan=ffgpu:NVIDIA', '-filter_hw_device', 'ffgpu', ...decode, '-i', 'a.mp4', ...decode, '-i', 'b.mp4', '-filter_complex', graph, '-map', '[v]', '-frames:v', '8', '-c:v', 'av1_vulkan', '-bf', '0', 'result.mp4']);
  assert.doesNotMatch(log, /hwdownload|hwupload|auto_scale/i);
  console.log(log.split(/\r?\n/).filter(line => /Stream #| -> |fmt:|vulkan.*frame/i.test(line)).join('\n'));
  assert.equal((log.match(/graph 0 input from stream [01]:0[^\n]*pixfmt:vulkan/g) || []).length, 2);
  assert.match(log, /Using input frames context \(format vulkan\) with av1_vulkan encoder/i);
  for (const name of ['a', 'b', 'result']) {
    const verifyLog = run(['-loglevel', 'verbose', '-init_hw_device', 'vulkan=ffgpu:NVIDIA', '-filter_hw_device', 'ffgpu', ...decode, '-i', `${name}.mp4`, '-vf', 'libplacebo=w=64:h=64:format=rgba,hwdownload,format=rgba', '-frames:v', '8', '-pix_fmt', 'rgb24', '-f', 'rawvideo', `${name}.rgb`]);
    console.log(verifyLog.split(/\r?\n/).filter(line => /graph -?\d+ input|Reinit context.*pix_fmt: vulkan|Video: rawvideo/i.test(line)).join('\n'));
    assert.match(verifyLog, /graph -?\d+ input from stream 0:0[^\n]*pixfmt:vulkan/i, `decodificação Vulkan ausente: ${name}`);
    assert.match(verifyLog, /Video: rawvideo[^\n]*64x64/i, `amostra reduzida ausente: ${name}`);
  }
  if (producerBlend && !process.argv.includes('--negative-alpha') && !process.argv.includes('--negative-delay')) {
    const video = clipId => ({ clipId, fit: 'fill', position: [.5, .5], zoom: 1, fx: .5, fy: .5, filter: 'none' });
    const clips = [{ clipId: 'a', start: 0, duration: 2, offset: 0, playbackRate: 1 }, { clipId: 'b', start: .5, duration: 1.5, offset: .25, playbackRate: 1 }];
    const sources = ['a', 'b'].map(clipId => ({ clipId, path: `${clipId}.mp4`, alpha: 'opaque', width: 256, height: 256 }));
    const parts = [];
    const outputs = [];
    for (const [index, frame] of [2, 3, 4, 5].entries()) {
      const alpha = process.argv.includes('--negative-sequence-alpha') ? 1 : (index + 1) / 4;
      const session = { evaluate: async () => [{ video: video('a'), opacity: 1 }, { video: video('b'), opacity: alpha }] };
      const plan = await planExperimentalVideoBlend(session, clips, { num: 4, den: 1 }, frame, sources, { width: 256, height: 256 }, true);
      assert.deepEqual(plan.inputs.map(input => [input.path, input.sourceFrame]), [['a.mp4', frame], ['b.mp4', frame - 1]]);
      if (process.argv.includes('--negative-sequence-time')) plan.inputs[1].sourceFrame = frame - 2;
      if (process.argv.includes('--continuous')) continue;
      writeFileSync(join(dir, `opacity${index}.hook`), plan.shader);
      const graph = experimentalVideoFrameGraph(plan)
        .replaceAll('[0:v]', `[a${index}]`).replaceAll('[1:v]', `[b${index}]`)
        .replaceAll('opacity.hook', `opacity${index}.hook`)
        .replaceAll('[base]', `[base${index}]`).replaceAll('[top]', `[top${index}]`)
        .replaceAll('[foreground]', `[foreground${index}]`).replaceAll('[out]', `[out${index}]`);
      parts.push(graph, `[out${index}]libplacebo=format=nv12:colorspace=bt709:range=tv:disable_linear=1,format=vulkan,setpts=${process.argv.includes('--negative-pts') && index === 2 ? 3 : index}/(4*TB)[o${index}]`);
      outputs.push(`[o${index}]`);
    }
    const split = `[0:v]split=4${[0,1,2,3].map(i => `[a${i}]`).join('')};[1:v]split=4${[0,1,2,3].map(i => `[b${i}]`).join('')}`;
    let sequenceGraph = [split, ...parts, `${outputs.join('')}interleave=nb_inputs=4:duration=longest[v]`].join(';');
    if (process.argv.includes('--continuous')) {
      const alpha = process.argv.includes('--negative-sequence-alpha') ? '1.0' : 'float(frame + 1) / 4.0';
      writeFileSync(join(dir, 'continuous.hook'), `//!HOOK MAIN\n//!BIND HOOKED\nvec4 hook() { vec4 c = HOOKED_tex(HOOKED_pos); return vec4(c.rgb, c.a * (${alpha})); }\n`);
      const start = process.argv.includes('--negative-sequence-time') ? 0 : 1;
      const pts = process.argv.includes('--negative-pts') ? 'N/(2*TB)' : 'N/(4*TB)';
      sequenceGraph = `[0:v]trim=start_frame=2:end_frame=6,setpts=${pts}[base];[1:v]trim=start_frame=${start}:end_frame=${start + 4},setpts=N/(4*TB),libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:custom_shader_path=continuous.hook[foreground];[base][foreground]libplacebo=inputs=2:format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none,libplacebo=format=nv12:colorspace=bt709:range=tv:disable_linear=1,format=vulkan[v]`;
    }
    if (process.argv.includes('--timed-xfade')) {
      const start = process.argv.includes('--negative-sequence-time') ? 0 : 1;
      const offset = process.argv.includes('--negative-sequence-alpha') ? '0' : '0.25';
      const pts = process.argv.includes('--negative-pts') ? 'N/(2*TB)' : 'N/(4*TB)';
      sequenceGraph = `[0:v]trim=start_frame=2:end_frame=6,setpts=${pts}+${offset}/TB[base];[1:v]trim=start_frame=${start}:end_frame=${start + 4},setpts=N/(4*TB)+${offset}/TB[top];[base][top]xfade_vulkan=transition=fade:duration=1:offset=0,setpts=PTS-${offset}/TB[v]`;
    }
    const sequenceLog = run(['-loglevel', 'verbose', '-init_hw_device', 'vulkan=ffgpu:NVIDIA', '-filter_hw_device', 'ffgpu', ...decode, '-i', 'a.mp4', ...decode, '-i', 'b.mp4', '-filter_complex', sequenceGraph, '-map', '[v]', '-fps_mode', 'passthrough', '-c:v', 'av1_vulkan', '-bf', '0', 'sequence.mp4']);
    assert.doesNotMatch(sequenceLog, /hwdownload|hwupload|auto_scale/i);
    assert.equal((sequenceLog.match(/graph 0 input from stream [01]:0[^\n]*pixfmt:vulkan/g) || []).length, 2);
    assert.match(sequenceLog, /Using input frames context \(format vulkan\) with av1_vulkan encoder/i);
    assert.match(sequenceLog, /4 frames encoded; 4 packets muxed/);
    const probe = spawnSync(join(dirname(ff), 'ffprobe.exe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', join(dir, 'sequence.mp4')], { encoding: 'utf8' });
    assert.equal(probe.status, 0, probe.stderr || String(probe.error));
    const pts = JSON.parse(probe.stdout).frames.map(frame => Number(frame.best_effort_timestamp_time));
    assert.deepEqual(pts, [0, .25, .5, .75], `PTS da sequência: ${pts}`);
    console.log(`PTS da sequência: ${pts.join(', ')}`);
    run(['-loglevel', 'error', '-init_hw_device', 'vulkan=ffgpu:NVIDIA', '-filter_hw_device', 'ffgpu', ...decode, '-i', 'sequence.mp4', '-vf', 'libplacebo=w=64:h=64:format=rgba,hwdownload,format=rgba', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'sequence.rgb']);
  }
  const [a, b, out] = ['a', 'b', 'result'].map(name => readFileSync(join(dir, `${name}.rgb`)));
  const size = 64 * 64 * 3;
  assert.equal(out.length, 8 * size);
  const distance = (frame, mixed) => {
    let error = 0;
    for (let i = 0; i < size; i++) {
      const expected = mixed ? (a[frame * size + i] + b[(frame - 2) * size + i]) / 2 : a[frame * size + i];
      error += Math.abs(out[frame * size + i] - expected);
    }
    return error / size;
  };
  const early = distance(0, false), late = distance(3, true), wrong = distance(3, false);
  assert.ok(early < 10, `antes do início: ${early}`);
  assert.ok(late < 12 && wrong > late + 15, `mistura: ${late}, sem mistura: ${wrong}`);
  if (producerBlend && !process.argv.includes('--negative-alpha') && !process.argv.includes('--negative-delay')) {
    const sequence = readFileSync(join(dir, 'sequence.rgb'));
    assert.equal(sequence.length, 4 * size);
    let sequenceError = false;
    for (const [index, frame] of [2, 3, 4, 5].entries()) {
      const pixels = sequence.subarray(index * size, (index + 1) * size);
      assert.equal(pixels.length, size);
      const alpha = (index + 1) / 4;
      let error = 0;
      for (let i = 0; i < size; i++) error += Math.abs(pixels[i] - (a[frame * size + i] * (1 - alpha) + b[(frame - 1) * size + i] * alpha));
      console.log(`Sequência quadro ${frame}: erro RGB ${(error / size).toFixed(2)}`);
      if (error / size >= 12) sequenceError = true;
    }
    assert.ok(!sequenceError, 'sequência quadro: erro RGB acima do limite');
  }
  assert.notDeepEqual(out.subarray(0, size), out.subarray(3 * size, 4 * size));
  console.log(`Vulkan: 8 quadros; erro RGB inicial=${early.toFixed(2)}, mistura=${late.toFixed(2)}, sem mistura=${wrong.toFixed(2)}; sem hwdownload, hwupload ou auto_scale no log do grafo`);
} finally { rmSync(dir, { recursive: true, force: true }); }
