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
  assert.deepEqual(rest, { path: 'src/a.ts', severity: 'major', category: 'bug', title: 'It fails', comment: 'This fails.' });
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
