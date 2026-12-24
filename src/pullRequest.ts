/** Where a pull request is, taken from its URL. */
export interface PullRequestLocation {
  /** The GitHub address it is on, such as https://github.com. */
  origin: string;
  owner: string;
  repo: string;
  number: number;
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
  const pullRequest = await get<PullRequest>(url, accessToken, signal).catch(error => {
    throw error.status === 404
      ? new GitHubError('GitHub can’t find this pull request, or your account can’t see it.', 404)
      : error;
  });

  const files: ChangedFile[] = [];
  const pageSize = 100;
  let page = 1;
  let batch: ChangedFile[];
  do {
    batch = await get<ChangedFile[]>(`${url}/files?per_page=${pageSize}&page=${page}`, accessToken, signal);
    files.push(...batch);
    page++;
  } while (batch.length === pageSize);

  const { login } = await get<{ login: string }>(`${apiUrl(location.origin)}/user`, accessToken, signal);
  return { pullRequest, files, viewer: login };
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

function repositoryUrl({ origin, owner, repo }: PullRequestLocation): string {
  return `${apiUrl(origin)}/repos/${owner}/${repo}`;
}

async function get<T>(url: string, accessToken: string, signal: AbortSignal): Promise<T> {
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
