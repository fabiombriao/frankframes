import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../../../scripts/test-support/temp.ts';
import { startStudio } from '../src/studio-server.ts';
import { discoverCachedModels, resolveCachedModel } from '../src/studio-models.ts';

test('descoberta e seleção de snapshots locais não expõem caminhos', async t => {
  const dir = await tempDir(t, 'ff-models-');
  const hub = join(dir, 'hub'), repo = join(hub, 'models--Systran--faster-whisper-base');
  const hash = 'a'.repeat(40), snapshot = join(repo, 'snapshots', hash);
  await mkdir(snapshot, { recursive: true }); await mkdir(join(repo, 'refs'));
  await writeFile(join(repo, 'refs', 'main'), hash);
  for (const f of ['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.json']) await writeFile(join(snapshot, f), 'x');
  assert.equal(await resolveCachedModel('base', hub), await realpath(snapshot));
  await rm(join(snapshot, 'vocabulary.json'));
  await writeFile(join(snapshot, 'vocabulary.txt'), 'x');
  assert.equal(await resolveCachedModel('base', hub), await realpath(snapshot));
  assert.deepEqual((await discoverCachedModels(hub)).map(m => m.available), [true, false, false, false]);
  const entry = join(dir, 'index.html');
  await writeFile(entry, '<div data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="1"><audio data-clip-id="a" data-start="0" data-duration="1" src="a.wav"></audio></div>');
  // WAV PCM válido de 1 s: a rota mede e extrai a mídia antes de chamar o provedor injetado.
  const pcm = Buffer.alloc(16044);
  pcm.write('RIFF', 0); pcm.writeUInt32LE(16036, 4); pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(8000, 24); pcm.writeUInt32LE(16000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
  pcm.write('data', 36); pcm.writeUInt32LE(16000, 40);
  await writeFile(join(dir, 'a.wav'), pcm);
  let calls = 0;
  const studio = await startStudio({ entry, modelCacheDir: hub, transcribeProvider: async config => {
    calls++; assert.equal(config?.fasterWhisper?.modelPath, await realpath(snapshot));
    return { name: 'fake', transcribe: async () => ({ provider: 'faster-whisper', text: 'ok', segments: [] }) };
  } });
  const post = (body: object) => fetch(studio.url + 'api/transcribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clipId: 'a', ...body }) });
  try {
    const list = await (await fetch(studio.url + 'api/transcribe/models')).text();
    assert.doesNotMatch(list, /hub|snapshots|modelPath/); assert.equal(JSON.parse(list).models[0].available, true);
    assert.equal((await post({ provider: 'faster-whisper', modelId: 'base' })).status, 200);
    for (const modelId of ['../base', 'small', '', 42]) {
      const res = await post({ provider: 'faster-whisper', modelId }); assert.equal(res.status, 400); assert.doesNotMatch(await res.text(), /hub|snapshots/);
    }
    assert.equal((await post({ provider: 'groq', modelId: 'base' })).status, 400); assert.equal(calls, 1);
    await rm(join(snapshot, 'model.bin')); assert.equal(await resolveCachedModel('base', hub), undefined);
    try { await symlink(entry, join(snapshot, 'model.bin'), 'file'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') return t.diagnostic('Criação de symlink indisponível'); throw error; }
    assert.equal(await resolveCachedModel('base', hub), undefined);
  } finally { await studio.close(); }
});

test('modelo não aceita vocabulário alternativo inseguro mesmo com outro válido', async t => {
  const dir = await tempDir(t, 'ff-models-vocab-');
  const hub = join(dir, 'hub'), repo = join(hub, 'models--Systran--faster-whisper-base');
  const hash = 'b'.repeat(40), snapshot = join(repo, 'snapshots', hash);
  await mkdir(snapshot, { recursive: true }); await mkdir(join(repo, 'refs'));
  await writeFile(join(repo, 'refs', 'main'), hash);
  for (const name of ['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt']) await writeFile(join(snapshot, name), 'x');
  assert.equal(await resolveCachedModel('base', hub), await realpath(snapshot));
  const outside = join(dir, 'outside.json'); await writeFile(outside, 'x');
  const alternate = join(snapshot, 'vocabulary.json');
  try { await symlink(outside, alternate, 'file'); }
  catch (error) { if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return t.skip('Criação de symlink indisponível'); throw error; }
  assert.equal(await resolveCachedModel('base', hub), undefined);
  await rm(outside);
  assert.equal(await resolveCachedModel('base', hub), undefined);
  await rm(alternate);
  assert.equal(await resolveCachedModel('base', hub), await realpath(snapshot));
});
