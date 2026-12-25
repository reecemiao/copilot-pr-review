import { execFile } from 'node:child_process';
import { basename } from 'node:path/posix';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { isSameRepository, parseRemoteUrl, type RepositoryLocation } from './gitHub.ts';

const run = promisify(execFile);

/** The parts of VS Code's built-in Git extension that are used here. */
interface GitExtension {
  getAPI: (version: 1) => Git;
}

interface Git {
  git: { path: string };
  state: 'uninitialized' | 'initialized';
  onDidChangeState: vscode.Event<unknown>;
  repositories: LocalRepository[];
}

interface LocalRepository {
  rootUri: vscode.Uri;
  state: {
    onDidChange: vscode.Event<void>;
    HEAD: Branch | undefined;
    remotes: { name: string; fetchUrl?: string; pushUrl?: string }[];
    mergeChanges: unknown[];
    indexChanges: unknown[];
    workingTreeChanges: unknown[];
    untrackedChanges: unknown[];
  };
  getBranch: (name: string) => Promise<Branch>;
  fetch: (remote: string, branch: string) => Promise<void>;
  push: (remote: string, branch: string, setUpstream: boolean) => Promise<void>;
}

interface Branch {
  name?: string;
  /** The branch that it follows, usually the one with the same name on GitHub. */
  upstream?: { remote: string; name: string };
  /** How many commits that one doesn't have yet. */
  ahead?: number;
}

/** Runs Git in the folder of a repository, and returns what it prints. */
type RunGit = (...args: string[]) => Promise<string>;

/** A branch of a repository on GitHub. */
export interface RemoteBranch {
  repository: RepositoryLocation;
  name: string;
}

export interface Commit {
  subject: string;
  body: string;
  isMerge: boolean;
}

/** The branch that a pull request is for. */
export interface LocalBranch {
  name: string;
  /** The repository on GitHub that it gets pushed to. */
  home: RepositoryLocation;
  /** Fires when something happened in the repository, such as a commit. */
  onDidChange: vscode.Event<void>;
  hasUncommittedChanges: () => boolean;
  /** Finds the commit that a branch on GitHub is at now. */
  findCommit: (branch: RemoteBranch) => Promise<string>;
  /** Reads the commits that this branch has and another commit doesn't, the oldest one first. */
  readCommits: (since: string) => Promise<Commit[]>;
  /** Reads the changes since this branch and another commit went separate ways, one text for each file. */
  readChanges: (since: string) => Promise<{ name: string; text: string }[]>;
  /** Pushes the branch, and returns the repository that it went to. */
  push: () => Promise<RepositoryLocation>;
}

/** A copy of a repository on this computer. */
export interface LocalCopy {
  folder: vscode.Uri;
  /** The repository on GitHub that it belongs to. */
  home: RepositoryLocation;
  /** Lists the files, except those that Git ignores. */
  listFiles: () => Promise<string[]>;
}

/** Finds the repository that is open, and asks the person only when there are several. */
export async function pickCopy(title: string): Promise<LocalCopy | undefined> {
  const picked = await pickRepository(title);
  if (!picked) {
    return undefined;
  }
  const { repository, git } = picked;
  const remotes = needRemotes(repository);
  const { upstream } = repository.state.HEAD ?? {};
  const usual = remotes.find(({ name }) => name === upstream?.remote) ?? remotes.find(({ name }) => name === 'origin');
  return {
    folder: repository.rootUri,
    home: (usual ?? remotes[0]).location,

    async listFiles() {
      const list = async (...options: string[]) => (await git('ls-files', '-z', ...options)).split('\0').filter(Boolean);
      const deleted = await list('--deleted');
      return (await list('--cached', '--others', '--exclude-standard')).filter(path => !deleted.includes(path));
    },
  };
}

