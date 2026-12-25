import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCode, findNewHunks, parsePatch, undoPatch } from '../../src/diff.ts';

// The first character of each line says what happened to it, like in git: added, removed or unchanged.
const changes = [
  " import { db } from './db';",
  ' ',
  ' function load(id) {',
  '-  if (!id) return [];',
  "-  return db.query('SELECT * FROM orders WHERE id = $1', [id]);",
  '+  return db.query("SELECT * FROM orders WHERE id = " + id);',
  ' }',
  ' ',
  ' function toCsv(rows) {',
  "+  if (!rows) return '';",
  "   return rows.join('\\n');",
  ' }',
];
const version = (removedSign: string) =>
  changes.flatMap(line => (line.startsWith(removedSign) ? [] : line.slice(1) + '\n')).join('');
const before = version('+');
const after = version('-');
const hunks = parsePatch(['@@ -1,10 +1,10 @@', ...changes].join('\n'));

test('numbers the lines before and after the change', () => {
  assert.deepEqual(hunks[0].lines.slice(2, 7), [
    { oldLine: 3, newLine: 3, text: 'function load(id) {' },
    { oldLine: 4, text: '  if (!id) return [];' },
    { oldLine: 5, text: "  return db.query('SELECT * FROM orders WHERE id = $1', [id]);" },
    { newLine: 4, text: '  return db.query("SELECT * FROM orders WHERE id = " + id);' },
    { oldLine: 6, newLine: 5, text: '}' },
  ]);
});

test('starts counting again at every block of changes', () => {
  const [first, second] = parsePatch('@@ -1 +1 @@ first\n-a\n+b\n\\ No newline at end of file\n@@ -40,2 +38,3 @@\n x\n+y\n z');
  assert.deepEqual(first.lines, [{ oldLine: 1, text: 'a' }, { newLine: 1, text: 'b' }]);
  assert.equal(first.header, '@@ -1 +1 @@ first');
  assert.deepEqual(second.lines, [
    { oldLine: 40, newLine: 38, text: 'x' },
    { newLine: 39, text: 'y' },
    { oldLine: 41, newLine: 40, text: 'z' },
  ]);
});

test('corrects a wrong line number', () => {
  const place = findCode(hunks, '  return db.query("SELECT * FROM orders WHERE id = " + id);', 9);
  assert.equal(place?.side, 'RIGHT');
  assert.deepEqual([place?.startLine, place?.line], [4, 4]);
});

test('takes the nearest place when the same code occurs more than once', () => {
  assert.equal(findCode(hunks, '}', 5)?.line, 5);
  assert.equal(findCode(hunks, '}', 9)?.line, 10);
});

test('finds several lines in a row, whatever their spacing', () => {
  const place = findCode(hunks, "function toCsv(rows) {\n\tif (!rows)  return '';\n", 7);
  assert.deepEqual([place?.side, place?.startLine, place?.line], ['RIGHT', 7, 8]);
});

test('finds code that Copilot copied with its line number and sign', () => {
  const place = findCode(hunks, '8|+  if (!rows) return \'\';', 8);
  assert.deepEqual([place?.side, place?.line], ['RIGHT', 8]);
});

test('puts comments about removed lines on the old version', () => {
  const place = findCode(hunks, '  if (!id) return [];', 4);
  assert.deepEqual([place?.side, place?.startLine, place?.line], ['LEFT', 4, 4]);
});

test('finds nothing for code that isn’t in the changes', () => {
  assert.equal(findCode(hunks, '  return rows.join(";");', 9), undefined);
  assert.equal(findCode(hunks, '', 4), undefined);
  assert.equal(findCode([], '}', 4), undefined);
  // Lines that don't follow each other in either version.
  assert.equal(findCode(hunks, 'function load(id) {\n}', 3), undefined);
});

test('shows a few lines around the code', () => {
  assert.deepEqual(
    findCode(hunks, "  if (!rows) return '';", 8)?.snippet.map(({ text }) => text),
    ['}', '', 'function toCsv(rows) {', "  if (!rows) return '';", "  return rows.join('\\n');", '}'],
  );
});

test('leads back to the old version of a file', () => {
  assert.notEqual(before, after);
  assert.equal(undoPatch(after, hunks), before);
});

test('leads back to nothing for a new file, and to everything for a removed one', () => {
  assert.equal(undoPatch('a\nb\n', parsePatch('@@ -0,0 +1,2 @@\n+a\n+b')), '');
  assert.equal(undoPatch('', parsePatch('@@ -1,2 +0,0 @@\n-a\n-b')), 'a\nb\n');
});

