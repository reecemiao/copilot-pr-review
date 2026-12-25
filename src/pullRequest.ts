import {
  apiUrl,
  find,
  get,
  getAll,
  GitHubError,
  isSameRepository,
  query,
  readViewer,
  repositoryUrl,
  send,
  type RepositoryLocation,
} from './gitHub.ts';

export interface PullRequestLocation extends RepositoryLocation {
  number: number;
}

export interface PullRequest {
  title: string;
  body: string | null;
  user: { login: string };
  state: 'open' | 'closed';
  /** The branch that the changes go into. */
  base: { ref: string };
  /** The branch with the changes, and its newest commit. The repository is missing when somebody has deleted the fork. */
  head: { ref: string; sha: string; repo: { owner: { login: string }; name: string } | null };
}

export interface ChangedFile {
  filename: string;
  status: string;
  /** GitHub's name for the content of the file. */
  sha: string;
  /** Missing for binary files, and for changes that GitHub finds too large to show. */
  patch?: string;
}

/** A pull request in a list of search results. */
export interface FoundPullRequest {
  title: string;
  html_url: string;
  draft?: boolean;
  /** Missing when the account has been deleted. */
  user: { login: string } | null;
}

/** A pull request that is part of its base branch now. */
export interface MergedPullRequest {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  labels: { name: string }[];
  pull_request: { merged_at: string };
}

export type Decision = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';

export interface ReviewToPost {
  /** The commit that the person looked at. Without it, GitHub takes the newest one. */
  commit_id: string;
  event: Decision;
  body: string;
  comments: {
    path: string;
    body: string;
    side: 'LEFT' | 'RIGHT';
    line: number;
    /** Where a comment on several lines starts. */
    start_side?: 'LEFT' | 'RIGHT';
    start_line?: number;
  }[];
}

export interface PullRequestToOpen {
  title: string;
  body: string;
  /** The branch with the changes. If it is in another repository, the owner and a colon stand in front of it. */
  head: string;
  /** Only needed when that other repository belongs to the same owner. */
  head_repo?: string;
  /** The branch that the changes go into. */
  base: string;
  draft: boolean;
}

/** People and teams, by the names that GitHub uses in its addresses. */
export interface Reviewers {
  reviewers: string[];
  team_reviewers: string[];
}

/** Reads the URL of a pull request, or of one of its tabs. Returns undefined for anything else. */
export function parsePullRequestUrl(text: string): PullRequestLocation | undefined {
  const url = URL.parse(text.trim());
  const path = url && /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/.exec(url.pathname);
  return path ? { origin: url.origin, owner: path[1], repo: path[2], number: Number(path[3]) } : undefined;
}

/** Reads a pull request and its changes. The viewer is the person whose sign-in this is. */
export async function readPullRequest(
  location: PullRequestLocation,
  accessToken: string,
  signal: AbortSignal,
): Promise<{ pullRequest: PullRequest; files: ChangedFile[]; viewer: string }> {
  const url = `${repositoryUrl(location)}/pulls/${location.number}`;
  const pullRequest = await find<PullRequest>('this pull request', url, accessToken, signal);
  const files = await getAll<ChangedFile>(`${url}/files`, accessToken, signal);
  return { pullRequest, files, viewer: await readViewer(location.origin, accessToken, signal) };
}

/** Posts a review with all its comments at once. Returns the page where GitHub shows it. */
export async function postReview(
  location: PullRequestLocation,
  accessToken: string,
  review: ReviewToPost,
): Promise<string> {
  const url = `${repositoryUrl(location)}/pulls/${location.number}/reviews`;
  const response = await send(url, accessToken, { method: 'POST', body: JSON.stringify(review) });
  return ((await response.json()) as { html_url: string }).html_url;
}

/** Posts a comment on a pull request, and returns the page where GitHub shows it. */
export async function postComment(location: PullRequestLocation, accessToken: string, body: string): Promise<string> {
  const url = `${repositoryUrl(location)}/issues/${location.number}/comments`;
  const response = await send(url, accessToken, { method: 'POST', body: JSON.stringify({ body }) });
  return ((await response.json()) as { html_url: string }).html_url;
}

/** Finds open pull requests, and puts the ones that changed last first. */
export async function findPullRequests(
  origin: string,
  accessToken: string,
  filter: string,
): Promise<{ pullRequests: FoundPullRequest[]; total: number; isIncomplete: boolean }> {
  const query = new URLSearchParams({
    q: `is:pr is:open archived:false ${filter}`,
    sort: 'updated',
    per_page: '100',
  });
  const response = await send(`${apiUrl(origin)}/search/issues?${query}`, accessToken);
  const { items, total_count } = (await response.json()) as { items: FoundPullRequest[]; total_count: number };
  // GitHub leaves out organizations with single sign-on that the sign-in isn't authorized for. Only this header says so.
  return { pullRequests: items, total: total_count, isIncomplete: response.headers.has('x-github-sso') };
}

