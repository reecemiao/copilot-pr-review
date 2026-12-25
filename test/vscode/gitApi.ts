// Answers the way GitHub does when somebody reads or changes files. Behind it are real repositories, so a test can look
// at them with Git afterwards.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Answer = [status: number, content: unknown, headers?: Record<string, string>];

/** The open pull requests, by the names of their branches. Git doesn't know about those. */
export const openPullRequests = new Map<string, { number: number; url: string }>();

interface Entry {
  path: string;
  sha: string;
}

/** The folder has a bare repository for each owner and name. Returns undefined for a request that isn't about files. */
export async function answerFromGit(folder: string, method: string, path: string, body: string): Promise<Answer | undefined> {
  const input = body ? JSON.parse(body) : {};
  if (path === '/api/graphql') {
    return answerQuery(folder, input);
  }
  const [, place, base, head] = /^\/repos\/([^/]+\/[^/]+)\/compare\/(.+)\.\.\.(\w+)$/.exec(path) ?? [];
  if (place) {
    const files = await listChanges(folder, place, decodeURIComponent(base), head).catch(() => undefined);
    return files ? [200, { files }] : [404, { message: 'Not Found' }];
  }
  // GitHub sends people to another server for this.
  const [, archive] = /^\/repos\/([^/]+\/[^/]+\/)tarball\/(?=\w+$)/.exec(path) ?? [];
  if (archive) {
    return [302, '', { location: path.replace(/^\/repos\/(.*)tarball/, '/codeload/$1legacy.tar.gz') }];
  }
  const [, from, version] = /^\/codeload\/(.+)\/legacy\.tar\.gz\/(\w+)$/.exec(path) ?? [];
  if (from) {
    const prefix = `--prefix=${from.replace('/', '-')}-${version.slice(0, 7)}/`;
    const options = { cwd: join(folder, `${from}.git`), maxBuffer: 100_000_000, encoding: 'buffer' } as const;
    return new Promise(resolve =>
      execFile('git', ['archive', '--format=tar.gz', prefix, version], options, (error, output) =>
        resolve(error ? [404, { message: 'Not Found' }] : [200, output]),
      ),
    );
  }
  const [, files, file, commitOrBranch] = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)\?ref=(\w+)$/.exec(path) ?? [];
  if (files && folder) {
    const read = gitIn(join(folder, `${files}.git`))(['cat-file', 'blob', `${commitOrBranch}:${decodeURIComponent(file)}`]);
    return read.then(text => [200, text] as Answer, () => [404, { message: 'Not Found' }] as Answer);
  }
  const [, owner, repo, request] = /^\/repos\/([^/]+)\/([^/]+)\/git\/(.*)$/.exec(path) ?? [];
  if (!request) {
    return undefined;
  }
  const git = gitIn(join(folder, owner, `${repo}.git`));
  const [, kind, name = ''] = /^(\w+)(?:\/(.*))?$/.exec(request)!;
  const notFound: Answer = [404, { message: 'Not Found' }];
  switch (`${method} ${kind}`) {
    case 'GET ref': {
      const sha = await git(['rev-parse', '--verify', '-q', `refs/${decodeURIComponent(name)}`]).catch(() => '');
      return sha ? [200, { object: { sha } }] : notFound;
    }
    case 'GET trees': {
      const [sha, isRecursive] = name.split('?recursive=');
      const lines = (await git(['ls-tree', '-z', '-l', ...(isRecursive ? ['-r', '-t'] : []), sha])).split('\0').filter(Boolean);
      const tree = lines.map(line => {
        const [, mode, type, sha, size, path] = /^(\d+) (\w+) (\w+) +(\d+|-)\t(.*)$/s.exec(line)!;
        return { mode, type, sha, path, ...(type === 'blob' && { size: Number(size) }) };
      });
      return [200, { tree }];
    }
    case 'GET blobs':
      return [200, await git(['cat-file', 'blob', name])];
    case 'GET commits':
      return [200, { tree: { sha: await git(['rev-parse', `${name}^{tree}`]) } }];
    case 'POST blobs':
      return [201, { sha: await git(['hash-object', '-w', '--stdin'], input.content) }];
    case 'POST trees':
      return [201, { sha: await writeTree(git, input.tree) }];
    case 'POST commits':
      return [201, { sha: await commit(git, input.tree, input.parents, input.message) }];
    case 'POST refs': {
      const isNew = await git(['update-ref', input.ref, input.sha, '']).then(() => true, () => false);
      return isNew ? [201, {}] : [422, { message: 'Reference already exists' }];
    }
    case 'DELETE refs':
      await git(['update-ref', '-d', `refs/${decodeURIComponent(name)}`]);
      return [204, ''];
    case 'PATCH refs': {
      const isNext = await git(['merge-base', '--is-ancestor', `refs/${name}`, input.sha]).then(() => true, () => false);
      if (!isNext) {
        return [422, { message: 'Update is not a fast forward' }];
      }
      await git(['update-ref', `refs/${name}`, input.sha]);
      return [200, {}];
    }
  }
  return undefined;
}

