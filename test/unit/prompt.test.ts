import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPrompt, cutToFit } from '../../src/prompt.ts';

const oneTokenPerCharacter = async (text: string) => text.length;

test('gives Copilot the text and the changes', () => {
  const prompt = buildPrompt({ title: 'Export orders', body: 'Adds a CSV export.' }, [
    { filename: 'src/export.ts', status: 'added', additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+a\n+b' },
    { filename: 'logo.png', status: 'modified', additions: 0, deletions: 0 },
  ]);
  assert.match(prompt, /# Title\nExport orders/);
  assert.match(prompt, /# Description\nAdds a CSV export\./);
  assert.match(prompt, /- src\/export\.ts \(added, \+2 -0\)\n- logo\.png \(modified, \+0 -0\)/);
  assert.match(prompt, /## src\/export\.ts\n@@ -0,0 \+1,2 @@\n\+a\n\+b/);
  assert.doesNotMatch(prompt, /## logo\.png/, 'a file without a patch is only listed');
});

test('leaves a prompt that fits alone', async () => {
  assert.deepEqual(await cutToFit('short', 5, oneTokenPerCharacter), { prompt: 'short', tokens: 5, isCut: false });
});

test('cuts the end off a prompt that is too long', async () => {
  const { prompt, tokens, isCut } = await cutToFit(`start ${'x'.repeat(10_000)}`, 1_000, oneTokenPerCharacter);
  assert.ok(isCut);
  assert.ok(tokens <= 1_000, `${tokens} tokens`);
  assert.match(prompt, /^start x+\n\n\(The rest is left out\.\)$/);
});

test('counts only the start of a huge prompt', async () => {
  const counted: number[] = [];
  const { tokens, isCut } = await cutToFit('x'.repeat(5_000_000), 1_000, async text => {
    counted.push(text.length);
    return text.length / 4;
  });
  assert.ok(isCut);
  assert.ok(tokens <= 1_000, `${tokens} tokens`);
  assert.ok(Math.max(...counted) <= 10_000, `counted ${counted} characters`);
});
