// Reads and changes files of a repository on GitHub, without a copy of it on this computer.
import { get, GitHubError, query, repositoryUrl, send, type RepositoryLocation } from './gitHub.ts';

/** A file at a commit. The sha is GitHub's name for its content. */
export interface RemoteFile {
  path: string;
  sha: string;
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
  const url = `${repositoryUrl(location)}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`;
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
  return entries.filter(({ type }) => type === 'blob').map(({ path, sha }) => ({ path, sha }));
}

/** Reads the text of many files at once. */
export async function readTexts(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
  files: RemoteFile[],
  signal?: AbortSignal,
): Promise<string[]> {
  const batchSize = 100;
  const batches = Array.from({ length: Math.ceil(files.length / batchSize) }, (_, index) =>
    files.slice(index * batchSize, (index + 1) * batchSize),
  );
  const read = async (batch: RemoteFile[]) => {
    const fields = batch.map(({ sha }, index) => `f${index}: object(oid: "${sha}") { ... on Blob { text } }`);
    const text = `query ($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) { ${fields.join('\n')} }
    }`;
    const { repository } = await query<{ repository: Record<string, { text: string | null } | null> }>(
      origin,
      accessToken,
      text,
      { owner, repo },
      signal,
    );
    return batch.map((_, index) => repository[`f${index}`]?.text ?? '');
  };
  return (await Promise.all(batches.map(read))).flat();
}

/** Adds a commit to a branch, which has to be at the parent. Returns the new commit, and the page where GitHub shows it. */
export async function commitFiles(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
  { branch, parent, message, files }: { branch: string; parent: string; message: string; files: NewFile[] },
): Promise<{ sha: string; url: string }> {
  // GitHub signs commits that are made like this. Some repositories take no others.
  const text = `mutation ($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) { commit { sha: oid url } }
  }`;
  const input = {
    branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: branch },
    // If somebody has pushed since, GitHub turns the commit down.
    expectedHeadOid: parent,
    message: { headline: message },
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
  files: (RemoteFile | NewFile)[],
): Promise<boolean> {
  const url = `${repositoryUrl(location)}/git`;
  const post = async (what: string, content: object): Promise<string> => {
    const response = await send(`${url}/${what}`, accessToken, { method: 'POST', body: JSON.stringify(content) }).catch(error => {
      // GitHub says "Not Found" to people who may read a repository, but not change it.
      throw error.status === 404 ? new GitHubError(`Your account can’t change ${location.owner}/${location.repo}.`, 404) : error;
    });
    return ((await response.json()) as { sha: string }).sha;
  };
  const parent = await findCommit(location, accessToken, branch);
  const entries = files.map(async file => {
    const sha = 'sha' in file ? file.sha : await post('blobs', { content: file.content, encoding: 'utf-8' });
    return { path: file.path, mode: '100644', type: 'blob', sha };
  });
  const tree = await post('trees', { tree: await Promise.all(entries) });
  if (parent && (await get<{ tree: { sha: string } }>(`${url}/commits/${parent}`, accessToken)).tree.sha === tree) {
    return false;
  }
  const sha = await post('commits', { message, tree, parents: parent ? [parent] : [] });
  if (parent) {
    // Without "force", GitHub turns this down if somebody else has just published.
    await send(`${url}/refs/heads/${branch}`, accessToken, { method: 'PATCH', body: JSON.stringify({ sha }) });
  } else {
    await post('refs', { ref: `refs/heads/${branch}`, sha });
  }
  return true;
}
