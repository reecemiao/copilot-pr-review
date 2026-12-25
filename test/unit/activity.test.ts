import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { findProblems, readActivity, replyToThread, showOpenComment, type Activity } from '../../src/activity.ts';

const location = { origin: 'https://github.com', owner: 'octo', repo: 'shop', number: 7 };
const url = 'https://github.com/octo/shop/pull/7';

/** Something that a person has written, the way GitHub reports it. The person who asks is rin. */
const by = (login: string, body: string, more: object = {}) => ({
  author: { __typename: login.endsWith('-bot') ? 'Bot' : 'User', login },
  body,
  url: `${url}#${body.length}`,
  viewerDidAuthor: login === 'rin',
  ...more,
});
const review = (login: string, submittedAt: string | null, oid: string, body = '', isReply = false) =>
  by(login, body, { submittedAt, commit: { oid }, comments: { nodes: isReply ? [{ replyTo: { id: 'C1' } }] : [] } });
const thread = (id: string, more: object = {}) => ({
  id,
  path: 'src/export.ts',
  line: 2,
  isResolved: false,
  viewerCanResolve: true,
  comments: { nodes: [by('mika', `About ${id}`, { diffHunk: '@@ -1,2 +1,3 @@\n a\n+b' })] },
  ...more,
});

/** Answers with a pull request, and returns what was asked. */
function fakeActivity(changes: Record<string, unknown> = {}, pages: object[][] = [[]]) {
  const requests: Record<string, any>[] = [];
  mock.method(globalThis, 'fetch', async (_url: string, { body }: { body: string }) => {
    requests.push(JSON.parse(body));
    const page = Number(requests.at(-1)!.variables.after ?? 0);
    const pullRequest = {
      title: 'Export orders',
      state: 'OPEN',
      isDraft: false,
      mergeable: 'MERGEABLE',
      baseRefName: 'main',
      headRefOid: 'new',
      reviewDecision: null,
      reviewThreads: {
        pageInfo: { hasNextPage: page + 1 < pages.length, endCursor: `${page + 1}` },
        nodes: pages[page],
      },
      reviews: { nodes: [] },
      comments: { nodes: [] },
      commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
      ...changes,
    };
    const ways = { mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: true };
    return Response.json({ data: { repository: { ...ways, pullRequest } } });
  });
  return requests;
}

test('reads all comments, even if there are many', async () => {
  const outdated = thread('T3', { line: null, isResolved: true, viewerCanResolve: false });
  const empty = thread('T4', { comments: { nodes: [] } });
  const requests = fakeActivity({}, [[thread('T1'), thread('T2')], [outdated, empty]]);
  const { threads, mergeWays } = await readActivity(location, 'token');
  assert.deepEqual(requests.map(({ variables }) => variables.after), [null, '1']);
  assert.deepEqual(threads.map(({ id }) => id), ['T1', 'T2', 'T3']);
  assert.deepEqual(threads[0].comments, [{ author: 'mika', isMine: false, text: 'About T1', url: `${url}#8` }]);
  assert.equal(threads[0].line, 2);
  assert.ok(!('line' in threads[2]), 'the line isn’t part of the changes anymore');
  assert.deepEqual([threads[2].isResolved, threads[2].canResolve], [true, false]);
  assert.deepEqual(mergeWays, ['squash', 'rebase']);
});

test('finds the last review of the person who asks', async () => {
  const find = async (...nodes: object[]) => {
    fakeActivity({ reviews: { nodes } });
    return (await readActivity(location, 'token')).ownReview;
  };
  const first = review('rin', '2026-12-01T10:00:00Z', 'one', 'Two things.');
  assert.deepEqual(await find(first, review('mika', '2026-12-02T10:00:00Z', 'two')), { commit: 'one', date: '2026-12-01T10:00:00Z' });
  // GitHub counts an answer to a comment as a review. Nobody has looked at the newer code for that.
  assert.equal((await find(first, review('rin', '2026-12-03T10:00:00Z', 'two', '', true)))?.commit, 'one');
  assert.equal((await find(first, review('rin', '2026-12-03T10:00:00Z', 'two')))?.commit, 'two', 'an approval without a word');
  assert.equal((await find(first, review('rin', null, 'two', 'Not sent yet')))?.commit, 'one');
  assert.equal(await find(review('mika', '2026-12-02T10:00:00Z', 'two')), undefined);
});

