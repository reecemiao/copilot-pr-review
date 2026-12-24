import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPrompt, fitPrompt, shorten } from '../../src/prompt.ts';
import type { ChangedFile } from '../../src/pullRequest.ts';

const pullRequest = {
  title: 'Export orders',
  body: 'Adds a CSV export.',
  user: { login: 'octocat' },
  head: { sha: 'abc123' },
};
const file = (filename: string, lines: number): ChangedFile => ({
  filename,
  status: 'added',
  patch: `@@ -0,0 +1,${lines} @@${'\n+0123456789'.repeat(lines)}`,
});
const fourCharactersPerToken = async (text: string) => text.length / 4;

test('gives Copilot the text and the numbered changes', () => {
  const { prompt, unseen } = buildPrompt(
    pullRequest,
    [
      { filename: 'src/export.ts', status: 'modified', patch: '@@ -8,3 +9,3 @@ class Shop {\n a();\n-b();\r\n+c();\r\n d();' },
      { filename: 'logo.png', status: 'added' },
      { filename: 'moved.ts', status: 'renamed' },
    ],
    100_000,
  );
  assert.match(prompt, /# Title\nExport orders\n\n# Description\nAdds a CSV export\./);
  assert.ok(prompt.includes('## src/export.ts (modified)\n@@ -8,3 +9,3 @@ class Shop {\n9| a();\n9|-b();\n10|+c();\n11| d();\n'));
  assert.match(prompt, /which are not shown\nlogo\.png\n/);
  assert.deepEqual(unseen, ['logo.png'], 'a file that only moved has nothing to see');
});

test('leaves out the longest changes when there isn’t room for everything', async () => {
  const files = [file('a.ts', 100), file('package-lock.json', 50_000), file('b.ts', 200)];
  const { prompt, unseen, tokens } = await fitPrompt(pullRequest, files, 20_000, fourCharactersPerToken);
  assert.deepEqual(unseen, ['package-lock.json']);
  assert.ok(tokens <= 20_000, `${tokens} tokens`);
  assert.ok(prompt.indexOf('## a.ts') < prompt.indexOf('## b.ts'), 'the order stays the same');
  assert.doesNotMatch(prompt, /## package-lock/);
});

test('fits when a text has more tokens than usual', async () => {
  const files = Array.from({ length: 40 }, (_, index) => file(`${index}.ts`, 100));
  const { unseen, tokens } = await fitPrompt(
    { ...pullRequest, body: '注文を書き出す。'.repeat(5_000) },
    files,
    20_000,
    async text => text.length,
  );
  assert.ok(tokens <= 20_000, `${tokens} tokens`);
  assert.ok(unseen.length < files.length);
});

test('never counts a whole huge pull request', async () => {
  const files = [file('small.ts', 100), file('huge.json', 1_000_000)];
  const counted: number[] = [];
  await fitPrompt(pullRequest, files, 20_000, async text => {
    counted.push(text.length);
    return text.length / 3;
  });
  assert.ok(Math.max(...counted) < 100_000, `counted ${counted} characters`);
});

test('says so when there is nothing that Copilot could see', async () => {
  const message = /binary or too long/;
  assert.throws(() => buildPrompt(pullRequest, [{ filename: 'logo.png', status: 'added' }], 100_000), { message });
  await assert.rejects(fitPrompt(pullRequest, [file('huge.json', 100_000)], 20_000, fourCharactersPerToken), { message });
});

test('shortens a long list of names', () => {
  assert.equal(shorten(['a', 'b', 'c'], 3), 'a, b, c');
  assert.equal(shorten(['a', 'b', 'c', 'd', 'e'], 3), 'a, b, c and 2 more');
});
