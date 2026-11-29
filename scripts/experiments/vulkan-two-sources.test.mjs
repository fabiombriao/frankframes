import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const experiment = fileURLToPath(new URL('./vulkan-two-sources.mjs', import.meta.url));
test('mistura Vulkan e controles negativos de alfa e atraso', () => {
  assert.ok(process.env.FFMPEG_PATH, 'Defina FFMPEG_PATH para o FFmpeg fixado');
  for (const [args, expected, message] of [
    [[], 0, /Vulkan: 8 quadros/],
    [['--negative-alpha'], 1, /mistura:/],
    [['--negative-delay'], 1, /antes do início:/],
    [['--negative-sequence-alpha'], 1, /sequência quadro/],
    [['--negative-sequence-time'], 1, /sequência quadro/],
    [['--negative-pts'], 1, /PTS da sequência|frames encoded/],
  ]) {
    const run = spawnSync(process.execPath, [experiment, '--producer-blend', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    assert.equal(run.status, expected, run.stderr || String(run.error));
    assert.match(run.stdout + run.stderr, message);
    if (args.length === 0) assert.match(run.stdout, /Sequência quadro 5: erro RGB/);
  }
});