/** Lists what a branch has changed since it left another one, the way GitHub does for a pull request. */
export async function listChanges(folder: string, place: string, base: string, commit: string): Promise<object[]> {
  const git = gitIn(join(folder, `${place}.git`));
  const changes = await git(['diff', '--no-color', '--no-renames', '--full-index', `${base}...${commit}`]);
  return changes.split(/^diff --git /m).slice(1).map(text => {
    const [, filename] = /^a\/(.+?) b\//.exec(text)!;
    const [, before, after] = /^index (\w+)\.\.(\w+)/m.exec(text)!;
    const status = /^new file/m.test(text) ? 'added' : /^deleted file/m.test(text) ? 'removed' : 'modified';
    const [patch] = /^@@ [^]*(?=\n)/m.exec(text) ?? [];
    return { filename, status, sha: status === 'removed' ? before : after, ...(patch && { patch }) };
  });
}

type RunGit = (args: string[], input?: string, index?: string) => Promise<string>;

async function answerQuery(folder: string, { query, variables }: { query: string; variables: any }): Promise<Answer | undefined> {
  const files = [...query.matchAll(/(\w+): object\(oid: "(\w+)"\)/g)];
  if (files.length) {
    const git = gitIn(join(folder, variables.owner, `${variables.repo}.git`));
    const texts = files.map(async ([, name, sha]) => {
      const text = await git(['cat-file', 'blob', sha]);
      return [name, { text: text.slice(0, 512_000), isTruncated: text.length > 512_000 }];
    });
    return [200, { data: { repository: Object.fromEntries(await Promise.all(texts)) } }];
  }
  if (query.includes('defaultBranchRef')) {
    const git = gitIn(join(folder, variables.owner, `${variables.repo}.git`));
    const refs = (await git(['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'])).split('\n').map(line => {
      const [name, oid] = line.split(' ');
      return { name, target: { oid }, associatedPullRequests: { nodes: [openPullRequests.get(name)].filter(Boolean) } };
    });
    const nodes = refs.filter(({ name }) => name.includes(variables.name));
    return [200, { data: { repository: { defaultBranchRef: refs.find(({ name }) => name === 'main'), refs: { nodes } } } }];
  }
  if (!query.includes('createCommitOnBranch')) {
    return undefined;
  }
  const { branch, expectedHeadOid, message, fileChanges } = variables.input;
  const git = gitIn(join(folder, `${branch.repositoryNameWithOwner}.git`));
  const ref = `refs/heads/${branch.branchName}`;
  if ((await git(['rev-parse', ref])) !== expectedHeadOid) {
    return [200, { data: null, errors: [{ type: 'STALE_DATA', message: `Expected branch to point to "${expectedHeadOid}".` }] }];
  }
  const added: Entry[] = [];
  for (const { path, contents } of fileChanges.additions) {
    added.push({ path, sha: await git(['hash-object', '-w', '--stdin'], Buffer.from(contents, 'base64').toString()) });
  }
  const sha = await commit(git, await writeTree(git, added, expectedHeadOid), [expectedHeadOid], [message.headline, message.body].filter(Boolean).join('\n\n'));
  await git(['update-ref', ref, sha]);
  const url = `https://git.example.com/commit/${sha.slice(0, 7)}`;
  return [200, { data: { createCommitOnBranch: { commit: { sha, url } } } }];
}

/** Makes a tree from files, on top of the ones that a commit has already. */
async function writeTree(git: RunGit, files: Entry[], base?: string): Promise<string> {
  const index = join(tmpdir(), `index-${randomUUID()}`);
  try {
    await git(base ? ['read-tree', base] : ['read-tree', '--empty'], '', index);
    await git(['update-index', '--index-info'], files.map(({ path, sha }) => `100644 ${sha}\t${path}\n`).join(''), index);
    return await git(['write-tree'], '', index);
  } finally {
    await rm(index, { force: true });
  }
}

async function commit(git: RunGit, tree: string, parents: string[], message: string): Promise<string> {
  return git(['commit-tree', tree, '-m', message, ...parents.flatMap(parent => ['-p', parent])]);
}

/** What is behind a sha never changes. Starting Git for the same one again would take most of the tests' time. */
const known = new Map<string, Promise<string>>();

function gitIn(repository: string): RunGit {
  const person = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
  const run: RunGit = (args, input = '', index) =>
    new Promise((resolve, reject) => {
      const env = { ...process.env, ...person, ...(index && { GIT_INDEX_FILE: index }) };
      const child = execFile('git', args, { cwd: repository, env, maxBuffer: 100_000_000 }, (error, output) =>
        error ? reject(error) : resolve(['cat-file', 'diff'].includes(args[0]) ? output : output.trim()),
      );
      child.stdin!.end(input);
    });
  return (args, input, index) => {
    // Behind the name of a branch, there can be something new.
    if (!['cat-file', 'hash-object', 'ls-tree'].includes(args[0]) || args.at(-1)!.startsWith('HEAD:')) {
      return run(args, input, index);
    }
    const key = [repository, ...args, input].join('\0');
    known.set(key, known.get(key) ?? run(args, input));
    return known.get(key)!;
  };
}
