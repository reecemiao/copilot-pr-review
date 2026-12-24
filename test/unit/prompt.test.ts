import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDraftPrompt, buildReviewPrompt, fitPrompt, readDraft, shorten } from '../../src/prompt.ts';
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
const review = (files: ChangedFile[], changes = {}) => (maxCharacters: number) =>
  buildReviewPrompt({ ...pullRequest, ...changes }, files, maxCharacters);

test('gives Copilot the text and the numbered changes', () => {
  const { prompt, unseen } = review([
    { filename: 'src/export.ts', status: 'modified', patch: '@@ -8,3 +9,3 @@ class Shop {\n a();\n-b();\r\n+c();\r\n d();' },
    { filename: 'logo.png', status: 'added' },
    { filename: 'moved.ts', status: 'renamed' },
  ])(100_000);
  assert.match(prompt, /# Title\nExport orders\n\n# Description\nAdds a CSV export\./);
  assert.ok(prompt.includes('## src/export.ts (modified)\n@@ -8,3 +9,3 @@ class Shop {\n9| a();\n9|-b();\n10|+c();\n11| d();\n'));
  assert.match(prompt, /which are not shown\nlogo\.png\n/);
  assert.deepEqual(unseen, ['logo.png'], 'a file that only moved has nothing to see');
});

test('leaves out the longest changes when there isn’t room for everything', async () => {
  const files = [file('a.ts', 100), file('package-lock.json', 50_000), file('b.ts', 200)];
  const { prompt, unseen, tokens } = await fitPrompt(review(files), 20_000, fourCharactersPerToken);
  assert.deepEqual(unseen, ['package-lock.json']);
  assert.ok(tokens <= 20_000, `${tokens} tokens`);
  assert.ok(prompt.indexOf('## a.ts') < prompt.indexOf('## b.ts'), 'the order stays the same');
  assert.doesNotMatch(prompt, /## package-lock/);
});

test('fits when a text has more tokens than usual', async () => {
  const files = Array.from({ length: 40 }, (_, index) => file(`${index}.ts`, 100));
  const build = review(files, { body: '注文を書き出す。'.repeat(5_000) });
  const { unseen, tokens } = await fitPrompt(build, 20_000, async text => text.length);
  assert.ok(tokens <= 20_000, `${tokens} tokens`);
  assert.ok(unseen.length < files.length);
});

test('never counts a whole huge pull request', async () => {
  const files = [file('small.ts', 100), file('huge.json', 1_000_000)];
  const counted: number[] = [];
  await fitPrompt(review(files), 20_000, async text => {
    counted.push(text.length);
    return text.length / 3;
  });
  assert.ok(Math.max(...counted) < 100_000, `counted ${counted} characters`);
});

test('says so when there is nothing that Copilot could see', async () => {
  const message = /binary or too long/;
  assert.throws(() => review([{ filename: 'logo.png', status: 'added' }])(100_000), { message });
  await assert.rejects(fitPrompt(review([file('huge.json', 100_000)]), 20_000, fourCharactersPerToken), { message });
});

test('shortens a long list of names', () => {
  assert.equal(shorten(['a', 'b', 'c'], 3), 'a, b, c');
  assert.equal(shorten(['a', 'b', 'c', 'd', 'e'], 3), 'a, b, c and 2 more');
});

const work = {
  from: 'export-orders',
  into: 'main',
  commits: [
    { subject: 'Export orders', body: 'Support asked for this.\n\nRefs #12' },
    { subject: 'Test the export', body: '' },
  ],
  changes: [
    { name: 'src/export.ts', text: 'diff --git a/src/export.ts b/src/export.ts\n+toCsv()' },
    { name: 'huge.json', text: 'x'.repeat(50_000) },
  ],
  template: '',
};

test('gives Copilot the commits and the changes for a draft', () => {
  const { prompt, unseen } = buildDraftPrompt(work, 10_000);
  assert.match(prompt, /# Branches\nexport-orders, which goes into main/);
  assert.ok(prompt.includes('- Export orders\n  Support asked for this.\n\n  Refs #12\n- Test the export\n'));
  assert.ok(prompt.includes('+toCsv()'));
  assert.match(prompt, /which are not shown\nhuge\.json/);
  assert.deepEqual(unseen, ['huge.json']);
  assert.doesNotMatch(prompt, /template/i, 'nothing about a template when there is none');
});

test('gives Copilot the template for a draft', () => {
  const { prompt } = buildDraftPrompt({ ...work, template: '## Why\n<!-- The reason -->\n- [ ] Tested' }, 10_000);
  assert.match(prompt, /Fill in the template below\.[^]*# Template\n## Why\n<!-- The reason -->\n- \[ \] Tested\n/);
});

test('fits a draft with thousands of commits', async () => {
  const commits = Array.from({ length: 5_000 }, (_, index) => ({ subject: `Commit ${index}`, body: 'Because.' }));
  const build = (maxCharacters: number) => buildDraftPrompt({ ...work, commits }, maxCharacters);
  const { tokens } = await fitPrompt(build, 5_000, fourCharactersPerToken);
  assert.ok(tokens <= 5_000, `${tokens} tokens`);
});

test('gives up on a prompt that can’t get any shorter', async () => {
  const build = (maxCharacters: number) => buildDraftPrompt({ ...work, template: 'x'.repeat(50_000) }, maxCharacters);
  const { tokens, unseen } = await fitPrompt(build, 5_000, fourCharactersPerToken);
  assert.ok(tokens > 5_000);
  assert.deepEqual(unseen, ['src/export.ts', 'huge.json']);
});

test('takes a draft apart', () => {
  const draft = { title: 'Export orders as CSV', body: 'Support asked for this.\n\n- One\n- Two' };
  const answers = [
    `${draft.title}\n\n${draft.body}`,
    `\n# ${draft.title}\n\n${draft.body}\n`,
    `Title: ${draft.title}\n\n${draft.body}`,
    `\`\`\`markdown\n${draft.title}\r\n\n${draft.body}\n\`\`\``,
  ];
  for (const answer of answers) {
    assert.deepEqual(readDraft(answer), draft, answer);
  }
  assert.deepEqual(readDraft('Only a title'), { title: 'Only a title', body: '' });
  // Code at the end of a description isn't a frame around the whole answer.
  assert.equal(readDraft('Title\n\nText\n```js\na();\n```').body, 'Text\n```js\na();\n```');
});
