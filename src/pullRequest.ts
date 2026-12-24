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
}

export interface ChangedFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  /** Missing for binary files, and for changes that GitHub finds too large to show. */
  patch?: string;
}

export class GitHubError extends Error {
  /** The page where the person can let their sign-in into an organization that uses single sign-on. */
  readonly authorizeUrl: string | undefined;

  constructor(message: string, authorizeUrl?: string) {
    super(message);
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

export async function readPullRequest(
  { origin, owner, repo, number }: PullRequestLocation,
  accessToken: string,
  signal: AbortSignal,
): Promise<{ pullRequest: PullRequest; files: ChangedFile[] }> {
  const url = `${apiUrl(origin)}/repos/${owner}/${repo}/pulls/${number}`;
  const pullRequest = await get<PullRequest>(url, accessToken, signal);

  const files: ChangedFile[] = [];
  const pageSize = 100;
  let page = 1;
  let batch: ChangedFile[];
  do {
    batch = await get<ChangedFile[]>(`${url}/files?per_page=${pageSize}&page=${page}`, accessToken, signal);
    files.push(...batch);
    page++;
  } while (batch.length === pageSize);

  return { pullRequest, files };
}

async function get<T>(url: string, accessToken: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${accessToken}`,
      'user-agent': 'copilot-pr-review',
      'x-github-api-version': '2022-11-28',
    },
    signal,
  }).catch(error => {
    // By itself, fetch only says "fetch failed". The cause tells a blocked proxy from a bad certificate.
    throw new GitHubError(`Can’t reach ${new URL(url).host}: ${error.cause?.message ?? error.message}`);
  });
  if (response.ok) {
    return (await response.json()) as T;
  }
  if (response.status === 404) {
    throw new GitHubError('GitHub can’t find this pull request, or your account can’t see it.');
  }
  // The body isn't JSON when a proxy answers in GitHub's place.
  const body = (await response.json().catch(() => ({}))) as { message?: string };
  const authorizeUrl = /url=(\S+)/.exec(response.headers.get('x-github-sso') ?? '')?.[1];
  throw new GitHubError(`GitHub answered ${response.status}: ${body.message ?? response.statusText}`, authorizeUrl);
}
