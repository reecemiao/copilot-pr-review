// What everything else needs to talk to GitHub.

/** Where a repository is. */
export interface RepositoryLocation {
  /** The GitHub address it is on, such as https://github.com. */
  origin: string;
  owner: string;
  repo: string;
}

export interface Repository extends RepositoryLocation {
  defaultBranch: string;
  /** Whether only some people can read it. */
  isPrivate: boolean;
  /** Whether it has a website on GitHub Pages. */
  hasPages: boolean;
  /** The repository that this one is a fork of. */
  parent?: Repository;
}

/** A website on GitHub Pages. */
export interface PagesSite {
  html_url: string;
  /** Where the website comes from: a folder of a branch, or a GitHub Actions workflow. */
  build_type: 'legacy' | 'workflow' | null;
  source?: { branch: string; path: string };
  /** Missing until GitHub has published it for the first time. */
  status: 'built' | 'building' | 'errored' | null;
  /** Whether everybody can open it. */
  public: boolean;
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

/** Returns the name of the person whose sign-in this is. */
export async function readViewer(origin: string, accessToken: string, signal: AbortSignal): Promise<string> {
  return (await get<{ login: string }>(`${apiUrl(origin)}/user`, accessToken, signal)).login;
}

/** Reads a file as it is at a commit. */
export async function readFile(
  location: RepositoryLocation,
  accessToken: string,
  path: string,
  commit: string,
): Promise<string> {
  const url = `${repositoryUrl(location)}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${commit}`;
  const response = await send(url, accessToken, { headers: { accept: 'application/vnd.github.raw+json' } });
  return response.text();
}

export async function readRepository(
  location: RepositoryLocation,
  accessToken: string,
  signal?: AbortSignal,
): Promise<Repository> {
  interface Answer {
    owner: { login: string };
    name: string;
    default_branch: string;
    private: boolean;
    has_pages: boolean;
    parent?: Answer;
  }
  const { origin, owner, repo } = location;
  const convert = (answer: Answer): Repository => ({
    origin,
    owner: answer.owner.login,
    repo: answer.name,
    defaultBranch: answer.default_branch,
    isPrivate: answer.private,
    hasPages: answer.has_pages,
    ...(answer.parent && { parent: convert(answer.parent) }),
  });
  return convert(await find<Answer>(`${owner}/${repo}`, repositoryUrl(location), accessToken, signal));
}

/** Reads the settings of a repository's website. */
export async function readPagesSite(
  location: RepositoryLocation,
  accessToken: string,
  signal?: AbortSignal,
): Promise<PagesSite> {
  return find('the settings of GitHub Pages', `${repositoryUrl(location)}/pages`, accessToken, signal);
}

export function repositoryUrl({ origin, owner, repo }: RepositoryLocation): string {
  return `${apiUrl(origin)}/repos/${owner}/${repo}`;
}

/** Like get, but says what is missing. GitHub doesn't tell whether it isn't there or the person may not see it. */
export async function find<T>(what: string, url: string, accessToken: string, signal?: AbortSignal): Promise<T> {
  return get<T>(url, accessToken, signal).catch(error => {
    throw error.status === 404 ? new GitHubError(`GitHub can’t find ${what}, or your account can’t see it.`, 404) : error;
  });
}

/** Reads a whole list. The first page says how many there are, so the others can be read at the same time. */
export async function getAll<T>(url: string, accessToken: string, signal?: AbortSignal): Promise<T[]> {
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

export async function get<T>(url: string, accessToken: string, signal?: AbortSignal): Promise<T> {
  const response = await send(url, accessToken, { signal });
  return (await response.json()) as T;
}

/** Asks GitHub's second interface, GraphQL. It can do a few things that the first one can't. */
export async function query<T>(
  origin: string,
  accessToken: string,
  text: string,
  variables: object,
  signal?: AbortSignal,
): Promise<T> {
  // An Enterprise Server has it at /api/graphql, next to /api/v3.
  const url = `${apiUrl(origin).replace(/\/v3$/, '')}/graphql`;
  const body = JSON.stringify({ query: text, variables });
  const response = await send(url, accessToken, { method: 'POST', body, signal });
  const { data, errors } = (await response.json()) as { data: T; errors?: { message: string }[] };
  // This interface reports errors inside of an answer that looks fine.
  if (errors) {
    throw new GitHubError(`GitHub answered: ${errors.map(({ message }) => message).join(' ')}`);
  }
  return data;
}

export async function send(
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
