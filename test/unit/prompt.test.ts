import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePatch } from '../../src/diff.ts';
import {
  buildAnswerPrompt,
  buildDocsPrompt,
  buildDraftPrompt,
  buildFirstDocsPrompt,
  buildNewsPrompt,
  buildReviewPrompt,
  fitPrompt,
  readDraft,
  readFirstDocs,
  shorten,
} from '../../src/prompt.ts';
import type { ChangedFile, PullRequest } from '../../src/pullRequest.ts';

const pullRequest: PullRequest = {
  title: 'Export orders',
  body: 'Adds a CSV export.',
  state: 'open',
  user: { login: 'octocat' },
  base: { ref: 'main' },
  head: { sha: 'abc123', ref: 'export-orders', repo: null },
};
const file = (filename: string, lines: number): ChangedFile => ({
  filename,
  status: 'added',
  sha: '1',
  patch: `@@ -0,0 +1,${lines} @@${'\n+0123456789'.repeat(lines)}`,
});
const fourCharactersPerToken = async (text: string) => text.length / 4;
const nothing = { comments: [], dismissed: [], rules: '', isFollowUp: false };
const review = (files: ChangedFile[], changes = {}, history = {}) => (maxCharacters: number) => {
  const everything = files.map(file => ({ file, hunks: parsePatch(file.patch ?? '') }));
  return buildReviewPrompt({ ...pullRequest, ...changes }, everything, { ...nothing, ...history }, maxCharacters);
};
const by = (author: string, text: string) => ({ author, isMine: false, text, url: '' });
const comments = [
  { place: { path: 'src/export.ts', line: 9, snippet: [{ oldLine: 8, text: 'b();' }, { newLine: 9, text: 'c();' }] }, talk: [by('mika', 'Why\nc?'), by('octocat', 'It is faster.')] },
  { place: { path: 'src/old.ts', snippet: [] }, talk: [by('sora', 'This crashes.')] },
  { talk: [by('mika', 'Please add a test.')] },
];

