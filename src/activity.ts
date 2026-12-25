// What has happened with a pull request since it was opened: comments, reviews and checks.
import { parsePatch } from './diff.ts';
import { query, repositoryUrl, send } from './gitHub.ts';
import type { Comment, OpenComment } from './messages.ts';
import { shorten } from './prompt.ts';
import type { PullRequestLocation } from './pullRequest.ts';

/** A comment on a line of the changes, with the answers to it. */
export interface Thread {
  /** GitHub's name for it. */
  id: string;
  path: string;
  /** Missing when the line isn't part of the changes anymore. */
  line?: number;
  isResolved: boolean;
  canResolve: boolean;
  /** The changes down to that line, the way they were at that time. */
  hunk: string;
  comments: Comment[];
}

export interface Check {
  name: string;
  state: 'passed' | 'failed' | 'running';
}

/** The ways to merge that a repository can allow. */
export type MergeWay = 'merge' | 'squash' | 'rebase';

export interface Activity {
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  hasConflicts: boolean;
  /** The branch that the changes go into. */
  base: string;
  /** The newest commit. */
  head: string;
  threads: Thread[];
  /** Comments that belong to no line. Only those that came after the last one by the person who asks. */
  remarks: Comment[];
  checks: Check[];
  /** The last time that the person who asks has reviewed the code. */
  ownReview?: { commit: string; date: string };
  /** What all reviews together say. It is empty when the repository needs none, and nobody has decided anything. */
  decision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  mergeWays: MergeWay[];
}

interface Written {
  /** Missing when the account has been deleted. */
  author: { __typename: string; login: string } | null;
  body: string;
  url: string;
  viewerDidAuthor: boolean;
}

type CheckAnswer = { name: string; conclusion: string | null } | { context: string; state: string };

interface Answer {
  repository: {
    mergeCommitAllowed: boolean;
    squashMergeAllowed: boolean;
    rebaseMergeAllowed: boolean;
    pullRequest: {
      title: string;
      state: Activity['state'];
      isDraft: boolean;
      mergeable: string;
      baseRefName: string;
      headRefOid: string;
      reviewDecision: Activity['decision'];
      reviewThreads: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: {
          id: string;
          path: string;
          line: number | null;
          isResolved: boolean;
          viewerCanResolve: boolean;
          comments: { nodes: (Written & { diffHunk: string })[] };
        }[];
      };
      reviews: {
        nodes: (Written & {
          submittedAt: string | null;
          commit: { oid: string } | null;
          comments: { nodes: { replyTo: object | null }[] };
        })[];
      };
      comments: { nodes: (Written & { createdAt: string })[] };
      commits: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: CheckAnswer[] } } | null } }[] };
    };
  };
}

const written = 'author { __typename login } body url viewerDidAuthor';

const text = `query ($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    pullRequest(number: $number) {
      title state isDraft mergeable baseRefName headRefOid reviewDecision
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id path line isResolved viewerCanResolve comments(first: 50) { nodes { ${written} diffHunk } } }
      }
      reviews(last: 100) {
        nodes { ${written} submittedAt commit { oid } comments(first: 1) { nodes { replyTo { id } } } }
      }
      comments(last: 100) { nodes { ${written} createdAt } }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        ... on CheckRun { name conclusion }
        ... on StatusContext { context state }
      } } } } } }
    }
  }
}`;

