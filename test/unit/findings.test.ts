import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAnswer } from '../../src/findings.ts';

const files = [
  { filename: 'src/b.ts', status: 'modified', sha: 'b1', patch: '@@ -1,2 +1,3 @@\n const a = 1;\n-old();\n+if (a) {\n+  run({});' },
  { filename: 'src/a.ts', status: 'added', sha: 'a1', patch: '@@ -0,0 +1,2 @@\n+first();\n+second();' },
];
const finding = (changes: object) =>
  JSON.stringify({
    file: 'src/a.ts',
    line: 1,
    code: 'first();',
    severity: 'major',
    category: 'bug',
    title: 'It fails',
    comment: 'This fails.',
    ...changes,
  });
const summary = '{"summary":"Two things to fix."}';

test('reads findings and the summary', () => {
  const { findings, summary: text, isComplete } = readAnswer(`${finding({})}\n${summary}`, files);
  assert.equal(findings.length, 1);
  const [{ place, ...rest }] = findings;
  assert.deepEqual(rest, {
    path: 'src/a.ts',
    severity: 'major',
    category: 'bug',
    title: 'It fails',
    comment: 'This fails.',
    otherPlaces: [],
    rule: 'Don’t report problems like “It fails”.',
  });
  assert.deepEqual([place?.side, place?.startLine, place?.line], ['RIGHT', 1, 1]);
  assert.equal(text, 'Two things to fix.');
  assert.ok(isComplete);
});

test('puts findings in the order of the changes', () => {
  const answer = [
    finding({ title: 'fourth', file: 'src/a.ts', line: 2, code: 'second();' }),
    finding({ title: 'fifth', file: 'src/unknown.ts' }),
    finding({ title: 'third', file: 'src/a.ts' }),
    finding({ title: 'second', file: 'src/b.ts', code: 'not there' }),
    finding({ title: 'first', file: 'src/b.ts', line: 3, code: '  run({});' }),
    summary,
  ];
  const { findings } = readAnswer(answer.join('\n'), files);
  assert.deepEqual(findings.map(({ title }) => title), ['first', 'second', 'third', 'fourth', 'fifth']);
});

test('reads objects that a model wraps, indents or fills with braces', () => {
  const object = JSON.parse(finding({ code: '  run({});', file: 'src/b.ts', comment: 'Why `{` and `}`?' }));
  const answer = `Here is my review:\n\`\`\`json\n${JSON.stringify(object, null, 2)}\n${summary}\n\`\`\`\nDone.`;
  const { findings, isComplete } = readAnswer(answer, files);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].place?.line, 3);
  assert.equal(findings[0].comment, 'Why `{` and `}`?');
  assert.ok(isComplete);
});

test('shows the code elsewhere that a finding is about', () => {
  const texts: Record<string, string> = {
    'src/a.ts': 'first();\nsecond();\n',
    'src/c.ts': Array.from({ length: 20 }, (_, index) => (index === 9 ? '' : `call(${index + 1});`)).join('\r\n'),
  };
  const placesOf = (changes: object) => {
    const { findings } = readAnswer(`${finding(changes)}\n${summary}`, files, path => texts[path]);
    return findings[0].otherPlaces.map(({ path, line, snippet }) => `${path}:${line} ${snippet.map(({ newLine, text }) => `${newLine} ${text}`).join(' ')}`);
  };
  const at = (line: unknown, file: unknown = 'src/c.ts') => ({ file, line });
  assert.deepEqual(placesOf({ places: [at(5), at('19'), at(7)] }), [
    'src/c.ts:5 2 call(2); 3 call(3); 4 call(4); 5 call(5); 6 call(6); 7 call(7); 8 call(8);',
    'src/c.ts:19 16 call(16); 17 call(17); 18 call(18); 19 call(19); 20 call(20);',
  ], 'line 7 is visible already');
  assert.deepEqual(placesOf({ places: [at(10), at(21), at(0), at(5, 'src/gone.ts'), at(undefined), null, 'src/c.ts'] }), [], 'made up');
  assert.deepEqual(placesOf({ places: 'src/c.ts' }), []);
  assert.deepEqual(placesOf({ places: [at(2, 'src/a.ts')] }), [], 'this one is there already, with the changes');
  assert.equal(placesOf({ places: [at(1), at(6), at(11), at(16)] }).length, 3, 'nobody reads more');
  // A quote from code that didn't change belongs here, too. Its number can be wrong.
  assert.match(placesOf({ file: 'src/c.ts', line: 13, code: 'call(12);' })[0], /^src\/c\.ts:12 /);
  assert.deepEqual(readAnswer(finding({ places: [at(5)] }), files).findings[0].otherPlaces, [], 'without a look at the code');
});

