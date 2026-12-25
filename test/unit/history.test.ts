import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Memento } from 'vscode';
import { isRaised, openDismissed } from '../../src/history.ts';

const path = 'src/export.ts';
const crash = '`rows[0]` is undefined for a customer without orders, so the export throws. Please return an empty file then.';

test('notices a point that somebody has made before, in other words, too', () => {
  const known = [{ path, text: crash }];
  const again = 'Without orders, `rows[0]` is undefined and the export throws. Return an empty file for such a customer.';
  assert.ok(isRaised({ path, text: again }, known));
  assert.ok(!isRaised({ path: 'src/import.ts', text: again }, known), 'in another file');
  assert.ok(!isRaised({ path, text: 'Names with a comma break the columns, because no value has quotes around it.' }, known));
  const slow = 'For a customer with thousands of orders, the export takes minutes, because every order runs its own query. Please load them together.';
  assert.ok(!isRaised({ path, text: slow }, known), 'another problem of the same code');
  assert.ok(!isRaised({ path, text: again }, []));
});

test('isn’t misled by code, or by what tools fold in', () => {
  const code = '```suggestion\nconst header = Object.keys(rows[0] ?? {}).join(separator);\n```';
  const point = `Names with a comma break the columns, because no value has quotes around it.\n\n${code}`;
  assert.ok(!isRaised({ path, text: point }, [{ path, text: `${crash}\n\n${code}` }]));
  const everything = `${crash}\n<details>\n<summary>Prompt</summary>\n\n${point}\n</details>`;
  assert.ok(!isRaised({ path, text: point }, [{ path, text: everything }]));
  assert.ok(!isRaised({ path, text: 'Why this?' }, [{ path, text: 'Why this? It isn’t used.' }]), 'too short to tell');
});

test('remembers what a person has decided against', () => {
  let saved: Record<string, unknown> = {};
  const memory = {
    get: (key: string, other: unknown) => saved[key] ?? other,
    update: async (key: string, value: unknown) => void (saved = { ...saved, [key]: JSON.parse(JSON.stringify(value)) }),
  } as unknown as Memento;
  const dismissed = openDismissed(memory);
  assert.deepEqual(dismissed.read('shop/1'), []);
  dismissed.add('shop/1', [{ path, text: 'One' }]);
  dismissed.add('shop/2', [{ path, text: 'Other' }]);
  dismissed.add('shop/1', [{ path, text: 'One' }, { path, text: 'Two' }]);
  assert.deepEqual(dismissed.read('shop/1').map(({ text }) => text), ['One', 'Two']);

  // It doesn't grow forever. What was used last stays.
  for (let index = 0; index < 99; index++) {
    dismissed.add(`other/${index}`, [{ path, text: 'x' }]);
  }
  assert.deepEqual(dismissed.read('shop/2'), []);
  assert.equal(dismissed.read('shop/1').length, 2);
});
