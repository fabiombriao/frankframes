// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { link, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withTempDir } from '../../../scripts/test-support/temp.ts';
import { publishCaption } from '../src/caption-output.ts';

test('publicação de legenda não trunca mídia vinculada após a última conferência', async () => {
  await withTempDir('ff-caption-atomic-', async dir => {
    const input = join(dir, 'audio.wav'), output = join(dir, 'caption.html');
    const control = join(dir, 'control.wav'), oldOutput = join(dir, 'old.html');
    await writeFile(control, 'original'); await link(control, oldOutput); await writeFile(oldOutput, 'legenda');
    assert.equal(await readFile(control, 'utf8'), 'legenda', 'gravação direta reproduz a corrupção');
    await writeFile(input, 'áudio original');
    await publishCaption(input, output, 'legenda', { beforePublish: () => link(input, output) });
    assert.equal(await readFile(input, 'utf8'), 'áudio original');
    assert.equal(await readFile(output, 'utf8'), 'legenda');
    assert.deepEqual((await readdir(dir)).filter(name => name.startsWith('.frankframes-caption-')), []);
  });
});

test('publicação recusa destino simbólico sem alterar o link nem seu alvo', async t => {
  await withTempDir('ff-caption-symlink-', async dir => {
    const input = join(dir, 'audio.wav'), target = join(dir, 'existing.html'), output = join(dir, 'link.html');
    await writeFile(input, 'áudio'); await writeFile(target, 'legenda anterior');
    try { await symlink(target, output, 'file'); }
    catch (error) { if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return t.skip('criação de link simbólico indisponível'); throw error; }
    await assert.rejects(publishCaption(input, output, 'nova'), /link simbólico/);
    assert.equal(await readFile(target, 'utf8'), 'legenda anterior');
    assert.equal(await readFile(output, 'utf8'), 'legenda anterior');
  });
});

test('cancelar antes da publicação preserva a saída anterior e remove temporário', async () => {
  await withTempDir('ff-caption-cancel-', async dir => {
    const input = join(dir, 'audio.wav'), output = join(dir, 'caption.html');
    await writeFile(input, 'áudio original'); await writeFile(output, 'legenda anterior');
    const controller = new AbortController();
    await assert.rejects(publishCaption(input, output, 'legenda nova', { signal: controller.signal, beforePublish: async () => controller.abort() }), {name:'AbortError'});
    assert.equal(await readFile(input, 'utf8'), 'áudio original');
    assert.equal(await readFile(output, 'utf8'), 'legenda anterior');
    assert.deepEqual((await readdir(dir)).filter(name => name.startsWith('.frankframes-caption-')), []);
  });
});