test('lists the comments without a line that nobody has answered', async () => {
  const comment = (login: string, createdAt: string, body: string) => by(login, body, { createdAt });
  fakeActivity({
    reviews: { nodes: [review('mika', '2026-12-01T10:00:00Z', 'one', 'Old'), review('mika', '2026-12-04T10:00:00Z', 'two', 'Please add a test.')] },
    comments: {
      nodes: [
        comment('rin', '2026-12-02T10:00:00Z', 'Done.'),
        comment('ci-bot', '2026-12-03T10:00:00Z', 'All green.'),
        comment('sora', '2026-12-03T10:00:00Z', 'When is it live?\r\nSupport asks.<!-- a tool’s note -->'),
        { ...comment('gone', '2026-12-05T10:00:00Z', 'And then?'), author: null },
      ],
    },
  });
  const { remarks } = await readActivity(location, 'token');
  assert.deepEqual(remarks.map(({ author, text }) => [author, text]), [
    ['sora', 'When is it live?\nSupport asks.'],
    ['mika', 'Please add a test.'],
    ['a deleted account', 'And then?'],
  ]);
});

test('tells failed checks from the ones that are still running', async () => {
  const checks = {
    build: 'SUCCESS', lint: 'FAILURE', docs: 'SKIPPED', e2e: null, types: 'TIMED_OUT', size: 'NEUTRAL', deploy: 'ACTION_REQUIRED',
  };
  const nodes = [
    ...Object.entries(checks).map(([name, conclusion]) => ({ name, conclusion })),
    { context: 'jenkins', state: 'ERROR' },
    { context: 'sonar', state: 'PENDING' },
    { context: 'legal', state: 'SUCCESS' },
  ];
  fakeActivity({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] } });
  const { checks: found } = await readActivity(location, 'token');
  const named = (state: string) => found.filter(check => check.state === state).map(({ name }) => name);
  assert.deepEqual(named('failed'), ['lint', 'types', 'deploy', 'jenkins']);
  assert.deepEqual(named('running'), ['e2e', 'sonar']);
  assert.deepEqual(named('passed'), ['build', 'docs', 'size', 'legal']);
});

test('lists what speaks against approving or merging', async () => {
  fakeActivity({}, [[thread('T1', { isResolved: true })]]);
  const fine = await readActivity(location, 'token');
  assert.deepEqual(findProblems(fine, undefined), []);
  assert.deepEqual(findProblems(fine, 'new'), []);
  assert.deepEqual(findProblems(fine, 'old'), ['There are newer commits than the ones you have reviewed.']);

  const check = (name: string, state: 'failed' | 'running') => ({ name, state });
  const one: Activity = { ...fine, checks: [check('lint', 'failed'), check('e2e', 'running')], threads: [{ ...fine.threads[0], isResolved: false }] };
  assert.deepEqual(findProblems(one, undefined), ['A check has failed: lint.', 'A check is still running: e2e.', 'A comment is still open.']);
  const many: Activity = {
    ...one,
    checks: ['a', 'b', 'c', 'd', 'e', 'f'].map(name => check(name, 'failed')),
    threads: [one.threads[0], one.threads[0]],
    isDraft: true,
    hasConflicts: true,
  };
  assert.deepEqual(findProblems(many, undefined), [
    '6 checks have failed: a, b, c, d, e and 1 more.',
    '2 comments are still open.',
    'It is still a draft.',
    'It has conflicts with main.',
  ]);
});

test('shows a comment with the last lines of the code in front of it', async () => {
  const diffHunk = '@@ -1,4 +1,5 @@ class Shop {\n a\n b\n-c\n+d\n+e';
  fakeActivity({}, [[thread('T1', { comments: { nodes: [by('mika', 'Why?', { diffHunk })] } })]]);
  const { threads } = await readActivity(location, 'token');
  assert.deepEqual(showOpenComment(threads[0]).place, {
    path: 'src/export.ts',
    line: 2,
    snippet: [{ oldLine: 2, newLine: 2, text: 'b' }, { oldLine: 3, text: 'c' }, { newLine: 3, text: 'd' }, { newLine: 4, text: 'e' }],
  });
});

test('answers a comment by the number in its address', async () => {
  const requests: [string, string][] = [];
  mock.method(globalThis, 'fetch', async (url: string, { body }: { body: string }) => {
    requests.push([url, body]);
    return Response.json({ html_url: `${url}#answer` }, { status: 201 });
  });
  const comments = ['4543872824', '99'].map(id => ({ author: 'mika', isMine: false, text: 'Why?', url: `${url}#discussion_r${id}` }));
  const found = { id: 'T1', path: 'a.ts', isResolved: false, canResolve: true, hunk: '', comments };
  await replyToThread(location, 'token', found, 'Because.');
  assert.deepEqual(requests, [['https://api.github.com/repos/octo/shop/pulls/7/comments/4543872824/replies', '{"body":"Because."}']]);
});
