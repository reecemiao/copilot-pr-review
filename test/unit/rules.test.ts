import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addRule } from '../../src/rules.ts';

test('starts a file with rules, and adds to it', () => {
  const first = addRule('', 'Don’t report\n  missing tests. ');
  assert.match(first, /^# Review rules\n\nCopilot PR Review follows these rules [^\n]*\n\n- Don’t report missing tests\.\n$/);
  assert.equal(addRule(first, 'Two'), `${first}- Two\n`);
});

test('adds to whatever a team has written', () => {
  assert.equal(addRule('* One\n* Two\n\n', 'Three'), '* One\n* Two\n- Three\n');
  assert.equal(addRule('- One\n  goes on', 'Two'), '- One\n  goes on\n- Two\n');
  assert.equal(addRule('Be kind.\n', 'Two'), 'Be kind.\n\n- Two\n');
});
