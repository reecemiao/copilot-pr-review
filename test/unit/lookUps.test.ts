import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findText, offerChanges, offerLookUps, showPart, type Code } from '../../src/lookUps.ts';

const code = (files: Record<string, string>): Code =>
  new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
const numbered = (length: number, others: Record<number, string> = {}) =>
  Array.from({ length }, (_, index) => others[index + 1] ?? `line ${index + 1}`).join('\n');

test('finds every place with a name, and shows the lines around it', () => {
  const files = code({
    'src/orders.ts': numbered(40, { 2: 'const rows = load(id);', 4: '  load(id)', 20: 'load.cache = 1;' }),
    'src/reload.ts': 'reload();\nloaded();\nupload();\nload_all();\n',
    'src/windows.ts': 'first();\r\nload();\r\n',
  });
  assert.equal(
    findText(files, 'load'),
    `“load” is in 4 lines of 2 files. These lines have ">" after their number.

src/orders.ts
1|line 1
2>const rows = load(id);
3|line 3
4>  load(id)
5|line 5
6|line 6
7|line 7
…
17|line 17
18|line 18
19|line 19
20>load.cache = 1;
21|line 21
22|line 22
23|line 23

src/windows.ts
1|first();
2>load();
3|`,
  );
});

test('finds more than names', () => {
  const files = code({ 'a.ts': 'get("/orders/:id?");\nget("/orders");\n$price = 1;\n' });
  const placesOf = (text: string) => findText(files, text).split('\n').filter(line => /^\d+>/.test(line)).length;
  assert.equal(placesOf('/orders'), 2);
  assert.equal(placesOf('/orders/:id?'), 1);
  assert.equal(placesOf(' get("/orders"); '), 1);
  assert.equal(placesOf('price'), 1);
  assert.equal(placesOf('$price'), 1);
  assert.equal(placesOf('Price'), 0);
  assert.match(findText(files, 'price()'), /^“price\(\)” is in no file, /);
  // Otherwise, Copilot would believe that a function isn't used anywhere.
  assert.match(findText(files, 'get\nprice'), /within one line/);
  assert.match(findText(files, ' '), /within one line/);
});

