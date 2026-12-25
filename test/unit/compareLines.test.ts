import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignLines, compareLines } from '../../webview/compareLines.ts';

test('shows only what changes', () => {
  const show = (before: string, after: string) =>
    compareLines(before, after).map(({ kind, text }) => ({ added: '+', removed: '-', unchanged: ' ' })[kind] + text);
  assert.deepEqual(show('a\nb\nc\nd\ne', 'a\nb\nX\nd\ne'), [' b', '-c', '+X', ' d']);
  assert.deepEqual(show('a\nb', 'a\nb\nc'), [' b', '+c']);
  assert.deepEqual(show('a\na', 'a'), [' a', '-a']);
  assert.deepEqual(show('a\r\nb\r\n', 'a\nc\n'), [' a', '-b', '+c']);
  assert.deepEqual(show('', 'a\n\nb\n'), ['+a', '+', '+b']);
  assert.deepEqual(show('a', ''), ['-a']);
  assert.deepEqual(show('a\nb\nc\nd', 'a\nX\nc\nY'), [' a', '-b', '+X', ' c', '-d', '+Y'], 'what stays in between');
});

test('finds the fewest changes between two versions', () => {
  /** The textbook way: slow, but too simple to be wrong. */
  const countChanges = (old: string[], now: string[]): number => {
    const common = Array.from({ length: old.length + 1 }, () => new Array<number>(now.length + 1).fill(0));
    for (let i = old.length - 1; i >= 0; i--) {
      for (let j = now.length - 1; j >= 0; j--) {
        common[i][j] = old[i] === now[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
      }
    }
    return old.length + now.length - 2 * common[0][0];
  };
  // Always the same numbers, so that a failure happens again.
  let seed = 7;
  const random = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
  for (let round = 0; round < 3_000; round++) {
    const letters = 1 + random(6);
    const [old, now] = [0, 1].map(() => Array.from({ length: random(15) }, () => 'abcdef'[random(letters)]));
    const lines = alignLines(old, now);
    const version = (other: string) => lines.filter(({ kind }) => kind !== other).map(({ text }) => text);
    assert.deepEqual([version('added'), version('removed')], [old, now]);
    assert.equal(lines.filter(({ kind }) => kind !== 'unchanged').length, countChanges(old, now), `${old} to ${now}`);
  }
});

test('doesn’t get stuck on long texts that have nothing in common', () => {
  const [old, now] = ['old', 'new'].map(name => Array.from({ length: 20_000 }, (_, index) => `${name} ${index}`));
  const lines = alignLines(old, now);
  assert.equal(lines.filter(({ kind }) => kind === 'removed').length, 20_000);
  assert.equal(lines.filter(({ kind }) => kind === 'added').length, 20_000);
});