test('takes the rule that Copilot drafts', () => {
  const [{ rule }] = readAnswer(finding({ rule: 'Don’t report this.' }), files).findings;
  assert.equal(rule, 'Don’t report this.');
});

test('reads a guide, and puts the findings in its order', () => {
  const all = [...files, { filename: 'src/c.ts', status: 'added', sha: 'c1', patch: '@@ -0,0 +1 @@\n+third();' }, { filename: 'logo.png', status: 'added', sha: 'd1' }];
  const answer = [
    '{"guide":"Two parts."}',
    '{"step":"One","files":["src/c.ts","src/c.ts","src/gone.ts","logo.png",7],"risk":"It can fail."}',
    '{"step":"Nothing","files":["src/gone.ts","src/c.ts"]}',
    '{"step":"Two","files":["src/a.ts","src/c.ts"],"risk":null}',
    finding({ title: 'third', file: 'src/b.ts', line: 2, code: 'if (a) {' }),
    finding({ title: 'second' }),
    finding({ title: 'first', file: 'src/c.ts', code: 'third();' }),
    summary,
  ];
  const { guide, findings, isComplete } = readAnswer(answer.join('\n'), all);
  assert.deepEqual(guide, {
    overview: 'Two parts.',
    steps: [
      { title: 'One', files: ['src/c.ts'], risk: 'It can fail.' },
      { title: 'Two', files: ['src/a.ts'], risk: '' },
    ],
  });
  assert.deepEqual(findings.map(({ title }) => title), ['first', 'second', 'third']);
  assert.ok(isComplete);
  assert.deepEqual(readAnswer(summary, files).guide, { overview: '', steps: [] });
});

test('reads what Copilot thinks about earlier comments', () => {
  const answer = [
    '{"about":2,"isSolved":true,"reason":"The check is back."}',
    finding({}),
    '{"about":"3","isSolved":false,"reason":"Nothing has changed there."}',
    summary,
  ].join('\n');
  const { verdicts, findings, isComplete } = readAnswer(answer, files);
  assert.deepEqual([...verdicts], [
    [2, { isSolved: true, reason: 'The check is back.' }],
    [3, { isSolved: false, reason: 'Nothing has changed there.' }],
  ]);
  assert.deepEqual([findings.length, isComplete], [1, true]);
});

test('notices when a part of the answer is missing', () => {
  const read = (answer: string) => {
    const { findings, isComplete } = readAnswer(answer, files);
    return [findings.length, isComplete];
  };
  assert.deepEqual(read(summary), [0, true], 'nothing found');
  assert.deepEqual(read(finding({})), [1, false], 'no summary at the end');
  assert.deepEqual(read(`${finding({})}\n${finding({}).slice(0, 60)}`), [1, false], 'broken off');
  assert.deepEqual(read(String.raw`{"file":"src/a.ts","code":"/\d{2}/"}` + `\n${finding({})}\n${summary}`), [1, false], 'invalid JSON');
  assert.deepEqual(read(`{"file":"say "{hi"}\n${finding({})}\n${summary}`), [1, false], 'quotes that don’t match');
  assert.deepEqual(read(`{\n${finding({})}\n${summary}`), [1, false], 'a brace too many');
  assert.deepEqual(read(`${finding({ comment: undefined })}\n${summary}`), [0, false], 'no comment');
  assert.deepEqual(read('I found no problems.'), [0, false], 'no JSON at all');
});

test('offers a suggested change on the lines that it replaces', () => {
  const comment = (changes: object) => readAnswer(finding(changes), files).findings[0].comment;
  assert.equal(comment({ suggestion: '  first(1);\n' }), 'This fails.\n\n```suggestion\n  first(1);\n```');
  assert.equal(comment({ suggestion: '' }), 'This fails.');
  assert.equal(comment({ suggestion: '```js\nfirst();\n```' }), 'This fails.\n\n````suggestion\n```js\nfirst();\n```\n````');
  // GitHub can't replace lines that are gone, or code that isn't in the changes.
  assert.equal(comment({ file: 'src/b.ts', line: 2, code: 'old();', suggestion: 'x' }), 'This fails.\n\n```\nx\n```');
  assert.equal(comment({ code: 'not there', suggestion: 'x' }), 'This fails.\n\n```\nx\n```');
});

test('treats a severity it doesn’t know as a note', () => {
  const severity = (value: unknown) => readAnswer(finding({ severity: value }), files).findings[0].severity;
  assert.equal(severity('Critical'), 'critical');
  assert.equal(severity('high'), 'note');
  assert.equal(severity(3), 'note');
});
