import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDrafts } from '../../src/drafts.ts';

const code = `function total(items) {
  debug(items);
  if (items.length) {
    return sum(items);
  }
  log();
  log();
}
`;
const files = new Map([['src/total.js', code], ['src/win.js', 'a();\r\n  b();\r\nc();\r\n']]);
const lines = (...objects: object[]) => objects.map(object => JSON.stringify(object)).join('\n');
const commit = { commit: 'Handle empty orders' };
const change = (old: string, after: string, more = {}) => ({ comment: 1, file: 'src/total.js', old, new: after, ...more });
/** Returns what a change replaces, and with what. */
const place = (old: string, after: string, more = {}) => {
  const { fix, isIncomplete } = readDrafts(lines(change(old, after, more), commit), 1, files).drafts[0];
  assert.equal(isIncomplete, fix.length === 0);
  return fix.map(({ before, after }) => [before, after])[0];
};

test('reads a fix and a reply for each comment', () => {
  const answer = lines(
    change('    return sum(items);', '    return sum(items) ?? 0;'),
    { comment: 1, reply: 'It returns 0 now.\n' },
    change('  debug(items);', ''),
    { comment: '3', reply: 'That is on purpose.' },
    commit,
  );
  assert.deepEqual(readDrafts(answer, 3, files), {
    drafts: [
      {
        fix: [
          { path: 'src/total.js', before: '    return sum(items);', after: '    return sum(items) ?? 0;', line: 4 },
          { path: 'src/total.js', before: '  debug(items);\n', after: '', line: 2 },
        ],
        isIncomplete: false,
        reply: 'It returns 0 now.',
      },
      { fix: [], isIncomplete: false, reply: '' },
      { fix: [], isIncomplete: false, reply: 'That is on purpose.' },
    ],
    message: commit.commit,
    isComplete: true,
  });
});

test('keeps the indentation of the file', () => {
  const whole = ['    return sum(items);', '    if (a) {\n      b();\n    }'];
  assert.deepEqual(place(whole[0], whole[1]), whole);
  assert.deepEqual(place('return sum(items);', 'if (a) {\n  b();\n}'), whole, 'one line without the spaces in front of it');
  assert.deepEqual(
    place('if (items.length) {\n  return sum(items);\n}', 'if (items.length) {\n  return 1;\n}'),
    ['  if (items.length) {\n    return sum(items);\n  }', '  if (items.length) {\n    return 1;\n  }'],
    'several lines without them',
  );
  // Only the first line lacks them. Then the others are right already.
  assert.deepEqual(place('if (items.length) {\n    return sum(items);', 'if (a) {\n    return 1;'), [
    'if (items.length) {\n    return sum(items);',
    'if (a) {\n    return 1;',
  ]);
  assert.deepEqual(place('sum(items)', 'add(items)'), ['sum(items)', 'add(items)'], 'a part of a line');
});

test('finds the right one of several lines that are alike', () => {
  const text = 'run(); // twice\nrun();\nif (a) {\n  run();\n  stop();\n  }\n  }\n  }\n';
  const find = (old: string, after: string) => {
    const { fix } = readDrafts(lines(change(old, after, { file: 'a.js' }), commit), 1, new Map([['a.js', text]])).drafts[0];
    return fix.map(({ line, before, after }) => [line, text.replace(before, () => after)])[0];
  };
  assert.deepEqual(find('run();', 'walk();'), [2, text.replace('\nrun();', '\nwalk();')], 'a part of the first line, too');
  assert.deepEqual(find('  run();', '  walk();'), [4, text.replace('  run();', '  walk();')]);
  assert.deepEqual(find('run();', ''), [2, text.replace('run();\nif', 'if')]);
  assert.deepEqual(find('run();\n  stop();', ''), [4, text.replace('  run();\n  stop();\n', '')]);
  assert.equal(find('  }\n  }', '  }'), undefined, 'two places that overlap');
});

test('adds the spaces that only the first line lacks', () => {
  const text = 'a {\r\n    b();\r\n    c();\r\n  }\r\n';
  const find = (old: string, after: string) =>
    readDrafts(lines(change(old, after, { file: 'a.js' }), commit), 1, new Map([['a.js', text]])).drafts[0].fix[0].after;
  assert.equal(find('b();', 'x();\n    b();'), '    x();\n    b();');
  assert.equal(find('b();', 'if (x) {\n  b();\n}'), '    if (x) {\n      b();\n    }');
  assert.equal(find('c();\n  }', 'c();\n    d();\n  }'), 'c();\n    d();\n  }');
});

test('leaves no empty line where code goes', () => {
  assert.deepEqual(place('debug(items);', ''), ['  debug(items);\n', '']);
  assert.deepEqual(place('  if (items.length) {\n    return sum(items);\n  }\n', '\n'), ['  if (items.length) {\n    return sum(items);\n  }\n', '']);
  assert.deepEqual(place('(items.length)', ''), ['(items.length)', ''], 'a part of a line');
});

test('finds code in a file with other line breaks', () => {
  const windows = { file: 'src/win.js' };
  assert.deepEqual(place('a();\n  b();', 'x();\n  y();', windows), ['a();\r\n  b();', 'x();\n  y();']);
  assert.deepEqual(place('b();', '', windows), ['  b();\r\n', '']);
});

test('uses no change without a clear place', () => {
  const useless = {
    'code that isn’t there': change('  return 0;', '  return 1;'),
    'code that is there twice': change('  log();', '  log(1);'),
    'code that should go, and is there twice': change('log();', ''),
    'another file': change('  debug(items);', '', { file: 'src/other.js' }),
    'no code': change(' ', 'x();'),
  };
  for (const [name, object] of Object.entries(useless)) {
    const { drafts, isComplete } = readDrafts(lines(object, { comment: 1, reply: 'Done.' }, commit), 1, files);
    assert.deepEqual([drafts, isComplete], [[{ fix: [], isIncomplete: true, reply: 'Done.' }], true], name);
  }
});

test('notices an answer that broke off, or that is about something else', () => {
  const read = (answer: string) => readDrafts(answer, 1, files).isComplete;
  const reply = { comment: 1, reply: 'Done.' };
  assert.equal(read(lines(reply, commit)), true);
  assert.equal(read(lines(reply, { commit: '' })), true, 'without any change');
  assert.equal(read(lines(reply)), false);
  assert.equal(read(lines(reply, commit).slice(0, -5)), false);
  assert.equal(read(lines({ ...reply, comment: 2 }, commit)), false, 'there is no such comment');
  assert.equal(read('Nothing to do.'), false);
});
