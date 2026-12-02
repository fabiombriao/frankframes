// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withTempDir } from '../../../scripts/test-support/temp.ts';
import { discoverFasterWhisper } from '../src/studio-faster-discovery.ts';
import { resolveCachedModel } from '../src/studio-models.ts';

test('CLI respeita o Faster Whisper explícito e recusa provedor inválido sem enviar áudio', {timeout:30000}, async () => {
  await withTempDir('ff-cli-faster-', async directory => {
    const entry = join(directory, 'audio.wav'), output = join(directory, 'captions.html');
    await writeFile(entry, 'dados de teste');
    const env: NodeJS.ProcessEnv = { ...process.env, OPENAI_API_KEY:'teste-local', OPENAI_BASE_URL:'http://127.0.0.1:1',
      FRANKFRAMES_FASTER_WHISPER_PYTHON:process.execPath, FRANKFRAMES_FASTER_WHISPER_MODEL:join(directory, 'missing-model'),
      FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS:directory, FRANKFRAMES_STUDIO_COORDINATION_DIR:directory };
    delete env.GROQ_API_KEY;
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    for (const args of [['transcribe', entry, '--provider', 'faster-whisper'], ['captions', entry, '--provider', 'faster-whisper', '-o', output]]) {
      const result = spawnSync(process.execPath, [cli, ...args], {cwd:directory, env, windowsHide:true, timeout:10000});
      assert.equal(result.status, 1, result.stderr.toString());
      assert.match(result.stderr.toString(), /E_TRANSCRIBE_UNAVAILABLE/);
      assert.doesNotMatch(result.stderr.toString(), /fetch failed|E_OPENAI/);
    }
    const invalid = spawnSync(process.execPath, [cli, 'transcribe', entry, '--provider', 'inexistente'], {cwd:directory, env, windowsHide:true, timeout:10000});
    assert.equal(invalid.status, 1); assert.match(invalid.stderr.toString(), /provedor.*inválido/i);
    const missing = spawnSync(process.execPath, [cli, 'captions', entry, '--provider'], {cwd:directory, env, windowsHide:true, timeout:10000});
    assert.notEqual(missing.status, 0); assert.match(missing.stderr.toString(), /--provider precisa/);
  });
});

test('CLI transcreve e gera legendas com Faster Whisper CUDA real', {timeout:300000}, async t => {
  const audio = process.env.FF_TEST_AUDIO;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== '1' || !audio) return t.skip('configure aceite GPU e áudio local');
  const detected = await discoverFasterWhisper(), model = await resolveCachedModel('base');
  assert.ok(detected.python && detected.cudaPaths.length && model, 'Faster Whisper e modelo base precisam estar instalados');
  await withTempDir('ff-cli-faster-real-', async directory => {
    const env: NodeJS.ProcessEnv = { ...process.env, FRANKFRAMES_FASTER_WHISPER_PYTHON:detected.python,
      FRANKFRAMES_FASTER_WHISPER_MODEL:model, FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS:detected.cudaPaths.join(delimiter),
      FRANKFRAMES_STUDIO_COORDINATION_DIR:directory };
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url)), output = join(directory, 'captions.html');
    const result = spawnSync(process.execPath, [cli, 'transcribe', audio, '--provider', 'faster-whisper', '--language', 'pt', '--json'], {cwd:directory, env, windowsHide:true, timeout:120000});
    assert.equal(result.status, 0, result.stderr.toString());
    const transcript = JSON.parse(result.stdout.toString()) as {provider:string; words?:unknown[]};
    assert.equal(transcript.provider, 'faster-whisper'); assert.ok(transcript.words?.length);
    const captions = spawnSync(process.execPath, [cli, 'captions', audio, '--provider', 'faster-whisper', '--language', 'pt', '-o', output], {cwd:directory, env, windowsHide:true, timeout:120000});
    assert.equal(captions.status, 0, captions.stderr.toString());
    assert.match(captions.stdout.toString(), /faster-whisper.*karaokê/);
  });
});
