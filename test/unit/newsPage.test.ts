import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSection, findNewsPage, readCovered, readNewestSections, readSection } from '../../src/newsPage.ts';
import { findMentions, linkMentions } from '../../webview/mentions.ts';

const until = '2026-12-20T10:00:00Z';
const covers = (moment: string) =>
  `<!-- Covers everything that was merged until ${moment}. Copilot PR Review starts there the next time. -->`;

test('finds the page that tells what is new', () => {
  for (const path of ['docs/whats-new.md', 'docs/Whatsnew.md', "docs/what's-new.md", 'docs/changelog.md', 'docs/CHANGE-LOG.md', 'docs/release-notes.md']) {
    assert.equal(findNewsPage(['docs/README.md', path, 'docs/setup.md']), path);
  }
  // The first two are not for the website, and the others are about something else.
  assert.equal(findNewsPage(['CHANGELOG.md', 'packages/a/docs/changelog.md', 'docs/releases.md', 'docs/news/README.md']), 'docs/whats-new.md');
});

test('starts a page, and puts every new section on top', () => {
  const first = addSection('', '## December 5\n\n- One\n', '2026-12-05T10:00:00Z');
  assert.equal(first, `# What’s new\n\n${covers('2026-12-05T10:00:00Z')}\n\n## December 5\n\n- One\n`);
  const second = addSection(first, '## December 20\n\n- Two', until);
  assert.equal(second, `# What’s new\n\n${covers(until)}\n\n## December 20\n\n- Two\n\n## December 5\n\n- One\n`);
  assert.equal(readCovered(second), until);
});

test('continues a page that somebody has written by hand', () => {
  const page = '# Changelog\r\n\r\nAll changes.\r\n\r\n## 2.4.0\r\n\r\n- One\r\n';
  assert.equal(readCovered(page), undefined);
  assert.equal(addSection(page, '## 2.5.0\n\n- Two', until), `# Changelog\n\nAll changes.\n\n${covers(until)}\n\n## 2.5.0\n\n- Two\n\n## 2.4.0\n\n- One\n`.replaceAll('\n', '\r\n'));
  assert.equal(addSection('# Changelog\n\nNothing yet.\n', '## 1.0\n\n- One', until), `# Changelog\n\nNothing yet.\n\n${covers(until)}\n\n## 1.0\n\n- One\n`);
  // Whatever somebody has done to the remark, it must not end up in a search.
  assert.equal(readCovered(covers('last week')), undefined);
});

test('shows Copilot only the newest sections', () => {
  assert.equal(readNewestSections('# News\n\nIntro\n\n## Two\n\n- b\n\n## One\n\n- a\n'), '## Two\n\n- b\n\n## One\n\n- a\n');
  assert.equal(readNewestSections(`# News\n\n## Long\n\n${'x'.repeat(9_000)}`).length, 3_000);
  assert.equal(readNewestSections('# News\n\nNothing yet.\n'), '');
  // Otherwise, Copilot would make up links in the new section, too.
  assert.equal(readNewestSections('## Two\n\n- b ([#4](https://git.example.com/4), [#5](https://git.example.com/5))'), '## Two\n\n- b (#4, #5)');
});

test('takes a section out of Copilot’s answer', () => {
  const section = '## December 20\n\n### New\n\n- One (#1)';
  assert.equal(readSection(`\n${section}\n`, 'today'), section);
  assert.equal(readSection(`\`\`\`markdown\n${section}\n\`\`\``, 'today'), section);
  assert.equal(readSection(`Here is the section:\n\n${section}`, 'today'), section);
  assert.equal(readSection('- One (#1)', 'today'), '## today\n\n- One (#1)');
});

test('finds pull requests by their numbers, and links to them', () => {
  const sources = [41, 43].map(number => ({ number, title: '', url: `https://git.example.com/pull/${number}` }));
  const text = '- One (#41, #43)\n- Two (#7) with #430, C#41, a/b#41, &#41; and ##41';
  assert.deepEqual(findMentions(text), [41, 43, 7, 430]);
  const linked = linkMentions(text, sources);
  assert.match(linked, /^- One \(\[#41\]\(https:\/\/git\.example\.com\/pull\/41\), \[#43\]\(https:\/\/git\.example\.com\/pull\/43\)\)\n- Two \(#7\) with #430, C#41, /);
  assert.equal(linkMentions(linked, sources), linked);
  // Copilot can write links itself, even wrong ones.
  assert.deepEqual(findMentions('One ([#41](https://example.com/issues/41))'), [41]);
  assert.equal(linkMentions('One ([#41](https://example.com/issues/41))', sources), 'One ([#41](https://git.example.com/pull/41))');
});
