import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { apiUrl, GitHubError, parsePullRequestUrl, readPullRequest } from '../../src/pullRequest.ts';

const location = { origin: 'https://github.com', owner: 'octo', repo: 'shop', number: 7 };
const never = new AbortController().signal;

/** Answers requests from a table of paths, and returns the requests it got. */
function fakeGitHub(answers: Record<string, () => Response>) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  mock.method(globalThis, 'fetch', async (url: string, init: { headers: Record<string, string> }) => {
    requests.push({ url, headers: init.headers });
    const { pathname, search } = new URL(url);
    return answers[pathname + search]();
  });
  return requests;
}

test('finds the pull request in a URL', () => {
  const urls = [
    'https://github.com/octo/shop/pull/7',
    '  https://github.com/octo/shop/pull/7/  ',
    'https://github.com/octo/shop/pull/7/files?w=1#diff-abc',
    'https://github.com/octo/shop/pull/7#issuecomment-1',
  ];
  for (const url of urls) {
    assert.deepEqual(parsePullRequestUrl(url), location, url);
  }
  assert.equal(parsePullRequestUrl('https://octo.ghe.com/octo/shop/pull/7')?.origin, 'https://octo.ghe.com');
  assert.equal(parsePullRequestUrl('https://git.example.com:8443/octo/shop/pull/7')?.origin, 'https://git.example.com:8443');
});

test('turns down everything that is not a pull request', () => {
  const texts = [
    '',
    'octo/shop#7',
    'github.com/octo/shop/pull/7',
    'https://github.com/octo/shop',
    'https://github.com/octo/shop/pulls',
    'https://github.com/octo/shop/issues/7',
    'https://github.com/octo/shop/pull/new',
    'https://github.com/octo/shop/pull/7abc',
  ];
  for (const text of texts) {
    assert.equal(parsePullRequestUrl(text), undefined, text);
  }
});

test('knows where each kind of GitHub has its API', () => {
  assert.equal(apiUrl('https://github.com'), 'https://api.github.com');
  assert.equal(apiUrl('https://octo.ghe.com'), 'https://api.octo.ghe.com');
  assert.equal(apiUrl('https://git.example.com:8443'), 'https://git.example.com:8443/api/v3');
  // Only GHE.com itself is GitHub's. A name that merely looks like it is somebody else's server.
  assert.equal(apiUrl('https://notghe.com'), 'https://notghe.com/api/v3');
});

test('reads every page of changed files', async () => {
  const file = (name: string) => ({ filename: name, status: 'modified', additions: 1, deletions: 0, patch: '+x' });
  const firstPage = Array.from({ length: 100 }, (_, index) => file(`src/${index}.ts`));
  const requests = fakeGitHub({
    '/repos/octo/shop/pulls/7': () => Response.json({ title: 'Export orders', body: null }),
    '/repos/octo/shop/pulls/7/files?per_page=100&page=1': () => Response.json(firstPage),
    '/repos/octo/shop/pulls/7/files?per_page=100&page=2': () => Response.json([file('src/last.ts')]),
  });

  const { pullRequest, files } = await readPullRequest(location, 'secret', never);

  assert.equal(pullRequest.title, 'Export orders');
  assert.equal(files.length, 101);
  assert.equal(files.at(-1)?.filename, 'src/last.ts');
  assert.equal(requests.length, 3);
  for (const { url, headers } of requests) {
    assert.ok(url.startsWith('https://api.github.com/'), url);
    assert.equal(headers.authorization, 'Bearer secret');
  }
});

test('says why GitHub turned a request down', async () => {
  const path = '/repos/octo/shop/pulls/7';
  const authorizeUrl = 'https://github.com/orgs/octo/sso?authorization_request=abc';

  fakeGitHub({ [path]: () => Response.json({ message: 'Not Found' }, { status: 404 }) });
  await assert.rejects(readPullRequest(location, 'secret', never), { message: /can’t find this pull request/ });

  fakeGitHub({
    [path]: () =>
      Response.json(
        { message: 'Resource protected by organization SAML enforcement.' },
        { status: 403, headers: { 'x-github-sso': `required; url=${authorizeUrl}` } },
      ),
  });
  await assert.rejects(readPullRequest(location, 'secret', never), (error: GitHubError) => {
    assert.equal(error.message, 'GitHub answered 403: Resource protected by organization SAML enforcement.');
    assert.equal(error.authorizeUrl, authorizeUrl);
    return true;
  });

  fakeGitHub({ [path]: () => new Response('<html>', { status: 502, statusText: 'Bad Gateway' }) });
  await assert.rejects(readPullRequest(location, 'secret', never), { message: 'GitHub answered 502: Bad Gateway' });

  mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', { cause: new Error('self-signed certificate in certificate chain') });
  });
  await assert.rejects(readPullRequest(location, 'secret', never), {
    message: 'Can’t reach api.github.com: self-signed certificate in certificate chain',
  });
});
