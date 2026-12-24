/** Where a repository is. */
export interface RepositoryLocation {
  /** The GitHub address it is on, such as https://github.com. */
  origin: string;
  owner: string;
  repo: string;
}

export interface PullRequestLocation extends RepositoryLocation {
  number: number;
}

export interface Repository extends RepositoryLocation {
  defaultBranch: string;
  /** The repository that this one is a fork of. */
  parent?: Repository;
}

export interface PullRequest {
  title: string;
  body: string | null;
  user: { login: string };
  /** The newest commit. */
  head: { sha: string };
}

export interface ChangedFile {
  filename: string;
  status: string;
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

export class GitHubError extends Error {
  /** Missing when GitHub couldn't be reached. */
  readonly status: number | undefined;
  /** The page where the person can let their sign-in into an organization that uses single sign-on. */
  readonly authorizeUrl: string | undefined;

  constructor(message: string, status?: number, authorizeUrl?: string) {
    super(message);
    this.status = status;
    this.authorizeUrl = authorizeUrl;
  }
}

/** Reads the URL of a pull request, or of one of its tabs. Returns undefined for anything else. */
export function parsePullRequestUrl(text: string): PullRequestLocation | undefined {
  const url = URL.parse(text.trim());
  const path = url && /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/.exec(url.pathname);
  return path ? { origin: url.origin, owner: path[1], repo: path[2], number: Number(path[3]) } : undefined;
}

/** Finds the repository that a Git remote belongs to. Returns undefined for a remote that can't be on GitHub. */
export function parseRemoteUrl(text: string): RepositoryLocation | undefined {
  // Git's short form for SSH isn't a URL: git@github.com:octo/shop.git. On Windows, C:\shop.git is a folder.
  const url = URL.parse(text.trim().replace(/^(?:[^/@:]+@)?([^/@:]{2,}):(?!\/\/)/, 'ssh://$1/'));
  const path = url && /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.pathname);
  if (!path || !url.hostname) {
    return undefined;
  }
  // SSH has its own port, and with ssh.github.com even its own address for networks that block that port.
  const origin = url.protocol.startsWith('http') ? url.origin : `https://${url.hostname.replace(/^ssh\.github\.com$/, 'github.com')}`;
  return { origin, owner: path[1], repo: path[2] };
}

/** Whether two addresses are the same repository. GitHub ignores upper and lower case in names. */
export function isSameRepository(a: RepositoryLocation, b: RepositoryLocation): boolean {
  const [first, second] = [a, b].map(({ origin, owner, repo }) => `${origin}/${owner}/${repo}`.toLowerCase());
  return first === second;
}

