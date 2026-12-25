import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byImportance, isSearchable, listPaths, pickFiles, shortenFiles } from '../../src/codeDigest.ts';

const file = (path: string, size = 1_000) => ({ path, size, sha: path });
const pick = (...paths: string[]) => pickFiles(paths.map(path => file(path)), Infinity).map(({ path }) => path);

test('picks the files that say the most about a project', () => {
  const files = [
    file('test/orders.test.ts', 9_000),
    file('src/orders/export.ts'),
    file('src/app.ts', 2_000),
    file('src/config.ts', 500),
    file('packages/api/package.json'),
    file('README.md'),
    file('examples/README.md'),
    file('Dockerfile'),
  ];
  assert.deepEqual(pickFiles(files, 7).map(({ path }) => path), [
    'README.md',
    'Dockerfile',
    'packages/api/package.json',
    'src/app.ts',
    'src/config.ts',
    'src/orders/export.ts',
    'examples/README.md',
  ]);
});

test('keeps secrets away from Copilot when it looks something up', () => {
  const allowed = ['src/orders.ts', 'README.md', 'src/build/index.ts', '.github/workflows/test.yml', 'src/environment.ts', 'src/key.ts', 'src/keys/index.ts'];
  assert.deepEqual(allowed.filter(path => !isSearchable(path)), []);
  const secrets = ['.env', 'api/.env.local', '.npmrc', 'certs/shop.pem', 'server.key', 'deploy/id_rsa', 'app.KEYSTORE'];
  assert.deepEqual(secrets.filter(isSearchable), []);
});

test('knows where to look first', () => {
  const paths = ['node_modules/a/index.js', 'README.md', 'src/orders.ts', 'dist/app.js', 'test/orders.ts', 'src/app.ts', 'src/app.css'];
  assert.deepEqual(paths.map(path => ({ path })).sort(byImportance).map(({ path }) => path), [
    'src/orders.ts',
    'src/app.ts',
    'README.md',
    'test/orders.ts',
    'src/app.css',
    'node_modules/a/index.js',
    'dist/app.js',
  ]);
});

test('leaves out what isn’t code, and what nobody wrote here', () => {
  assert.deepEqual(
    pick(
      ...['node_modules/a/index.js', 'vendor/b.go', 'web/dist/app.js', 'web/app.min.js', 'api/orders.pb.go', 'package-lock.json'],
      ...['logo.png', 'data.csv', 'LICENSE', 'docs/README-ja.md', 'a/b/c/README.md'],
    ),
    [],
  );
  assert.deepEqual(pickFiles([file('src/data.ts', 5_000_000)], 1), [], 'that is data and not code');
});

test('never picks a file that is known for secrets', () => {
  assert.deepEqual(pick('.env', '.env.production', 'id_rsa', 'server.key', 'credentials.json', '.npmrc'), []);
  assert.deepEqual(pick('.env.example'), ['.env.example']);
});

test('gives important files more room than others', () => {
  const files = ['README.md', 'src/a.ts', 'src/b.ts', 'test/a.test.ts'].map(path => ({ path, text: 'x'.repeat(100_000) }));
  const [readme, a, b, tests] = shortenFiles(files, 22_000).map(({ text }) => text.indexOf('\n'));
  assert.ok(readme > 12_000 && readme <= 15_000, `${readme}`);
  assert.ok(Math.abs(readme / a - 5) < 0.1 && a === b && Math.abs(a / tests - 3) < 0.1, `${[readme, a, b, tests]}`);

  const short = [{ path: 'README.md', text: '# Shop' }, { path: 'src/a.ts', text: 'x'.repeat(5_000) }];
  assert.deepEqual(shortenFiles(short, 6_000), short, 'what fits stays whole');
});

test('leaves out whole files rather than showing only bits of them', () => {
  const files = Array.from({ length: 100 }, (_, index) => ({ path: `src/${index}.ts`, text: 'x'.repeat(9_000) }));
  const shown = shortenFiles(files, 15_000);
  assert.deepEqual(shown.map(({ path }) => path), files.slice(0, 10).map(({ path }) => path));
  assert.ok(shown.every(({ text }) => text.length > 1_300 && text.endsWith('\n[The rest is left out.]')));
});

test('lists all files, or counts the ones in full folders', () => {
  const paths = ['README.md', 'src/app.ts', 'src/orders/export.ts', 'node_modules/a/index.js'];
  assert.equal(listPaths(paths, 1_000), 'README.md\nsrc/app.ts\nsrc/orders/export.ts');

  const many = Array.from({ length: 500 }, (_, index) => `test/data/orders-${index}.json`);
  assert.equal(listPaths([...paths, ...many], 200), 'README.md\nsrc/app.ts\nsrc/orders/export.ts\ntest/data/ (500 files)');
  assert.ok(listPaths(Array.from({ length: 500 }, (_, index) => `file-${index}`), 200).length <= 200);
  assert.equal(listPaths([], 200), '');
});
