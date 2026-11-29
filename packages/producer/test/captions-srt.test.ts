import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCaptionComposition, readCaptionFile, editCaptionText } from '../src/captions.ts';

test('EDT-130 preserva texto literal ao gerar e editar', () => {
  const text = '  Olá & <mundo>  \n\n  ação';
  const html = buildCaptionComposition([{start:1.25,end:2.5,text}], {preserveText:true});
  assert.equal(readCaptionFile(html).cues[0]!.text, text);
  const edited = '  português & "ação"\n\n fim  ';
  assert.equal(readCaptionFile(editCaptionText(html, 'cap-0', edited)).cues[0]!.text, edited);
});
