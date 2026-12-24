import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCode, parsePatch, undoPatch } from '../../src/diff.ts';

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