test('shows the code of the project first, and never too much', () => {
  const uses = numbered(400, Object.fromEntries(Array.from({ length: 40 }, (_, index) => [index * 10 + 1, 'log("x");'])));
  const names = Array.from({ length: 30 }, (_, index) => `src/part${index}.ts`);
  const files = code({
    'CHANGELOG.md': 'log\n',
    'test/log.test.ts': 'log();\n',
    ...Object.fromEntries(names.map(name => [name, uses])),
    'src/data.ts': `log(${'9'.repeat(5_000)});`,
  });
  const answer = findText(files, 'log');
  assert.ok(answer.length < 9_000, `${answer.length} characters`);
  assert.match(answer, /^“log” is in 1203 lines of 33 files\.[^\n]*\n\nsrc\/part0\.ts\n1>log/);
  assert.match(answer, /\nAlso in the lines 81, 91, 101, [^\n]* and 12 more\n/);
  assert.match(answer, /\n\nAlso in src\/part\d+\.ts \(40\), [^\n]*, CHANGELOG\.md \(1\), test\/log\.test\.ts \(1\)\. Look for a longer text/);
  assert.match(findText(code({ 'src/data.ts': `log(${'9'.repeat(5_000)});` }), 'log'), /\n1>log\(9{296}…$/);
});

test('shows a part of a file', () => {
  const files = code({ 'src/orders.ts': numbered(500), 'src/orders.css': '', 'lib/orders.js': '' });
  assert.equal(showPart(files, 'src/orders.ts', 3, 4), 'src/orders.ts has 500 lines.\n3|line 3\n4|line 4');
  assert.equal(showPart(files, 'src/orders.ts', 499, 900), 'src/orders.ts has 500 lines.\n499|line 499\n500|line 500');
  const linesIn = (from: number, to: number) => showPart(files, 'src/orders.ts', from, to).split('\n').length - 1;
  assert.equal(linesIn(1, 500), 200);
  assert.equal(linesIn(NaN, NaN), 100, 'Copilot can forget to say which part');
  assert.equal(
    showPart(files, 'src/orders.tsx', 1, 9),
    "src/orders.tsx can't be read, or there is no such file. These have a similar name: src/orders.ts, src/orders.css, lib/orders.js",
  );
  assert.equal(showPart(files, '.env', 1, 9), ".env can't be read, or there is no such file.");
});

test('reads the code only once, and only when Copilot asks', async () => {
  let reads = 0;
  const seen: string[] = [];
  const read = async () => (reads++, code({ 'a.ts': 'load();' }));
  const lookUps = offerLookUps(read, 10_000, what => seen.push(what));
  const [findText, readFile] = lookUps.tools;
  assert.deepEqual([reads, lookUps.code.size], [0, 0]);
  const answers = await Promise.all([findText.run({ text: 'load' }), readFile.run({ file: 'a.ts', from: 1, to: 1 }), findText.run({})]);
  assert.match(answers[0], /1>load\(\);\n\nLook up more, or write your whole answer now, as described at the top\.$/);
  assert.match(answers[1], /^a\.ts has 1 lines\.\n1\|load\(\);\n\nLook up more/);
  assert.match(answers[2], /^Look for a name/);
  assert.deepEqual([reads, lookUps.code.size, lookUps.problem], [1, 1, '']);
  assert.deepEqual(seen, ['“load”', 'a.ts', '“”']);
});

test('stops when there is no room left', async () => {
  const { tools } = offerLookUps(async () => code({ 'long.ts': numbered(100), 'a.ts': 'load();' }), 1_000, () => {});
  const [findText, readFile] = tools;
  const part = { file: 'long.ts', from: 1, to: 60 };
  assert.match(await readFile.run(part), /60\|line 60/);
  assert.equal(await readFile.run(part), 'There is no room left for this. Write your answer now.');
  assert.match(await findText.run({ text: 'load' }), /1>load/, 'something small still fits');
});

test('goes on when the code can’t be read', async () => {
  let reads = 0;
  const lookUps = offerLookUps(async () => (reads++, Promise.reject(new Error('Not today'))), 1_000, () => {});
  for (const tool of lookUps.tools) {
    assert.match(await tool.run({ text: 'load', file: 'a.ts' }), /^The code can't be read right now\./);
  }
  assert.deepEqual([reads, lookUps.problem], [1, 'Not today']);
});

test('shows the changes of a pull request', async () => {
  const files = [
    { filename: 'src/orders.ts', status: 'modified', sha: '1', patch: '@@ -1 +1 @@\n-a();\n+b();' },
    { filename: 'logo.png', status: 'added', sha: '2' },
    { filename: 'long.json', status: 'added', sha: '3', patch: 'x'.repeat(9_000) },
  ];
  const seen: string[] = [];
  const read = async (number: number) => (number === 41 ? files : Promise.reject(new Error('Not Found')));
  const [readChanges] = offerChanges(read, 300, what => seen.push(what));
  const text = '## src/orders.ts (modified)\n@@ -1 +1 @@\n-a();\n+b();\n\n## logo.png (added)\n\n\nAlso changed, but too long to show: long.json';
  assert.equal(await readChanges.run({ number: 41 }), `${text}\n\nLook up more, or write your whole answer now, as described at the top.`);
  assert.equal(await readChanges.run({ number: 7 }), "The changes of #7 can't be read. Go by its title and description.");
  await readChanges.run({ number: 41 });
  assert.equal(await readChanges.run({ number: 41 }), 'There is no room left for this. Write your answer now.');
  assert.deepEqual(seen, ['#41', '#7', '#41', '#41']);
});