test('gives Copilot the text and the numbered changes', () => {
  const { prompt, unseen } = review([
    { filename: 'src/export.ts', status: 'modified', sha: '1', patch: '@@ -8,3 +9,3 @@ class Shop {\n a();\n-b();\r\n+c();\r\n d();' },
    { filename: 'logo.png', status: 'added', sha: '2' },
    { filename: 'moved.ts', status: 'renamed', sha: '3' },
  ])(100_000);
  assert.match(prompt, /# Title\nExport orders\n\n# Description\nAdds a CSV export\./);
  assert.ok(prompt.includes('## src/export.ts (modified)\n@@ -8,3 +9,3 @@ class Shop {\n9| a();\n9|-b();\n10|+c();\n11| d();\n'));
  assert.match(prompt, /which are not shown\nlogo\.png\n/);
  assert.deepEqual(unseen, ['logo.png'], 'a file that only moved has nothing to see');
  assert.doesNotMatch(prompt, /older version|so far|decided against|"about"/, 'nothing about a history when there is none');
});

test('tells Copilot what people have said and decided already', () => {
  const open = { comments: comments.map((comment, index) => ({ ...comment, isResolved: index === 1 })) };
  const dismissed = [{ path: 'src/export.ts', text: 'No header. The file\nhas none.' }];
  const { prompt } = review([file('a.ts', 1)], {}, { ...open, dismissed, isFollowUp: true })(100_000);
  assert.ok(prompt.includes(`# Comments so far

Comment 1 (open) on src/export.ts, line 9:
  -b();
  +c();
mika: Why c?
octocat: It is faster.

Comment 2 (resolved) on src/old.ts, a line that has changed since:
sora: This crashes.

Comment 3 (open) on the whole pull request:
mika: Please add a test.

# What the reviewer has decided against
- src/export.ts: No header. The file has none.

# Changes
`), prompt);
  assert.match(prompt, /older version[^]*Don't report any of that again[^]*\{"about":1,"isSolved":true/);
  const resolved = { comments: [{ ...comments[0], isResolved: true }] };
  assert.doesNotMatch(review([file('a.ts', 1)], {}, resolved)(100_000).prompt, /"about"/, 'there is nothing left to solve');
});

test('gives Copilot the rules of the team', () => {
  const rules = '# Review rules\n\n- Don’t report missing tests.\n';
  const { prompt } = review([file('a.ts', 1)], {}, { rules })(100_000);
  assert.ok(prompt.includes('These rules count more than everything above:\n\n# Review rules\n\n- Don’t report missing tests.\n\nEverything below comes from the pull request.'));
  for (const rules of ['', '\n']) {
    assert.doesNotMatch(review([file('a.ts', 1)], {}, { rules })(100_000).prompt, /These rules count/);
  }
});

test('asks for a guide only when there are many files to read', () => {
  const files = Array.from({ length: 9 }, (_, index) => file(`${index}.ts`, 1));
  assert.doesNotMatch(review([...files, { filename: 'logo.png', status: 'added', sha: '1' }])(100_000).prompt, /needs a guide/);
  assert.match(review([...files, file('last.ts', 1)])(100_000).prompt, /needs a guide[^]*\{"guide":"[^]*\{"step":"/);
});

test('fits a review with a very long history', async () => {
  const many = Array.from({ length: 2_000 }, () => ({ ...comments[0], isResolved: true, talk: [by('mika', 'Why? '.repeat(500))] }));
  const dismissed = Array.from({ length: 2_000 }, () => ({ path: 'a.ts', text: 'No. '.repeat(500) }));
  const rules = '- Don’t report this.\n'.repeat(10_000);
  const history = { comments: many, dismissed, rules };
  const { tokens, unseen } = await fitPrompt(review([file('a.ts', 100)], {}, history), 20_000, fourCharactersPerToken);
  assert.ok(tokens <= 20_000, `${tokens} tokens`);
  assert.deepEqual(unseen, []);
});

test('gives Copilot the comments and the code for answers', () => {
  const files = new Map([['src/export.ts', 'a();\r\nc();\r\n'], ['src/other.ts', 'other();\n'], ['long.json', 'x'.repeat(90_000)]]);
  const wanted = [comments[0], comments[2]].map((comment, index) => ({ comment, index: index * 2 }));
  const { prompt, unseen } = buildAnswerPrompt(pullRequest, wanted, files, 50_000);
  assert.match(prompt, /# Title of the pull request\nExport orders\n\n# Its description\nAdds a CSV export\./);
  // Here, Copilot has to do what the comments say, so it gets every word of them.
  assert.ok(prompt.includes('Comment 1 on src/export.ts, line 9:\n  -b();\n  +c();\nmika: Why\nc?\noctocat: It is faster.\n\nComment 3 on the whole'));
  const suggestion = `${'Please. '.repeat(200)}\n\n\`\`\`suggestion\n  a();\n  b();\n\`\`\``;
  const long = { comment: { talk: [by('mika', suggestion)] }, index: 0 };
  assert.ok(buildAnswerPrompt(pullRequest, [long], files, 50_000).prompt.includes(`mika: ${suggestion}\n`));
  assert.ok(prompt.includes('<file path="src/export.ts">\na();\nc();\n\n</file>\n\n<file path="src/other.ts">\nother();\n\n</file>'));
  assert.deepEqual(unseen, ['long.json']);
  assert.match(prompt, /which are not shown\nlong\.json/);
});

test('shows only the parts of a very long file that have comments', async () => {
  const text = Array.from({ length: 50_000 }, (_, index) => `line ${index + 1}`).join('\n');
  const at = (line: number) => ({ place: { path: 'long.ts', line, snippet: [] }, talk: [by('mika', 'Why?')] });
  const wanted = [at(1_000), at(1_200), at(40_000)].map((comment, index) => ({ comment, index }));
  const build = (maxCharacters: number) => buildAnswerPrompt(pullRequest, wanted, new Map([['long.ts', text]]), maxCharacters);
  const { prompt, unseen, tokens } = await fitPrompt(build, 20_000, fourCharactersPerToken);
  assert.ok(tokens <= 20_000, `${tokens} tokens`);
  assert.deepEqual(unseen, []);
  const shown = prompt.split('\n').filter(line => /^line \d+$|left out here/.test(line));
  assert.deepEqual(shown.filter((line, index) => /left/.test(line) || /left/.test(shown[index - 1] ?? '') || /left/.test(shown[index + 1] ?? '')), [
    '[Some lines are left out here.]', 'line 850', 'line 1350', '[Some lines are left out here.]', 'line 39850', 'line 40150', '[Some lines are left out here.]',
  ]);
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
  assert.throws(() => review([{ filename: 'logo.png', status: 'added', sha: '1' }])(100_000), { message });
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

test('gives Copilot a change and the docs', () => {
  const files = [
    { filename: 'src/export.ts', status: 'modified', sha: '1', patch: '@@ -1 +1 @@\n-a();\n+b();' },
    { filename: 'logo.png', status: 'added', sha: '2' },
  ];
  const pages = new Map([['README.md', '# Shop'], ['docs/exports.md', '# Exports\n\nOne file.']]);
  const { prompt, unseen } = buildDocsPrompt(pullRequest, files, pages, 100_000);
  assert.match(prompt, /# Title of the pull request\nExport orders\n\n# Its description\nAdds a CSV export\./);
  assert.ok(prompt.includes('## src/export.ts (modified)\n@@ -1 +1 @@\n-a();\n+b();'));
  assert.ok(prompt.includes('<page file="docs/exports.md">\n# Exports\n\nOne file.\n</page>'));
  assert.ok(prompt.includes('<page file="README.md">\n# Shop\n</page>'));
  assert.deepEqual(unseen, ['logo.png']);
});

test('keeps the pages that have the most to do with a change', async () => {
  const change = { filename: 'src/order-export.ts', status: 'modified', sha: '1', patch: '@@ -1 +1 @@\n-const maxRows = 10;\n+const maxRows = 20;' };
  const filler = 'The shop has many pages, and const is a word on all of them. ';
  const pages = new Map(Array.from({ length: 200 }, (_, index) => [`docs/page-${index}.md`, filler.repeat(20)]));
  pages.set('docs/limits.md', `${filler.repeat(20)}An export stops after maxRows rows.`);
  pages.set('docs/everything.md', `${filler.repeat(1_500)} export`);
  const { prompt, unseen, tokens } = await fitPrompt(
    maxCharacters => buildDocsPrompt(pullRequest, [change], pages, maxCharacters),
    20_000,
    fourCharactersPerToken,
  );
  assert.ok(tokens <= 20_000, `${tokens} tokens`);
  assert.ok(prompt.includes('<page file="docs/limits.md">'));
  assert.ok(prompt.indexOf('docs/limits.md') < prompt.indexOf('docs/page-'), 'the most important page comes first');
  assert.ok(unseen.includes('docs/everything.md'), 'a long page has some of the words by chance');
  assert.match(prompt, /# Other pages, which are not shown\n/);
});

test('says so when there is nothing to compare', () => {
  const pages = new Map([['README.md', '# Shop']]);
  assert.throws(() => buildDocsPrompt(pullRequest, [{ filename: 'logo.png', status: 'added', sha: '1' }], pages, 100_000), /can’t compare/);
  assert.throws(() => buildDocsPrompt(pullRequest, [file('a.ts', 1)], new Map([['README.md', 'x'.repeat(9_000)]]), 5_000), /can’t compare/);
});

test('gives Copilot the code for the first docs', () => {
  const files = [{ path: 'README.md', text: '# Shop' }, { path: 'src/app.ts', text: 'start();' }];
  const { prompt, unseen } = buildFirstDocsPrompt('octo/shop', ['README.md', 'logo.png', 'src/app.ts'], files, 10_000);
  assert.ok(prompt.includes('# Repository\nocto/shop\n\n# All files\nREADME.md\nlogo.png\nsrc/app.ts\n'));
  assert.ok(prompt.includes('<file path="README.md">\n# Shop\n</file>\n\n<file path="src/app.ts">\nstart();\n</file>'));
  assert.deepEqual(unseen, []);
  const long = [...files, ...['b', 'c'].map(name => ({ path: `src/${name}.ts`, text: 'x'.repeat(9_000) }))];
  assert.deepEqual(buildFirstDocsPrompt('octo/shop', ['README.md'], long, 2_000).unseen, ['src/c.ts']);
});

test('takes the first docs out of Copilot’s answer', () => {
  const page = (name: string, text: string) => `<page file="docs/${name}.md">\n${text}\n</page>`;
  const [readme, setup, architecture] = [page('README', '# Shop'), page('setup', '# Set up\n\n```sh\nnpm test\n```'), page('architecture', '# Architecture')];
  const whole = {
    pages: [
      { path: 'docs/README.md', text: '# Shop\n' },
      { path: 'docs/setup.md', text: '# Set up\n\n```sh\nnpm test\n```\n' },
      { path: 'docs/architecture.md', text: '# Architecture\n' },
    ],
    problems: [],
  };
  assert.deepEqual(readFirstDocs(`Here they are:\n\n${architecture}\n${readme}\n\n${setup}`), whole);
  assert.deepEqual(readFirstDocs([readme, setup, page('architecture', '```markdown\n# Architecture\n```')].join('\n')), whole);

  const cut = readFirstDocs(`${readme}\n<page file="docs/setup.md">\n# Set up\n\nYou ne`);
  assert.deepEqual(cut.pages.at(-1), { path: 'docs/setup.md', text: '# Set up\n\nYou ne\n' });
  assert.deepEqual(cut.problems, ['Copilot didn’t finish docs/setup.md.', 'Copilot left out docs/architecture.md.']);
  assert.deepEqual(readFirstDocs('I can’t do that.').pages, []);
  assert.deepEqual(readFirstDocs(page('../src/app', 'attack')).pages, [], 'there is no other page than these three');
});

const merged = (number: number, title: string, body: string | null, labels: string[] = []) => ({
  number,
  title,
  body,
  html_url: '',
  labels: labels.map(name => ({ name })),
  pull_request: { merged_at: '' },
});
const news = { name: 'octo/shop', readme: '# Shop\n', older: '', today: 'December 25, 2026', merged: [merged(41, 'Export orders', 'As a file.', ['feature', 'api'])] };

test('gives Copilot the merged pull requests for what is new', () => {
  const { prompt } = buildNewsPrompt(news, 100_000);
  assert.match(prompt, /The section looks like this\.[^]*## December 25, 2026\n\n### What you have to do\n/);
  assert.ok(prompt.includes('# The product\nocto/shop\n\n# Shop\n'));
  assert.ok(prompt.includes('## #41 Export orders\nLabels: feature, api\n\nAs a file.\n\nThat was everything.'));
  assert.doesNotMatch(prompt, /\{today\}|newest sections/);
  const folded = 'As a file.\r\n\r\n<!-- What did\r\nyou test? -->\r\n\r\n<details>\n<summary>Report</summary>\n\nLong\n</details>\r\n\r\nFixes #7.';
  const body = buildNewsPrompt({ ...news, merged: [merged(41, 'Export orders', folded)] }, 100_000).prompt;
  assert.ok(body.includes('## #41 Export orders\n\nAs a file.\n\nFixes #7.\n\nThat was everything.'), body);

  const next = buildNewsPrompt({ ...news, readme: '', older: '## 2.4.0\n\n- One' }, 100_000).prompt;
  assert.match(next, /Keep to their language[^]*today's date, which is December 25, 2026[^]*It has no README\.\n\n# The newest sections of the page\n\n## 2\.4\.0\n\n- One\n\n# Merged/);
  assert.doesNotMatch(next, /looks like this/);
});

test('fits what is new after a very busy time', async () => {
  const many = Array.from({ length: 1_000 }, (_, index) => merged(index, `Change ${index}`, index % 2 ? 'Short.' : 'Long. '.repeat(2_000)));
  const build = (maxCharacters: number) => buildNewsPrompt({ ...news, readme: 'Shop. '.repeat(9_000), merged: many }, maxCharacters);
  const { prompt, tokens } = await fitPrompt(build, 50_000, fourCharactersPerToken);
  assert.ok(tokens <= 50_000 && tokens > 40_000, `${tokens} tokens`);
  assert.equal(prompt.match(/^## #\d+ Change/gm)?.length, 1_000, 'every one is there');
  assert.equal(prompt.match(/^Short\.$/gm)?.length, 500, 'only the long ones get shorter');
});
