import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEdits, isDocsPage, readEdits, writeComment } from '../../src/docsEdits.ts';
import { compareLines } from '../../webview/compareLines.ts';

const orders = '# Orders\n\nThe export holds all orders.\nIt is a CSV file.\n\n## Limits\n\nOne export a day.\n';
const pages = new Map([
  ['docs/orders.md', orders],
  ['README.md', '# Shop\r\n\r\nRun it.\r\nRun it.\r\n'],
]);
const summary = { summary: 'One page needs an edit.' };
const lines = (...objects: object[]) => objects.map(object => JSON.stringify(object)).join('\n');
const since = {
  file: 'docs/orders.md',
  old: 'The export holds all orders.',
  new: 'The export holds all orders, or only those after `since`.',
  reason: 'It can start at a date now.',
};
const newPage = { file: 'docs/guide/exports.md', new: '\n# Exports\n\nRun `export`.', reason: 'No page has it.' };

test('reads Copilot’s edits, and finds their places', () => {
  const { edits, unplaced, isComplete, summary: text } = readEdits(lines(since, newPage, summary), pages);
  assert.deepEqual(edits, [
    { path: 'docs/orders.md', reason: since.reason, before: since.old, after: since.new },
    { path: 'docs/guide/exports.md', reason: newPage.reason, before: '', after: '# Exports\n\nRun `export`.\n' },
  ]);
  assert.deepEqual([unplaced, isComplete, text], [0, true, summary.summary]);
});

test('finds a passage even if Copilot broke its lines in other places', () => {
  const quote = { ...since, old: 'The export holds all\n  orders. It is a CSV file.\n' };
  const [edit] = readEdits(lines(quote, summary), pages).edits;
  assert.equal(edit.before, 'The export holds all orders.\nIt is a CSV file.');
});

test('uses no edit without a clear place', () => {
  const useless = {
    'not on the page': { ...since, old: 'The export holds no orders.' },
    'there twice': { ...since, file: 'README.md', old: 'Run it.' },
    'no such page': { ...since, file: 'docs/gone.md' },
    'a new page that is there already': { ...newPage, file: 'docs/orders.md' },
    'a new page outside of the docs': { ...newPage, file: 'src/exports.md' },
    'a new page that leaves the docs': { ...newPage, file: 'docs/../src/exports.md' },
    'not a page': { ...newPage, file: 'docs/site/viewer.js' },
    'the menu': { ...newPage, file: 'docs/SUMMARY.md' },
    'an empty new page': { ...newPage, new: ' ' },
  };
  for (const [name, edit] of Object.entries(useless)) {
    const { edits, unplaced } = readEdits(lines(edit, summary), pages);
    assert.deepEqual([edits, unplaced], [[], 1], name);
  }
});

test('notices an answer that broke off', () => {
  const whole = lines(since, newPage, summary);
  assert.equal(readEdits(whole.slice(0, whole.indexOf('# Exports')), pages).isComplete, false);
  assert.equal(readEdits(lines(since), pages).isComplete, false, 'without the summary at the end');
  assert.equal(readEdits(lines({ file: 'docs/orders.md', old: 1 }, summary), pages).isComplete, false);
  assert.deepEqual(readEdits(lines(summary), pages), { edits: [], unplaced: 0, isComplete: true, summary: summary.summary });
});

test('makes the new versions of pages', () => {
  const edit = (path: string, before: string, after: string) => ({ path, before, after, reason: '' });
  const files = applyEdits(
    [
      edit('docs/orders.md', 'One export a day.', 'Two exports\na day.'),
      edit('docs/new.md', '', '# New\n'),
      edit('docs/orders.md', 'The export holds all orders.\n', ''),
      edit('README.md', '# Shop', '# Shop\n\nIt sells $& and $1.'),
    ],
    pages,
  );
  assert.deepEqual(files, [
    { path: 'docs/orders.md', content: '# Orders\n\nIt is a CSV file.\n\n## Limits\n\nTwo exports\na day.\n' },
    { path: 'docs/new.md', content: '# New\n' },
    { path: 'README.md', content: '# Shop\r\n\r\nIt sells $& and $1.\r\n\r\nRun it.\r\nRun it.\r\n' },
  ]);
  const overlap = [edit('docs/orders.md', 'holds all orders.\nIt is', ''), edit('docs/orders.md', 'It is a CSV file.', '')];
  assert.throws(() => applyEdits(overlap, pages), /change the same passage in docs\/orders\.md/);
  assert.throws(() => applyEdits([edit('docs/orders.md', 'Gone.', '')], pages), /docs\/orders\.md has changed/);
});

test('shows only what changes', () => {
  const show = (before: string, after: string) =>
    compareLines(before, after).map(({ kind, text }) => ({ added: '+', removed: '-', unchanged: ' ' })[kind] + text);
  assert.deepEqual(show('a\nb\nc\nd\ne', 'a\nb\nX\nd\ne'), [' b', '-c', '+X', ' d']);
  assert.deepEqual(show('a\nb', 'a\nb\nc'), [' b', '+c']);
  assert.deepEqual(show('a\na', 'a'), [' a', '-a']);
  assert.deepEqual(show('a\r\nb\r\n', 'a\nc\n'), [' a', '-b', '+c']);
  assert.deepEqual(show('', 'a\n\nb\n'), ['+a', '+', '+b']);
  assert.deepEqual(show('a', ''), ['-a']);
});

test('writes a comment that GitHub shows as a comparison', () => {
  const { edits } = readEdits(lines(since, { ...newPage, new: '# Exports\n\n```\nexport\n```' }), pages);
  const comment = writeComment(edits, path => `https://github.com/octo/shop/blob/abc/${path}`);
  assert.equal(
    comment,
    `The docs may need an edit because of this pull request:

**[docs/orders.md](https://github.com/octo/shop/blob/abc/docs/orders.md)**: It can start at a date now.

\`\`\`diff
- The export holds all orders.
+ The export holds all orders, or only those after \`since\`.
\`\`\`

**A new page, docs/guide/exports.md**: No page has it.

<details>
<summary>Show the page</summary>

\`\`\`\`md
# Exports

\`\`\`
export
\`\`\`
\`\`\`\`

</details>`,
  );
});

test('knows which files are docs', () => {
  for (const path of ['README.md', 'readme.rst', 'docs/a.md', 'docs/a/b.mdx', 'docs/index.adoc']) {
    assert.ok(isDocsPage(path), path);
  }
  for (const path of ['src/README.md', 'CHANGELOG.md', 'docs/SUMMARY.md', 'docs/a.png', 'docs/site/viewer.js']) {
    assert.ok(!isDocsPage(path), path);
  }
});
