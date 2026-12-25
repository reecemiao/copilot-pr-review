import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addToMenu,
  findMissing,
  findPictures,
  findUnlisted,
  inspectDocs,
  makeMenu,
  readMenu,
  titleOf,
} from '../../src/docsFolder.ts';

const ownPage = '<meta name="generator" content="Copilot PR Review">';
const site = [
  { path: 'index.html', content: ownPage },
  { path: '.nojekyll', content: '' },
  { path: 'site/version.txt', content: '0.4.0\n' },
  { path: 'site/viewer.js', content: 'view();' },
];
/** What the check says about a folder with these files. */
const inspect = (files: Record<string, string>) => inspectDocs(Object.keys(files), async path => files[path]);
const missingIn = (files: Record<string, string>) => findMissing(Object.keys(files), async path => files[path], site, 'shop');

test('recognizes every kind of docs folder', async () => {
  const page = { 'docs/README.md': '# Shop' };
  assert.deepEqual(await inspect({ 'README.md': '', 'src/docs/a.md': '' }), { kind: 'missing' });
  assert.deepEqual(await inspect(page), { kind: 'undecided' });
  assert.deepEqual(await inspect({ ...page, 'docs/index.html': ownPage }), { kind: 'ours' });
  assert.deepEqual(await inspect({ ...page, 'docs/site/viewer.js': '' }), { kind: 'ours' }, 'somebody deleted index.html');

  const tools: Record<string, string> = {
    'mkdocs.yml': 'MkDocs',
    'docs/en/mkdocs.yml': 'MkDocs',
    'docusaurus.config.js': 'Docusaurus',
    'website/docusaurus.config.ts': 'Docusaurus',
    'docs/conf.py': 'Sphinx',
    'docs/source/conf.py': 'Sphinx',
    'docs/_config.yml': 'Jekyll',
    '_config.yml': 'Jekyll',
    'docs/.vitepress/config.ts': 'VitePress',
    'docs/index.html': '',
    'docs/CNAME': '',
  };
  for (const [sign, tool] of Object.entries(tools)) {
    assert.deepEqual(await inspect({ ...page, [sign]: '<h1>Shop</h1>' }), { kind: 'other', tool, sign });
  }
  for (const other of ['conf.py', 'src/index.html', 'docs/api/index.html', 'examples/a/docusaurus.config.js']) {
    assert.deepEqual(await inspect({ ...page, [other]: '' }), { kind: 'undecided' }, other);
  }
});

