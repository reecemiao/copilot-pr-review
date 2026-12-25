// The repositories for the tests that need Git. It is real here: "GitHub" is a folder with bare repositories, and Git
// goes there whenever somebody uses the address of the fake GitHub.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { gitHub } from './fakes.ts';

/** The folder with everything: "octo/shop.git" is on GitHub, and "shop" is the copy that is open in VS Code. */
export let folder = '';
export const branch = 'export-orders';
/** The commits that the main branch and the new one start with. */
export const start = { main: '', branch: '' };

/** Makes a new branch with two commits. Everything else goes back to the start, whatever the test before did. */
export async function resetRepositories(): Promise<void> {
  if (!folder) {
    await createRepositories();
  }
  const old = await git('octo/shop.git', 'for-each-ref', '--format=delete %(refname)', 'refs/heads');
  const others = old.split('\n').filter(line => !line.endsWith('/main'));
  await setRefs('octo/shop.git', [...others, `update refs/heads/main ${start.main}`]);
  await setRefs('shop', [
    `update refs/heads/main ${start.main}`,
    `update refs/remotes/origin/main ${start.main}`,
    `delete refs/remotes/origin/${branch}`,
  ]);
  await git('shop', 'switch', '-q', '--discard-changes', '-C', branch, start.branch);
  await git('shop', 'clean', '-fdxq');
  await git('shop', 'remote', 'set-url', 'origin', `${gitHub.address}/octo/shop.git`);
  await git('shop', 'branch', '-q', '--set-upstream-to', 'origin/main');
  await rm(join(folder, 'rin'), { recursive: true, force: true });
}

/** Moves and deletes many branches at once. */
export async function setRefs(place: string, changes: string[]): Promise<void> {
  const { path } = (await openGit()).git;
  const run = promisify(execFile)(path, ['update-ref', '--stdin'], { cwd: join(folder, place) });
  run.child.stdin!.end(`${changes.join('\n')}\n`);
  await run;
}

/** Commits files to the branch that is checked out. */
export async function commit(subject: string, files: Record<string, string>, body = ''): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, 'shop', path)), { recursive: true });
    await writeFile(join(folder, 'shop', path), content);
  }
  await git('shop', 'add', '.');
  await git('shop', 'commit', '-q', '-m', subject, ...(body ? ['-m', body] : []));
}

/** Puts files on the main branch, here and on GitHub. */
export async function putOnMain(files: Record<string, string>, fromStart = true): Promise<void> {
  if (fromStart) {
    await resetRepositories();
  }
  await git('shop', 'switch', '-q', 'main');
  if (Object.keys(files).length) {
    await commit('Add files', files);
    await git('shop', 'push', '-q', 'origin', 'main');
  }
}

/** Makes VS Code look at what Git did. By itself, it notices that only after a while. */
export async function refreshGit(): Promise<void> {
  await (await openGit()).repositories[0].status();
}

async function createRepositories(): Promise<void> {
  folder = await mkdtemp(join(tmpdir(), 'copilot-pr-review-'));
  gitHub.folder = folder;
  await git('.', 'init', '-q', '--bare', '-b', 'main', 'octo/shop.git');
  await git('.', 'init', '-q', '-b', 'main', 'shop');
  const settings = {
    'user.name': 'Test',
    'user.email': 'test@example.com',
    'commit.gpgSign': 'false',
    'core.autocrlf': 'false',
    'maintenance.auto': 'false',
    [`url.${folder.replaceAll('\\', '/')}/.insteadOf`]: `${gitHub.address}/`,
  };
  for (const [name, value] of Object.entries(settings)) {
    await git('shop', 'config', name, value);
  }
  await git('shop', 'remote', 'add', 'origin', `${gitHub.address}/octo/shop.git`);
  await commit('Start', { 'export.ts': 'start();\n' });
  await git('shop', 'push', '-q', 'origin', 'main');
  start.main = await git('shop', 'rev-parse', 'main');
  await git('shop', 'switch', '-q', '-c', branch);
  await commit('Export orders', { 'export.ts': 'toCsv();\n' }, 'Support asked for this.');
  await commit('Test the export', { 'export.ts': 'toCsv();\ntest();\n' });
  start.branch = await git('shop', 'rev-parse', branch);
  await (await openGit()).openRepository(vscode.Uri.file(join(folder, 'shop')));
}

export async function removeRepositories(): Promise<void> {
  // VS Code may still be looking at the files.
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

interface Git {
  git: { path: string };
  repositories: { status: () => Promise<void> }[];
  openRepository: (root: vscode.Uri) => Promise<unknown>;
}

export async function openGit(): Promise<Git> {
  return (await vscode.extensions.getExtension('vscode.git')!.activate()).getAPI(1);
}

export async function git(place: string, ...args: string[]): Promise<string> {
  const { path } = (await openGit()).git;
  return (await promisify(execFile)(path, args, { cwd: join(folder, place) })).stdout.trim();
}

/** What the extension posted to an address of the fake GitHub. */
export function posts(path: string): Record<string, unknown>[] {
  return gitHub.requests.filter(({ request }) => request === `POST ${path}`).map(({ body }) => JSON.parse(body));
}
