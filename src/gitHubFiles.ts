// Reads and changes files of a repository on GitHub, without a copy of it on this computer.
import { get, GitHubError, query, repositoryUrl, send, type RepositoryLocation } from './gitHub.ts';

/** A file at a commit. The sha is GitHub's name for its content. */
export interface RemoteFile {
  path: string;
  sha: string;
  /** In bytes. */
  size: number;
}

/** A file that isn't on GitHub yet. */
export interface NewFile {
  path: string;
  content: string;
}

/** Returns the newest commit of a branch, or undefined when there is no such branch. */
export async function findCommit(
  location: RepositoryLocation,
  accessToken: string,
  branch: string,
): Promise<string | undefined> {
  const url = `${repositoryUrl(location)}/git/ref/heads/${inUrl(branch)}`;
  try {
    return (await get<{ object: { sha: string } }>(url, accessToken)).object.sha;
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
}

/** Lists the files at the top of a commit, and everything in its docs folder. */
export async function listDocs(
  location: RepositoryLocation,
  accessToken: string,
  commit: string,
  signal?: AbortSignal,
): Promise<RemoteFile[]> {
  const top = await readTree(location, accessToken, commit, signal);
  const docs = top.find(({ path, type }) => path === 'docs' && type === 'tree');
  const inDocs = docs ? await readTree(location, accessToken, `${docs.sha}?recursive=1`, signal) : [];
  return onlyFiles([...top, ...inDocs.map(entry => ({ ...entry, path: `docs/${entry.path}` }))]);
}

export async function listAllFiles(
  location: RepositoryLocation,
  accessToken: string,
  commit: string,
): Promise<RemoteFile[]> {
  return onlyFiles(await readTree(location, accessToken, `${commit}?recursive=1`));
}

interface TreeEntry extends RemoteFile {
  /** A blob is a file, and a tree is a folder. */
  type: string;
}

async function readTree(
  location: RepositoryLocation,
  accessToken: string,
  tree: string,
  signal?: AbortSignal,
): Promise<TreeEntry[]> {
  return (await get<{ tree: TreeEntry[] }>(`${repositoryUrl(location)}/git/trees/${tree}`, accessToken, signal)).tree;
}

function onlyFiles(entries: TreeEntry[]): RemoteFile[] {
  return entries.filter(({ type }) => type === 'blob').map(({ path, sha, size }) => ({ path, sha, size }));
}

/** Reads the text of many files at once. */
export async function readTexts(
  location: RepositoryLocation,
  accessToken: string,
  files: { sha: string }[],
  signal?: AbortSignal,
): Promise<string[]> {
  const { origin, owner, repo } = location;
  const batchSize = 100;
  const batches = Array.from({ length: Math.ceil(files.length / batchSize) }, (_, index) =>
    files.slice(index * batchSize, (index + 1) * batchSize),
  );
  const read = async (batch: { sha: string }[]) => {
    const fields = batch.map(({ sha }, index) => `f${index}: object(oid: "${sha}") { ... on Blob { text isTruncated } }`);
    const text = `query ($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) { ${fields.join('\n')} }
    }`;
    const { repository } = await query<{ repository: Record<string, { text: string | null; isTruncated: boolean } | null> }>(
      origin,
      accessToken,
      text,
      { owner, repo },
      signal,
    );
    return Promise.all(
      batch.map(async ({ sha }, index) => {
        const file = repository[`f${index}`];
        // This interface cuts off long texts. The other one doesn't, but it gives only one at a time.
        return file?.isTruncated ? readWholeText(location, accessToken, sha, signal) : (file?.text ?? '');
      }),
    );
  };
  return (await Promise.all(batches.map(read))).flat();
}

async function readWholeText(
  location: RepositoryLocation,
  accessToken: string,
  sha: string,
  signal?: AbortSignal,
): Promise<string> {
  const headers = { accept: 'application/vnd.github.raw+json' };
  return (await send(`${repositoryUrl(location)}/git/blobs/${sha}`, accessToken, { headers, signal })).text();
}

export async function createBranch(
  location: RepositoryLocation,
  accessToken: string,
  branch: string,
  commit: string,
): Promise<void> {
  await post(location, accessToken, 'refs', { ref: `refs/heads/${branch}`, sha: commit });
}

export async function deleteBranch(location: RepositoryLocation, accessToken: string, branch: string): Promise<void> {
  await send(`${repositoryUrl(location)}/git/refs/heads/${inUrl(branch)}`, accessToken, { method: 'DELETE' });
}

/** Adds a commit to a branch, which has to be at the parent. Returns the new commit, and the page where GitHub shows it. */
export async function commitFiles(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
  {
    branch,
    parent,
    message,
    details,
    files,
  }: { branch: string; parent: string; message: string; details?: string; files: NewFile[] },
): Promise<{ sha: string; url: string }> {
  // GitHub signs commits that are made like this. Some repositories take no others.
  const text = `mutation ($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) { commit { sha: oid url } }
  }`;
  const input = {
    branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: branch },
    // If somebody has pushed since, GitHub turns the commit down.
    expectedHeadOid: parent,
    message: { headline: message, body: details },
    fileChanges: {
      additions: files.map(({ path, content }) => ({ path, contents: Buffer.from(content).toString('base64') })),
    },
  };
  const { createCommitOnBranch } = await query<{ createCommitOnBranch: { commit: { sha: string; url: string } } }>(
    origin,
    accessToken,
    text,
    { input },
  );
  return createCommitOnBranch.commit;
}

/**
 * Makes a commit that has exactly these files, and puts it on a branch, which it creates if needed. The branch keeps its
 * older commits. Returns false when it has exactly these files already.
 */
export async function replaceFiles(
  location: RepositoryLocation,
  accessToken: string,
  branch: string,
  message: string,
  files: (Omit<RemoteFile, 'size'> | NewFile)[],
): Promise<boolean> {
  const url = `${repositoryUrl(location)}/git`;
  const add = (what: string, content: object) => post(location, accessToken, what, content);
  const parent = await findCommit(location, accessToken, branch);
  const entries = files.map(async file => {
    const sha = 'sha' in file ? file.sha : await add('blobs', { content: file.content, encoding: 'utf-8' });
    return { path: file.path, mode: '100644', type: 'blob', sha };
  });
  const tree = await add('trees', { tree: await Promise.all(entries) });
  if (parent && (await get<{ tree: { sha: string } }>(`${url}/commits/${parent}`, accessToken)).tree.sha === tree) {
    return false;
  }
  const sha = await add('commits', { message, tree, parents: parent ? [parent] : [] });
  if (parent) {
    // Without "force", GitHub turns this down if somebody else has just published.
    await send(`${url}/refs/heads/${branch}`, accessToken, { method: 'PATCH', body: JSON.stringify({ sha }) });
  } else {
    await createBranch(location, accessToken, branch, sha);
  }
  return true;
}

/** Adds something to a repository, and returns its sha. */
async function post(
  location: RepositoryLocation,
  accessToken: string,
  what: string,
  content: object,
): Promise<string> {
  const { owner, repo } = location;
  const url = `${repositoryUrl(location)}/git/${what}`;
  const response = await send(url, accessToken, { method: 'POST', body: JSON.stringify(content) }).catch(error => {
    // GitHub says "Not Found" to people who may read a repository, but not change it.
    throw error.status === 404 ? new GitHubError(`Your account can’t change ${owner}/${repo}.`, 404) : error;
  });
  return ((await response.json()) as { sha: string }).sha;
}

/** The slashes in the name of a branch stay the way they are. */
function inUrl(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}