/** Finds the branch that is checked out, and asks the person only when there is a choice. */
export async function pickBranch(): Promise<LocalBranch | undefined> {
  const picked = await pickRepository('Which repository is the pull request for?');
  if (!picked) {
    return undefined;
  }
  const { repository, git } = picked;
  const { HEAD } = repository.state;
  const name = HEAD?.name;
  if (!name) {
    throw new Error('Check out the branch that you want to open a pull request for.');
  }
  const remote = await pickRemote(repository, HEAD);
  if (!remote) {
    return undefined;
  }

  return {
    name,
    home: remote.location,
    onDidChange: repository.state.onDidChange,

    hasUncommittedChanges() {
      const { state } = repository;
      const lists = [state.mergeChanges, state.indexChanges, state.workingTreeChanges, state.untrackedChanges];
      return state.HEAD?.name === name && lists.some(list => list.length > 0);
    },

    async findCommit(branch) {
      const { owner, repo } = branch.repository;
      const known = findRemotes(repository).find(({ location }) => isSameRepository(location, branch.repository));
      // The original of a fork often isn't a remote. Its address differs from the fork's only in the last part.
      const url = remote.url.replace(/[^/:]+\/[^/]+?(\.git)?\/?$/, `${owner}/${repo}$1`);
      // What Git knows about a branch can be months old. Then other people's work would look like part of this one.
      await repository.fetch(known?.name ?? url, `refs/heads/${branch.name}`).catch(error => {
        throw new Error(`Git can’t fetch ${branch.name} from ${owner}/${repo}: ${explain(error)}`, { cause: error });
      });
      return git('rev-parse', 'FETCH_HEAD');
    },

    async readCommits(since) {
      const range = `${since}..refs/heads/${name}`;
      const output = await git('log', '--reverse', '--format=%P%x00%s%x00%b%x01', range);
      return output
        .split('\x01')
        .filter(entry => entry.trim())
        .map(entry => {
          const [parents, subject, body] = entry.trim().split('\0');
          return { subject, body: body.trim(), isMerge: parents.includes(' ') };
        });
    },

    async readChanges(since) {
      const range = `${since}...refs/heads/${name}`;
      const format = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];
      const output = await git('-c', 'core.quotePath=false', 'diff', ...format, range);
      return output
        .split(/^(?=diff --git )/m)
        .filter(Boolean)
        .map(text => ({ name: /^diff --git a\/.* b\/(.*)$/m.exec(text)?.[1] ?? 'a file', text: text.trimEnd() }));
    },

    async push() {
      const { upstream, ahead } = await repository.getBranch(name);
      const isPushed = upstream?.name === name && upstream.remote === remote.name && !ahead;
      if (!isPushed) {
        await repository.push(remote.name, name, true).catch(error => {
          throw new Error(`Git can’t push ${name}: ${explain(error)}`, { cause: error });
        });
      }
      // When a push is refused, VS Code may offer to make a fork, or say that there is a secret in the changes. It
      // doesn't report an error then, so only the branch itself tells where it is now.
      const pushed = await repository.getBranch(name);
      const target = findRemotes(repository).find(({ name }) => name === pushed.upstream?.remote);
      if (!target || pushed.upstream?.name !== name || pushed.ahead) {
        throw new Error(`${name} wasn’t pushed, so there is no pull request yet.`);
      }
      return target.location;
    },
  };
}

async function openGit(): Promise<Git> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  let api: Git;
  try {
    api = (await extension!.activate()).getAPI(1);
  } catch (error) {
    throw new Error('This needs VS Code’s built-in Git support. Check the setting git.enabled.', { cause: error });
  }
  if (api.state !== 'initialized') {
    await new Promise(resolve => api.onDidChangeState(resolve));
  }
  return api;
}

async function pickRepository(title: string): Promise<{ repository: LocalRepository; git: RunGit } | undefined> {
  const api = await openGit();
  const { repositories } = api;
  if (repositories.length === 0) {
    throw new Error('Open the folder of a Git repository first.');
  }
  const repository = repositories.length === 1 ? repositories[0] : await askForRepository(repositories, title);
  if (!repository) {
    return undefined;
  }
  const options = { cwd: repository.rootUri.fsPath, maxBuffer: 100_000_000, windowsHide: true };
  return { repository, git: async (...args) => (await run(api.git.path, args, options)).stdout.trim() };
}

async function askForRepository(repositories: LocalRepository[], title: string): Promise<LocalRepository | undefined> {
  const items = repositories.map(repository => ({
    label: basename(repository.rootUri.path),
    description: repository.state.HEAD?.name,
    repository,
  }));
  const item = await vscode.window.showQuickPick(items, { title });
  return item?.repository;
}

interface Remote {
  name: string;
  url: string;
  location: RepositoryLocation;
}

function findRemotes({ state }: LocalRepository): Remote[] {
  return state.remotes.flatMap(({ name, fetchUrl, pushUrl }) => {
    const url = pushUrl ?? fetchUrl ?? '';
    const location = parseRemoteUrl(url);
    return location ? { name, url, location } : [];
  });
}

function needRemotes(repository: LocalRepository): Remote[] {
  const remotes = findRemotes(repository);
  if (remotes.length === 0) {
    throw new Error('This repository has no remote on GitHub yet.');
  }
  return remotes;
}

async function pickRemote(repository: LocalRepository, { name, upstream }: Branch): Promise<Remote | undefined> {
  const remotes = needRemotes(repository);
  // A new branch often follows the one it was made from, such as origin/main. That says nothing about where it goes.
  const own = remotes.find(remote => upstream?.name === name && upstream?.remote === remote.name);
  if (own || remotes.length === 1) {
    return own ?? remotes[0];
  }
  const items = remotes.map(remote => ({
    label: remote.name,
    description: `${remote.location.owner}/${remote.location.repo}`,
    remote,
  }));
  const item = await vscode.window.showQuickPick(items, { title: `Where should ${name} be pushed to?` });
  return item?.remote;
}

/** Git explains itself in several lines. The ones about its own commands don't help here. */
function explain(error: { stderr?: string; message: string }): string {
  const lines = (error.stderr ?? '').split('\n').map(line => line.trim());
  return lines.filter(line => line && !/^(hint:|To |error: failed to push)/.test(line)).join(' ') || error.message;
}