export async function readActivity(
  { origin, owner, repo, number }: PullRequestLocation,
  accessToken: string,
  signal?: AbortSignal,
): Promise<Activity> {
  const read = async (after: string | null) =>
    (await query<Answer>(origin, accessToken, text, { owner, repo, number, after }, signal)).repository;
  const { pullRequest, ...repository } = await read(null);
  const threads = [...pullRequest.reviewThreads.nodes];
  let { pageInfo } = pullRequest.reviewThreads;
  while (pageInfo.hasNextPage) {
    const { reviewThreads } = (await read(pageInfo.endCursor)).pullRequest;
    threads.push(...reviewThreads.nodes);
    pageInfo = reviewThreads.pageInfo;
  }

  const reviews = pullRequest.reviews.nodes.flatMap(({ submittedAt, ...review }) =>
    // One that isn't sent yet has no date.
    submittedAt ? { ...review, date: submittedAt } : [],
  );
  // For GitHub, an answer to a comment is a review as well, but it doesn't mean that somebody has looked at the code.
  const ownReview = reviews.findLast(
    ({ viewerDidAuthor, commit, body, comments }) => viewerDidAuthor && commit && (body || !comments.nodes[0]?.replyTo),
  );
  const remarks = [...reviews, ...pullRequest.comments.nodes.map(({ createdAt, ...rest }) => ({ ...rest, date: createdAt }))]
    // Robots write reports here, and nobody answers those.
    .filter(({ author, body }) => body.trim() && author?.__typename !== 'Bot')
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    title: pullRequest.title,
    state: pullRequest.state,
    isDraft: pullRequest.isDraft,
    hasConflicts: pullRequest.mergeable === 'CONFLICTING',
    base: pullRequest.baseRefName,
    head: pullRequest.headRefOid,
    threads: threads
      .filter(({ comments }) => comments.nodes.length)
      .map(({ id, path, line, isResolved, viewerCanResolve, comments: { nodes } }) => ({
        id,
        path,
        ...(line && { line }),
        isResolved,
        canResolve: viewerCanResolve,
        hunk: nodes[0].diffHunk,
        comments: nodes.map(asComment),
      })),
    remarks: remarks.slice(remarks.findLastIndex(({ viewerDidAuthor }) => viewerDidAuthor) + 1).map(asComment),
    checks: (pullRequest.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []).map(asCheck),
    ...(ownReview && { ownReview: { commit: ownReview.commit!.oid, date: ownReview.date } }),
    decision: pullRequest.reviewDecision,
    mergeWays: [
      ...(repository.mergeCommitAllowed ? (['merge'] as const) : []),
      ...(repository.squashMergeAllowed ? (['squash'] as const) : []),
      ...(repository.rebaseMergeAllowed ? (['rebase'] as const) : []),
    ],
  };
}

function asComment({ author, body, url, viewerDidAuthor }: Written): Comment {
  // GitHub's website writes Windows line breaks, and tools hide notes to themselves in their comments.
  const text = body.replaceAll('\r', '').replace(/<!--[^]*?-->/g, '').trim();
  return { author: author?.login ?? 'a deleted account', isMine: viewerDidAuthor, text, url };
}

function asCheck(check: CheckAnswer): Check {
  const name = 'name' in check ? check.name : check.context;
  // While a check is running, it has no conclusion yet.
  const result = 'name' in check ? (check.conclusion ?? 'PENDING') : check.state;
  if (['PENDING', 'EXPECTED'].includes(result)) {
    return { name, state: 'running' };
  }
  return { name, state: ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(result) ? 'passed' : 'failed' };
}

/** Gets a comment ready for a page, which shows only the last lines of the code in front of it. */
export function showOpenComment({ path, line, hunk, comments }: Thread): OpenComment {
  const snippet = parsePatch(hunk).flatMap(({ lines }) => lines).slice(-4);
  return { place: { path, ...(line && { line }), snippet }, talk: comments };
}

/** Lists what speaks against approving or merging a pull request. The commit is the one that the person has reviewed. */
export function findProblems(
  { threads, checks, isDraft, hasConflicts, base, head }: Activity,
  reviewed: string | undefined,
): string[] {
  const namesOf = (state: Check['state']) => checks.filter(check => check.state === state).map(({ name }) => name);
  const failed = namesOf('failed');
  const running = namesOf('running');
  const open = threads.filter(({ isResolved }) => !isResolved).length;
  return [
    ...(failed.length ? [`${failed.length === 1 ? 'A check has' : `${failed.length} checks have`} failed: ${shorten(failed, 5)}.`] : []),
    ...(running.length ? [`${running.length === 1 ? 'A check is' : `${running.length} checks are`} still running: ${shorten(running, 5)}.`] : []),
    ...(open ? [`${open === 1 ? 'A comment is' : `${open} comments are`} still open.`] : []),
    ...(reviewed && reviewed !== head ? ['There are newer commits than the ones you have reviewed.'] : []),
    ...(isDraft ? ['It is still a draft.'] : []),
    ...(hasConflicts ? [`It has conflicts with ${base}.`] : []),
  ];
}

/** Answers a comment on a line, and returns the page where GitHub shows the answer. */
export async function replyToThread(
  location: PullRequestLocation,
  accessToken: string,
  { comments }: Thread,
  body: string,
): Promise<string> {
  // GitHub's two interfaces have different names for a comment. Its address has the one that is needed here.
  const [, comment] = /#discussion_r(\d+)/.exec(comments[0].url)!;
  const url = `${repositoryUrl(location)}/pulls/${location.number}/comments/${comment}/replies`;
  const response = await send(url, accessToken, { method: 'POST', body: JSON.stringify({ body }) });
  return ((await response.json()) as { html_url: string }).html_url;
}

/** Marks a comment as done. */
export async function resolveThread(origin: string, accessToken: string, id: string): Promise<void> {
  const text = 'mutation ($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }';
  await query(origin, accessToken, text, { id });
}