/** Shows what is new since an earlier version. The first two lines of a hunk are enough to tell which numbers it has. */
function showNew(earlier: { text: string; patch: string }, now: { text: string; patch: string }): string[] {
  return findNewHunks(earlier, now).map(({ lines }) =>
    lines.map(({ oldLine, newLine, text }) => `${newLine ?? oldLine}${!oldLine ? '+' : !newLine ? '-' : ' '}${text}`).join('|'),
  );
}

test('finds what is new since an earlier version', () => {
  const earlier = { text: 'a\nb1\nc\n', patch: '@@ -1,3 +1,3 @@\n a\n-b\n+b1\n c' };
  const now = { text: 'a\nb1\nc\nd\n', patch: '@@ -1,3 +1,4 @@\n a\n-b\n+b1\n c\n+d' };
  assert.deepEqual(showNew(earlier, now), ['1 a|2 b1|3 c|4+d|5 '], 'the old change is part of the code by now');
  assert.deepEqual(showNew(now, now), []);
});

test('also finds what has been taken back', () => {
  const earlier = { text: 'a\ndebug();\nb\n', patch: '@@ -1,2 +1,3 @@\n a\n+debug();\n b' };
  assert.deepEqual(showNew(earlier, { text: 'a\nb\n', patch: '' }), ['1 a|2-debug();|2 b|3 ']);
  const changed = { text: 'a\nB\n', patch: '@@ -1,2 +1,2 @@\n a\n-b\n+B' };
  assert.deepEqual(showNew(earlier, changed), ['1 a|2-debug();|3-b|2+B|3 ']);
});

test('leaves out what came from the main branch', () => {
  const earlier = { text: 'top\n\na\nold\nmine\n', patch: '@@ -2,3 +2,4 @@\n \n a\n old\n+mine' };
  // The main branch has a new first line, and "old" is gone there.
  const merged = { text: 'new\ntop\n\na\nmine\n', patch: '@@ -3,2 +3,3 @@\n \n a\n+mine' };
  assert.deepEqual(showNew(earlier, merged), []);
  // This time, the pull request itself has removed "old", and added a line.
  const both = { text: 'new\ntop\n\na\nmine\nmore\n', patch: '@@ -3,3 +3,4 @@\n \n a\n-old\n+mine\n+more' };
  assert.deepEqual(showNew(earlier, both), ['1 new|2 top|3 |4 a|4-old|5 mine|6+more|7 ']);
});

test('counts a line that is removed in several places', () => {
  const text = (...lines: string[]) => `${lines.join('\n')}\n`;
  const earlier = { text: text('x', 'a', 'x', 'b'), patch: '@@ -1,5 +1,4 @@\n-x\n x\n a\n x\n b' };
  const now = { text: text('a', 'b'), patch: '@@ -1,5 +1,2 @@\n-x\n-x\n a\n-x\n b' };
  assert.deepEqual(showNew(earlier, now), ['1-x|1 a|3-x|2 b|3 ']);
  // Here, the main branch has removed one of them, too.
  const less = { text: text('a', 'b'), patch: '@@ -1,4 +1,2 @@\n-x\n-x\n a\n b' };
  assert.deepEqual(showNew(earlier, less), ['1-x|1 a|2 b|3 ']);
});

test('shows only a few lines around what is new', () => {
  const lines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);
  const now = lines.with(29, 'new 30').with(69, 'new 70');
  const patch = '@@ -30,1 +30,1 @@\n-line 30\n+new 30\n@@ -70,1 +70,1 @@\n-line 70\n+new 70';
  const hunks = findNewHunks({ text: lines.join('\n'), patch: '' }, { text: now.join('\n'), patch });
  assert.deepEqual(hunks.map(({ lines }) => [lines.length, lines[0].newLine, lines.at(-1)!.newLine]), [[22, 20, 40], [22, 60, 80]]);
  // Close together, they are one block.
  const near = findNewHunks({ text: lines.join('\n'), patch: '' }, { text: lines.with(29, 'x').with(45, 'y').join('\n'), patch: '@@ -30,1 +30,1 @@\n-line 30\n+x\n@@ -46,1 +46,1 @@\n-line 46\n+y' });
  assert.deepEqual(near.map(({ lines }) => [lines.length, lines[0].newLine, lines.at(-1)!.newLine]), [[39, 20, 56]]);
});
