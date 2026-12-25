import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { apiUrl, GitHubError, isSameRepository, parseRemoteUrl, readFile, readRepository } from '../../src/gitHub.ts';
import {
  findPullRequests,
  listBranches,
  listReviewers,
  parsePullRequestUrl,
  postReview,
  readPullRequest,
  readTemplates,
} from '../../src/pullRequest.ts';

const location = { origin: 'https://github.com', owner: 'octo', repo: 'shop', number: 7 };
const never = new AbortController().signal;

/** Answers requests from a table of paths, and returns the requests it got. */
function fakeGitHub(answers: Record<string, () => Response>) {
  const requests: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
  mock.method(globalThis, 'fetch', async (url: string, init: Omit<(typeof requests)[number], 'url'>) => {
    requests.push({ ...init, url });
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

test('finds the repository of a Git remote', () => {
  const shop = { origin: 'https://github.com', owner: 'octo', repo: 'shop' };
  const remotes = [
    'https://github.com/octo/shop.git',
    'https://github.com/octo/shop',
    'https://github.com/octo/shop/',
    'https://rin:secret@github.com/octo/shop.git',
    'git@github.com:octo/shop.git',
    'github.com:octo/shop',
    'ssh://git@github.com/octo/shop.git',
    'ssh://git@ssh.github.com:443/octo/shop.git',
    'git://github.com/octo/shop.git',
  ];
  for (const remote of remotes) {
    assert.deepEqual(parseRemoteUrl(remote), shop, remote);
  }
  assert.equal(parseRemoteUrl('https://git.example.com:8443/octo/shop.git')?.origin, 'https://git.example.com:8443');
  assert.equal(parseRemoteUrl('ssh://git@git.example.com:2222/octo/shop.git')?.origin, 'https://git.example.com');
  assert.equal(parseRemoteUrl('git@octo.ghe.com:octo/my.shop.git')?.repo, 'my.shop');
});

test('knows when a Git remote can’t be on GitHub', () => {
  const remotes = ['', '../shop.git', '/srv/git/shop.git', 'C:\\git\\shop.git', 'C:/git/shop.git', 'file:///C:/git/shop.git', 'https://github.com/shop'];
  for (const remote of remotes) {
    assert.equal(parseRemoteUrl(remote), undefined, remote);
  }
});

test('ignores upper and lower case in names', () => {
  const shop = { origin: 'https://github.com', owner: 'octo', repo: 'shop' };
  assert.ok(isSameRepository(shop, { ...shop, owner: 'Octo', repo: 'Shop' }));
  assert.ok(!isSameRepository(shop, { ...shop, origin: 'https://octo.ghe.com' }));
});

test('knows where each kind of GitHub has its API', () => {
  assert.equal(apiUrl('https://github.com'), 'https://api.github.com');
  assert.equal(apiUrl('https://octo.ghe.com'), 'https://api.octo.ghe.com');
  assert.equal(apiUrl('https://git.example.com:8443'), 'https://git.example.com:8443/api/v3');
  // Only GHE.com itself is GitHub's. A name that merely looks like it is somebody else's server.
  assert.equal(apiUrl('https://notghe.com'), 'https://notghe.com/api/v3');
});

test('reads every page of changed files, and who is asking', async () => {
  const file = (name: string) => ({ filename: name, status: 'modified', patch: '+x' });
  const page = (first: number) => Array.from({ length: 100 }, (_, index) => file(`src/${first + index}.ts`));
  const address = 'https://api.github.com/repositories/1/pulls/7/files?per_page=100&page=';
  const link = `<${address}2>; rel="next", <${address}3>; rel="last"`;
  const requests = fakeGitHub({
    '/repos/octo/shop/pulls/7': () => Response.json({ title: 'Export orders', body: null }),
    '/repos/octo/shop/pulls/7/files?per_page=100&page=1': () => Response.json(page(0), { headers: { link } }),
    '/repos/octo/shop/pulls/7/files?per_page=100&page=2': () => Response.json(page(100)),
    '/repos/octo/shop/pulls/7/files?per_page=100&page=3': () => Response.json([file('src/200.ts')]),
    '/user': () => Response.json({ login: 'octocat' }),
  });

  const { pullRequest, files, viewer } = await readPullRequest(location, 'secret', never);

  assert.equal(pullRequest.title, 'Export orders');
  assert.deepEqual(files.map(({ filename }) => filename), Array.from({ length: 201 }, (_, index) => `src/${index}.ts`));
  assert.equal(viewer, 'octocat');
  assert.equal(requests.length, 5);
  for (const { url, headers } of requests) {
    assert.ok(url.startsWith('https://api.github.com/'), url);
    assert.equal(headers.authorization, 'Bearer secret');
  }
});

test('reads a repository, and what it is a fork of', async () => {
  const answer = { owner: { login: 'rin' }, name: 'shop', default_branch: 'main', private: false, has_pages: false };
  const parent = { owner: { login: 'octo' }, name: 'shop', default_branch: 'develop', private: true, has_pages: true };
  fakeGitHub({ '/repos/octo/shop': () => Response.json({ ...answer, parent }) });
  const origin = 'https://github.com';
  assert.deepEqual(await readRepository(location, 'secret', never), {
    ...{ origin, owner: 'rin', repo: 'shop', defaultBranch: 'main', isPrivate: false, hasPages: false },
    parent: { origin, owner: 'octo', repo: 'shop', defaultBranch: 'develop', isPrivate: true, hasPages: true },
  });
  fakeGitHub({ '/repos/octo/shop': () => Response.json({ message: 'Not Found' }, { status: 404 }) });
  await assert.rejects(readRepository(location, 'secret', never), { message: /can’t find octo\/shop/ });
});

test('reads the templates for descriptions', async () => {
  const pullRequestTemplates = [{ filename: 'bug.md', body: '## Bug' }, { filename: 'empty.md', body: '' }];
  const answer = () => Response.json({ data: { repository: { pullRequestTemplates } } });

  const requests = fakeGitHub({ '/graphql': answer, '/api/graphql': answer });
  assert.deepEqual(await readTemplates(location, 'secret', never), [{ filename: 'bug.md', body: '## Bug' }]);
  await readTemplates({ ...location, origin: 'https://git.example.com' }, 'secret', never);
  assert.deepEqual(requests.map(({ url }) => url), ['https://api.github.com/graphql', 'https://git.example.com/api/graphql']);
  assert.deepEqual(JSON.parse(requests[0].body!).variables, { owner: 'octo', repo: 'shop' });

  fakeGitHub({ '/graphql': () => Response.json({ errors: [{ message: 'Something went wrong.' }] }) });
  await assert.rejects(readTemplates(location, 'secret', never), { message: 'GitHub answered: Something went wrong.' });
});

test('lists branches and reviewers', async () => {
  const page = (path: string) => `/repos/octo/shop/${path}?per_page=100&page=1`;
  const people = [{ login: 'mika', type: 'User' }, { login: 'dependabot[bot]', type: 'Bot' }];
  fakeGitHub({
    [page('branches')]: () => Response.json([{ name: 'main' }, { name: 'release/1.2' }]),
    [page('assignees')]: () => Response.json(people),
    [page('teams')]: () => Response.json([{ slug: 'backend' }]),
  });
  assert.deepEqual(await listBranches(location, 'secret'), ['main', 'release/1.2']);
  assert.deepEqual(await listReviewers(location, 'secret'), { reviewers: ['mika'], team_reviewers: ['backend'] });

  fakeGitHub({
    [page('assignees')]: () => Response.json(people),
    [page('teams')]: () => Response.json({ message: 'Not Found' }, { status: 404 }),
  });
  assert.deepEqual(await listReviewers(location, 'secret'), { reviewers: ['mika'], team_reviewers: [] });
});

test('reads a file whose name needs care in a URL', async () => {
  const path = '/repos/octo/shop/contents/docs/50%25%20off%23.md?ref=abc123';
  const requests = fakeGitHub({ [path]: () => new Response('# Sale\n') });
  assert.equal(await readFile(location, 'secret', 'docs/50% off#.md', 'abc123'), '# Sale\n');
  assert.equal(requests[0].headers.accept, 'application/vnd.github.raw+json');
});

test('posts a review in one request', async () => {
  const html_url = 'https://github.com/octo/shop/pull/7#pullrequestreview-1';
  const requests = fakeGitHub({ '/repos/octo/shop/pulls/7/reviews': () => Response.json({ html_url }) });
  const review = {
    commit_id: 'abc123',
    event: 'REQUEST_CHANGES' as const,
    body: 'One thing.',
    comments: [{ path: 'src/a.ts', body: 'This fails.', side: 'RIGHT' as const, line: 4 }],
  };
  assert.equal(await postReview(location, 'secret', review), html_url);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers.authorization, 'Bearer secret');
  assert.deepEqual(JSON.parse(requests[0].body!), review);
});

test('says what is wrong with a review', async () => {
  const review = { commit_id: 'abc123', event: 'APPROVE' as const, body: '', comments: [] };
  const post = async (errors: unknown[]) => {
    const body = { message: 'Unprocessable Entity', errors };
    fakeGitHub({ '/repos/octo/shop/pulls/7/reviews': () => Response.json(body, { status: 422 }) });
    await postReview(location, 'secret', review);
  };
  await assert.rejects(post(['Can not approve your own pull request']), {
    message: 'GitHub answered 422: Unprocessable Entity: Can not approve your own pull request',
  });
  await assert.rejects(post([{ field: 'line', message: 'line must be part of the diff' }, { code: 'custom' }]), {
    message: 'GitHub answered 422: Unprocessable Entity: line must be part of the diff: {"code":"custom"}',
  });
});

test('finds open pull requests, and notices when some are missing', async () => {
  const search = '/search/issues?q=is%3Apr+is%3Aopen+archived%3Afalse+author%3A%40me&sort=updated&per_page=100';
  const found = { title: 'Export orders', html_url: 'https://github.com/octo/shop/pull/7', user: { login: 'octocat' } };
  const body = { total_count: 120, items: [found] };

  fakeGitHub({ [search]: () => Response.json(body) });
  assert.deepEqual(await findPullRequests('https://github.com', 'secret', 'author:@me'), {
    pullRequests: [found],
    total: 120,
    isIncomplete: false,
  });

  const headers = { 'x-github-sso': 'partial-results; organizations=21955855' };
  fakeGitHub({ [search]: () => Response.json(body, { headers }) });
  assert.equal((await findPullRequests('https://github.com', 'secret', 'author:@me')).isIncomplete, true);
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
