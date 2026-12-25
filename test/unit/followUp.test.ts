import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { readNewChanges } from '../../src/followUp.ts';
import { readTexts } from '../../src/gitHubFiles.ts';

const location = { origin: 'https://github.com', owner: 'octo', repo: 'shop' };
const never = new AbortController().signal;

/** Has the texts of files by their shas, and the changes at an earlier commit. Returns the requests that it got. */
function fakeGitHub(texts: Record<string, string | null>, earlierFiles?: object[]) {
  const requests: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string, { body }: { body?: string }) => {
    const { pathname } = new URL(url);
    requests.push(pathname);
    if (pathname === '/graphql') {
      const names = [...JSON.parse(body!).query.matchAll(/(f\d+): object\(oid: "(\w+)"\)/g)];
      const cut = (text: string | null) => ({ text: text && text.slice(0, 512_000), isTruncated: (text?.length ?? 0) > 512_000 });
      return Response.json({ data: { repository: Object.fromEntries(names.map(([, name, sha]) => [name, cut(texts[sha])])) } });
    }
    const [, sha] = /\/git\/blobs\/(\w+)$/.exec(pathname) ?? [];
    if (sha) {
      return new Response(texts[sha]);
    }
    return earlierFiles ? Response.json({ files: earlierFiles }) : Response.json({ message: 'Not Found' }, { status: 404 });
  });
  return requests;
}

test('finds the changes since a review', async () => {
  const texts = { a1: 'a\nb\n', a2: 'a\nb\nc\n' };
  const same = { filename: 'same.ts', status: 'added', sha: 's1', patch: '@@ -0,0 +1 @@\n+same' };
  const samePicture = { filename: 'same.png', status: 'added', sha: 'p1' };
  const earlier = [
    { filename: 'a.ts', status: 'modified', sha: 'a1', patch: '@@ -1 +1,2 @@\n a\n+b' },
    same,
    samePicture,
    { filename: 'logo.png', status: 'added', sha: 'l1' },
  ];
  const files = [
    { filename: 'a.ts', status: 'modified', sha: 'a2', patch: '@@ -1 +1,3 @@\n a\n+b\n+c' },
    same,
    samePicture,
    { filename: 'new.ts', status: 'added', sha: 'n1', patch: '@@ -0,0 +1 @@\n+new' },
    { filename: 'logo.png', status: 'added', sha: 'l2' },
  ];
  const requests = fakeGitHub(texts, earlier);
  const news = await readNewChanges(location, 'token', { base: 'release/2.4', reviewed: 'abc', files }, never);
  assert.deepEqual(requests, ['/repos/octo/shop/compare/release%2F2.4...abc', '/graphql']);
  const show = news!.map(({ file, hunks }) => [
    file.filename,
    hunks.flatMap(({ lines }) => lines).filter(({ oldLine, newLine }) => !oldLine || !newLine),
  ]);
  assert.deepEqual(show, [
    ['a.ts', [{ newLine: 3, text: 'c' }]],
    ['new.ts', [{ newLine: 1, text: 'new' }]],
    // What is new in a picture stays unknown, but not that something is.
    ['logo.png', []],
  ]);
});

test('knows what a file has lost when it is gone', async () => {
  fakeGitHub({ a0: 'a\n', a1: 'a\nb\n' }, [{ filename: 'a.ts', status: 'modified', sha: 'a1', patch: '@@ -1 +1,2 @@\n a\n+b' }]);
  // For a removed file, GitHub gives the sha of the last version on the main branch.
  const removed = { filename: 'a.ts', status: 'removed', sha: 'a0', patch: '@@ -1 +0,0 @@\n-a' };
  const [{ hunks }] = (await readNewChanges(location, 'token', { base: 'main', reviewed: 'abc', files: [removed] }, never))!;
  assert.deepEqual(hunks[0].lines.filter(({ newLine }) => !newLine), [{ oldLine: 1, text: 'a' }, { oldLine: 2, text: 'b' }]);
});

test('says so when the reviewed version is gone', async () => {
  fakeGitHub({});
  const files = [{ filename: 'a.ts', status: 'added', sha: 'a1', patch: '@@ -0,0 +1 @@\n+a' }];
  assert.equal(await readNewChanges(location, 'token', { base: 'main', reviewed: 'abc', files }, never), undefined);
});

test('reads long texts to their end', async () => {
  const long = `${'x'.repeat(600_000)}end`;
  const requests = fakeGitHub({ a1: 'short', b1: long, c1: null });
  assert.deepEqual(await readTexts(location, 'token', [{ sha: 'a1' }, { sha: 'b1' }, { sha: 'c1' }]), ['short', long, '']);
  assert.deepEqual(requests, ['/graphql', '/repos/octo/shop/git/blobs/b1']);
});