/** The REST API of a GitHub address: github.com, GHE.com or an Enterprise Server. */
export function apiUrl(origin: string): string {
  const { protocol, host } = new URL(origin);
  const isCloud = host === 'github.com' || host.endsWith('.ghe.com');
  return isCloud ? `${protocol}//api.${host}` : `${origin}/api/v3`;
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

/** Returns the name of the person whose sign-in this is. */
export async function readViewer(origin: string, accessToken: string, signal: AbortSignal): Promise<string> {
  return (await get<{ login: string }>(`${apiUrl(origin)}/user`, accessToken, signal)).login;
}

/** Reads a file as it is at a commit. */
export async function readFile(
  location: PullRequestLocation,
  accessToken: string,
  path: string,
  commit: string,
): Promise<string> {
  const url = `${repositoryUrl(location)}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${commit}`;
  const response = await send(url, accessToken, { headers: { accept: 'application/vnd.github.raw+json' } });
  return response.text();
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

export async function readRepository(
  location: RepositoryLocation,
  accessToken: string,
  signal: AbortSignal,
): Promise<Repository> {
  interface Answer {
    owner: { login: string };
    name: string;
    default_branch: string;
    parent?: Answer;
  }
  const { origin, owner, repo } = location;
  const convert = ({ owner, name, default_branch, parent }: Answer): Repository => ({
    origin,
    owner: owner.login,
    repo: name,
    defaultBranch: default_branch,
    ...(parent && { parent: convert(parent) }),
  });
  return convert(await find<Answer>(`${owner}/${repo}`, repositoryUrl(location), accessToken, signal));
}

/** Reads the templates for descriptions. They can come from the repository, or from its organization. */
export async function readTemplates(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
  signal: AbortSignal,
): Promise<{ filename: string; body: string }[]> {
  // An Enterprise Server has it at /api/graphql, next to /api/v3.
  const url = `${apiUrl(origin).replace(/\/v3$/, '')}/graphql`;
  const query = `query ($owner: String!, $repo: String!) {
    repository(owner: $owner, name: $repo) { pullRequestTemplates { filename body } }
  }`;
  const body = JSON.stringify({ query, variables: { owner, repo } });
  const response = await send(url, accessToken, { method: 'POST', body, signal });
  const { data, errors } = (await response.json()) as {
    data?: { repository?: { pullRequestTemplates?: { filename: string; body: string | null }[] } };
    errors?: { message: string }[];
  };
  // This part of GitHub reports errors inside of an answer that looks fine.
  if (errors) {
    throw new GitHubError(`GitHub answered: ${errors.map(({ message }) => message).join(' ')}`);
  }
  return (data?.repository?.pullRequestTemplates ?? []).flatMap(({ filename, body }) => (body ? { filename, body } : []));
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

function repositoryUrl({ origin, owner, repo }: RepositoryLocation): string {
  return `${apiUrl(origin)}/repos/${owner}/${repo}`;
}

/** Like get, but says what is missing. GitHub doesn't tell whether it isn't there or the person may not see it. */
async function find<T>(what: string, url: string, accessToken: string, signal: AbortSignal): Promise<T> {
  return get<T>(url, accessToken, signal).catch(error => {
    throw error.status === 404 ? new GitHubError(`GitHub can’t find ${what}, or your account can’t see it.`, 404) : error;
  });
}

/** Reads a whole list. The first page says how many there are, so the others can be read at the same time. */
async function getAll<T>(url: string, accessToken: string, signal?: AbortSignal): Promise<T[]> {
  const read = (page: number) => send(`${url}?per_page=100&page=${page}`, accessToken, { signal });
  const pages = [await read(1)];
  const last = Number(/[?&]page=(\d+)[^>]*>; rel="last"/.exec(pages[0].headers.get('link') ?? '')?.[1] ?? 1);
  // GitHub turns down people who want too much at once.
  const batchSize = 20;
  while (pages.length < last) {
    const length = Math.min(batchSize, last - pages.length);
    pages.push(...(await Promise.all(Array.from({ length }, (_, index) => read(pages.length + 1 + index)))));
  }
  return (await Promise.all(pages.map(page => page.json() as Promise<T[]>))).flat();
}

async function get<T>(url: string, accessToken: string, signal?: AbortSignal): Promise<T> {
  const response = await send(url, accessToken, { signal });
  return (await response.json()) as T;
}

async function send(
  url: string,
  accessToken: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {},
): Promise<Response> {
  const response = await fetch(url, {
    ...options,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${accessToken}`,
      'user-agent': 'copilot-pr-review',
      'x-github-api-version': '2022-11-28',
      ...options.headers,
    },
  }).catch(error => {
    // By itself, fetch only says "fetch failed". The cause tells a blocked proxy from a bad certificate.
    throw new GitHubError(`Can’t reach ${new URL(url).host}: ${error.cause?.message ?? error.message}`);
  });
  if (response.ok) {
    return response;
  }
  // The body isn't JSON when a proxy answers in GitHub's place.
  const body = (await response.json().catch(() => ({}))) as { message?: string; errors?: ({ message?: string } | string)[] };
  // For a review that GitHub turns down, the message is only "Unprocessable Entity". The reasons are in this list.
  const reasons = body.errors?.map(error => (typeof error === 'string' ? error : (error.message ?? JSON.stringify(error))));
  const message = [body.message ?? response.statusText, ...(reasons ?? [])].join(': ');
  const authorizeUrl = /url=(\S+)/.exec(response.headers.get('x-github-sso') ?? '')?.[1];
  throw new GitHubError(`GitHub answered ${response.status}: ${message}`, response.status, authorizeUrl);
}
