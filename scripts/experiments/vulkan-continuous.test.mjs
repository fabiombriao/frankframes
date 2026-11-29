import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const experiment = fileURLToPath(new URL('./vulkan-two-sources.mjs', import.meta.url));
test('contador do shader não entrega a rampa; controles detectam erros', () => {
  assert.ok(process.env.FFMPEG_PATH, 'Defina FFMPEG_PATH para o FFmpeg fixado');
  for (const [args, message] of [
    [[], /sequência quadro: erro RGB acima do limite/],
    [['--negative-sequence-alpha'], /sequência quadro: erro RGB acima do limite/],
    [['--negative-sequence-time'], /sequência quadro: erro RGB acima do limite/],
    [['--negative-pts'], /PTS da sequência|frames encoded/],
  ]) {
    const result = spawnSync(process.execPath, [experiment, '--producer-blend', '--continuous', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    assert.equal(result.status, 1, result.stderr || String(result.error));
    assert.match(result.stdout + result.stderr, message);
    if (!args.length) assert.match(result.stdout, /PTS da sequência: 0, 0.25, 0.5, 0.75/);
  }
});