test('lists what a website needs, and only that', async () => {
  const missing = await missingIn({ 'src/a.ts': '' });
  assert.deepEqual(missing.map(({ path }) => path), [
    'docs/README.md',
    'docs/SUMMARY.md',
    'docs/index.html',
    'docs/.nojekyll',
    'docs/site/version.txt',
    'docs/site/viewer.js',
  ]);
  assert.match(missing[0].content, /^# shop docs\n/);
  assert.match(missing[1].content, /\n- \[shop docs\]\(README\.md\)\n$/);

  const complete: Record<string, string> = Object.fromEntries(missing.map(({ path, content }) => [path, content]));
  assert.deepEqual(await missingIn(complete), []);
  const { 'docs/SUMMARY.md': _, ...withoutMenu } = complete;
  assert.deepEqual((await missingIn(withoutMenu)).map(({ path }) => path), ['docs/SUMMARY.md']);
});

test('replaces old scripts, but not newer ones or what people wrote', async () => {
  const files = {
    'docs/README.md': '# My own text',
    'docs/SUMMARY.md': '- [My own order](README.md)',
    'docs/index.html': `${ownPage}<title>My own name</title>`,
    'docs/.nojekyll': '',
    'docs/site/version.txt': '0.4.0\r\n',
    'docs/site/viewer.js': 'changed();',
  };
  const pathsWith = async (changes: object) => (await missingIn({ ...files, ...changes })).map(({ path }) => path);
  const scripts = ['docs/site/version.txt', 'docs/site/viewer.js'];
  assert.deepEqual(await pathsWith({}), []);
  assert.deepEqual(await pathsWith({ 'docs/site/version.txt': '0.3.9' }), scripts);
  assert.deepEqual(await pathsWith({ 'docs/site/version.txt': '0.10.0' }), [], 'ten is more than four');
  const { 'docs/site/viewer.js': _, ...incomplete } = files;
  assert.deepEqual((await missingIn(incomplete)).map(({ path }) => path), scripts);
});

test('finds the title of a page', () => {
  const titles: Record<string, string> = {
    '# Set up\n\nText': 'Set up',
    'Text\n\n## First part ##\r\n\n# Later': 'First part',
    'Set up\n======\n': 'Set up',
    '\uFEFF# Set up': 'Set up',
    '---\ntitle: "Set up"\nsidebar_position: 1\n---\n\n# Something else': 'Set up',
    '---\r\nsidebar_position: 1\r\n---\r\n\r\n# Set up': 'Set up',
    '```sh\n# not a heading\n```\n\n# Set up': 'Set up',
    '<h1 align="center"><img src="a.png"> Set up</h1>': 'Set up',
    '# ![Logo](a.png)\n\n# The [shop](https://example.com) [beta]': 'The shop \\[beta\\]',
    'No heading': 'set-up',
  };
  for (const [markdown, title] of Object.entries(titles)) {
    assert.equal(titleOf(markdown, 'guide/set-up.md'), title);
  }
});

const pages = ['guide/10-last.md', 'order exports.md', 'guide/2-second.md', 'README.md', 'api/v2/orders.md', 'api/README.md'];
const menu = `- [README](README.md)
- [order exports](order%20exports.md)
- api
  - [README](api/README.md)
  - v2
    - [orders](api/v2/orders.md)
- guide
  - [2-second](guide/2-second.md)
  - [10-last](guide/10-last.md)
`;

test('makes a menu from folders and titles', () => {
  const made = makeMenu(pages.map(path => ({ path, title: path.replace(/^.*\/|\.md$/g, '') })));
  assert.ok(made.endsWith(`-->\n\n${menu}`), made);
  assert.deepEqual(readMenu(made).sort(), pages.toSorted());
});

test('adds pages to a menu without changing the rest', () => {
  const added = addToMenu(menu, [
    { path: 'api/refunds.md', title: 'Refunds' },
    { path: 'faq.md', title: 'FAQ' },
    { path: 'ops/on-call.md', title: 'On call' },
    { path: 'ops/alerts.md', title: 'Alerts' },
  ]);
  assert.equal(
    added,
    menu
      .replace('(order%20exports.md)\n', '$&- [FAQ](faq.md)\n')
      .replace('    - [orders](api/v2/orders.md)\n', '$&')
      .replace('  - v2\n', '  - [Refunds](api/refunds.md)\n$&') +
      '- ops\n  - [On call](ops/on-call.md)\n  - [Alerts](ops/alerts.md)\n',
  );
  assert.equal(addToMenu('* [A](a.md)\r\n', [{ path: 'b.md', title: 'B' }]), '* [A](a.md)\r\n* [B](b.md)\r\n');
  assert.equal(addToMenu('1. [A](a/a.md)\n   1. [C](c.md)\n', [{ path: 'a/b.md', title: 'B' }]), '1. [A](a/a.md)\n   1. [C](c.md)\n1. [B](a/b.md)\n');
});

test('finds the pages that the menu leaves out', async () => {
  const files: Record<string, string> = {
    'docs/SUMMARY.md': '- [Start](README.md)\n- [Set up](guide/set%20up.md#tools)\n- [GitHub](https://github.com/x.md)',
    'docs/README.md': '',
    'docs/guide/set up.md': '',
    'docs/faq.md': '# Questions',
    'docs/spec.pdf': '',
  };
  const read = async (path: string) => files[path];
  assert.deepEqual(await findUnlisted(Object.keys(files), read), [{ path: 'faq.md', title: 'Questions' }]);
  assert.deepEqual(await findUnlisted(['docs/faq.md'], read), [], 'without a menu, none is left out');
});

test('finds only the pictures that a page shows', () => {
  const markdown = `![Flow](images/flow.png "How it works") ![](../logo.svg) ![Badge](https://example.com/badge.svg)
<img width="20" src="../images/box%20one.png"> ![Data](data.csv) <video controls src="tour.mp4"></video>
[Budget](images/budget.xlsx) [budget]: budget.xlsx

[plan]: budget.xlsx
[flow]: ./images/other.gif

\`\`\`md
![Example](example.png)
\`\`\`
![Outside](../../secret.png) ![Top](/docs/top.png)`;
  assert.deepEqual(findPictures(markdown, 'guide/exports.md'), [
    'guide/images/flow.png',
    'logo.svg',
    'images/box one.png',
    'guide/tour.mp4',
    'guide/images/other.gif',
    'top.png',
  ]);
});