/** Finds what was merged into a branch after a moment, and puts the oldest first. GitHub lists 1,000 at most. */
export async function findMergedPullRequests(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
  base: string,
  since: string,
  signal: AbortSignal,
): Promise<{ merged: MergedPullRequest[]; total: number }> {
  const read = async (page: number) => {
    const query = new URLSearchParams({
      q: `repo:${owner}/${repo} is:pr is:merged base:${base} merged:>${since}`,
      per_page: '100',
      page: `${page}`,
    });
    const url = `${apiUrl(origin)}/search/issues?${query}`;
    return get<{ items: MergedPullRequest[]; total_count: number }>(url, accessToken, signal);
  };
  const first = await read(1);
  const pages = Math.min(10, Math.ceil(first.total_count / 100));
  const others = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) => read(index + 2)));
  const merged = [first, ...others].flatMap(({ items }) => items);
  merged.sort((a, b) => a.pull_request.merged_at.localeCompare(b.pull_request.merged_at));
  return { merged, total: first.total_count };
}

/** Finds the last release, and when it went a way of its own. What was merged after that is in no release yet. */
export async function findLastRelease(
  location: RepositoryLocation,
  accessToken: string,
  signal: AbortSignal,
): Promise<{ name: string; date: string } | undefined> {
  const { origin, owner, repo } = location;
  const text = `query ($owner: String!, $repo: String!) {
    repository(owner: $owner, name: $repo) {
      latestRelease { tagName }
      refs(refPrefix: "refs/tags/", first: 1, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) { nodes { name } }
    }
  }`;
  const { repository } = await query<{
    repository: { latestRelease: { tagName: string } | null; refs: { nodes: { name: string }[] } };
  }>(origin, accessToken, text, { owner, repo }, signal);
  const name = repository.latestRelease?.tagName ?? repository.refs.nodes[0]?.name;
  if (!name) {
    return undefined;
  }
  // The first page would have all changed files, and nobody needs them here.
  const url = `${repositoryUrl(location)}/compare/${encodeURIComponent(name)}...HEAD?per_page=1&page=2`;
  try {
    const { merge_base_commit } = await get<{ merge_base_commit: { commit: { committer: { date: string } } } }>(url, accessToken, signal);
    // GitHub notes a merge up to two seconds after its commit.
    const date = new Date(Date.parse(merge_base_commit.commit.committer.date) + 10_000).toISOString();
    return { name, date };
  } catch (error) {
    // A tag doesn't have to have anything in common with the default branch.
    if (error instanceof GitHubError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
}

/** Reads the templates for descriptions. They can come from the repository, or from its organization. */
export async function readTemplates(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
  signal: AbortSignal,
): Promise<{ filename: string; body: string }[]> {
  const text = `query ($owner: String!, $repo: String!) {
    repository(owner: $owner, name: $repo) { pullRequestTemplates { filename body } }
  }`;
  const { repository } = await query<{
    repository: { pullRequestTemplates: { filename: string; body: string | null }[] | null } | null;
  }>(origin, accessToken, text, { owner, repo }, signal);
  return (repository?.pullRequestTemplates ?? []).flatMap(({ filename, body }) => (body ? { filename, body } : []));
}

export async function listBranches(location: RepositoryLocation, accessToken: string): Promise<string[]> {
  return (await getAll<{ name: string }>(`${repositoryUrl(location)}/branches`, accessToken)).map(({ name }) => name);
}

/** Lists who can be asked for a review. */
export async function listReviewers(location: RepositoryLocation, accessToken: string): Promise<Reviewers> {
  const url = repositoryUrl(location);
  const [people, teams] = await Promise.all([
    getAll<{ login: string; type: string }>(`${url}/assignees`, accessToken),
    // Not everybody may see the teams.
    getAll<{ slug: string }>(`${url}/teams`, accessToken).catch(() => []),
  ]);
  return {
    reviewers: people.filter(({ type }) => type !== 'Bot').map(({ login }) => login),
    team_reviewers: teams.map(({ slug }) => slug),
  };
}

/** Finds the open pull requests that a branch already has. */
export async function findOpenPullRequests(
  location: RepositoryLocation,
  accessToken: string,
  owner: string,
  branch: string,
  signal: AbortSignal,
): Promise<FoundPullRequest[]> {
  const query = new URLSearchParams({ state: 'open', head: `${owner}:${branch}` });
  return get(`${repositoryUrl(location)}/pulls?${query}`, accessToken, signal);
}

/** Tells GitHub which branch the changes are on. That can be in another repository, such as a fork. */
export function describeHead(
  from: RepositoryLocation,
  into: RepositoryLocation,
  branch: string,
): Pick<PullRequestToOpen, 'head' | 'head_repo'> {
  if (isSameRepository(from, into)) {
    return { head: branch };
  }
  return { head: `${from.owner}:${branch}`, ...(from.owner === into.owner && { head_repo: from.repo }) };
}

export async function openPullRequest(
  location: RepositoryLocation,
  accessToken: string,
  pullRequest: PullRequestToOpen,
): Promise<{ number: number; html_url: string }> {
  const body = JSON.stringify(pullRequest);
  const response = await send(`${repositoryUrl(location)}/pulls`, accessToken, { method: 'POST', body });
  return (await response.json()) as { number: number; html_url: string };
}

export async function requestReviewers(
  location: PullRequestLocation,
  accessToken: string,
  reviewers: Reviewers,
): Promise<void> {
  const url = `${repositoryUrl(location)}/pulls/${location.number}/requested_reviewers`;
  await send(url, accessToken, { method: 'POST', body: JSON.stringify(reviewers) });
}
