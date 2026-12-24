// The tests for opening a pull request. Git is real here: "GitHub" is a folder with bare repositories, and Git goes
// there whenever somebody uses the address of the fake GitHub.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { gitHub, hasTab, page, person, until, type FakeCopilot } from './fakes.ts';

const branch = 'export-orders';
const draft = 'Export orders as CSV\n\nSupport asked for this.';
let folder = '';
/** The commits that the main branch and the new one start with. */
const start = { main: '', branch: '' };

export const newPullRequestTests: Record<string, (copilot: FakeCopilot) => Promise<void>> = {
  'opens a pull request with Copilot’s draft': async copilot => {
    await prepare();
    assert.deepEqual(await page('#from, #into, #reviewers'), [`From ${branch} in octo/shop`, 'main', 'Nobody yet']);
    assert.deepEqual(await page('#title, #body'), ['Export orders', '']);
    assert.deepEqual(await page('#count, #commits li'), ['2 commits', 'Export orders', 'Test the export']);
    assert.deepEqual(await page('.warning'), []);

    copilot.answer = async report => report(draft);
    await page('#draft', 'click');
    await until(async () => (await page('#title'))[0] === 'Export orders as CSV');
    assert.deepEqual(await page('#body'), ['Support asked for this.']);
    const [{ prompt }] = copilot.requests;
    assert.match(prompt, /export-orders, which goes into main[^]*- Export orders\n {2}Support asked for this\.\n- Test the export/);
    assert.match(prompt, /diff --git a\/export\.ts b\/export\.ts\n[^]*\n\+toCsv\(\);/);

    await page('#body', 'type', 'Support asked for this. Please look at the header.\n');
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] === 'octo/shop#8 is open. Look at it on GitHub');
    assert.deepEqual(posts('/repos/octo/shop/pulls'), [
      {
        title: 'Export orders as CSV',
        body: 'Support asked for this. Please look at the header.',
        head: branch,
        base: 'main',
        draft: false,
      },
    ]);
    assert.deepEqual(person.errors, []);
    assert.deepEqual(await page('#open'), [], 'nobody can open it twice');
    assert.deepEqual(posts('/repos/octo/shop/pulls/8/requested_reviewers'), []);
  },

  'pushes the branch, and never the one that it was made from': async () => {
    await prepare();
    // This is what a plain "git switch -c export-orders origin/main" leaves behind.
    assert.equal(await git('shop', 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`), 'origin/main');
    const main = await git('octo/shop.git', 'rev-parse', 'main');

    await page('#open', 'click');
    await until(async () => posts('/repos/octo/shop/pulls').length === 1);
    assert.equal(await git('octo/shop.git', 'rev-parse', branch), await git('shop', 'rev-parse', branch));
    assert.equal(await git('octo/shop.git', 'rev-parse', 'main'), main);
    assert.equal(await git('shop', 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`), `origin/${branch}`);
  },

  'pushes nothing before the person opens the pull request': async copilot => {
    await prepare();
    copilot.answer = async report => report(draft);
    await page('#draft', 'click');
    await until(async () => (await page('#drafted')).length === 1);
    assert.equal(await git('octo/shop.git', 'branch', '--list', branch), '');
    assert.deepEqual(gitHub.requests.filter(({ request }) => /^POST (?!\/api\/graphql)/.test(request)), []);
  },

  'brings the old text back after a draft': async copilot => {
    await prepare();
    await page('#title', 'type', 'My title');
    await page('#body', 'type', 'My text');
    copilot.answer = async report => report(draft);
    await page('#draft', 'click');
    await until(async () => (await page('#drafted')).length === 1);
    assert.deepEqual(await page('#title, #body'), ['Export orders as CSV', 'Support asked for this.']);
    await page('#undo', 'click');
    assert.deepEqual(await page('#title, #body, #drafted'), ['My title', 'My text']);
  },

  'goes on when the person doesn’t want a draft after all': async copilot => {
    await prepare();
    person.picks.push(null);
    await page('#draft', 'click');
    await until(async () => (await page('#draft:not(:disabled)'))[0] === 'Write with Copilot');
    assert.deepEqual(await page('#title'), ['Export orders']);
    assert.deepEqual(copilot.requests, []);
    assert.deepEqual(person.errors, []);
  },

  'opens a draft for another branch, and asks the reviewers': async () => {
    await prepare();
    await git('shop', 'push', '-q', 'origin', 'main:refs/heads/release');
    person.picks.push('release', ['mika', 'backend']);
    await page('#choose-base', 'click');
    await until(async () => (await page('#into'))[0] === 'release');
    assert.deepEqual(person.choices, ['main', 'release'], 'the default branch first, and not the branch itself');
    person.choices.length = 0;
    await page('#choose-reviewers', 'click');
    await until(async () => (await page('#reviewers'))[0] === 'mika, octo/backend');
    assert.deepEqual(person.choices, ['mika', 'rin', 'backend'], 'not the person themselves');

    await page('#is-draft', 'click');
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0].startsWith('octo/shop#8 is open.'));
    const [{ base, draft }] = posts('/repos/octo/shop/pulls');
    assert.deepEqual([base, draft], ['release', true]);
    assert.deepEqual(posts('/repos/octo/shop/pulls/8/requested_reviewers'), [
      { reviewers: ['mika'], team_reviewers: ['backend'] },
    ]);
  },

  'says that the pull request is open even if the reviewers can’t be asked': async () => {
    gitHub.answers['/repos/octo/shop/pulls/8/requested_reviewers'] = [422, { message: 'mika has left.' }];
    await prepare();
    person.picks.push(['mika']);
    await page('#choose-reviewers', 'click');
    await until(async () => (await page('#reviewers'))[0] === 'mika');
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] !== '');
    assert.deepEqual(await page('#result'), [
      'octo/shop#8 is open. Look at it on GitHub\nThe reviewers couldn’t be asked. GitHub answered 422: mika has left.',
    ]);
    assert.deepEqual(await page('#open'), []);
  },

  'doesn’t show other people’s work because Git’s copy of the main branch is old': async () => {
    await prepare(async () => {
      // Somebody merged something, and this branch has it already. Only origin/main on this computer doesn't.
      const tree = `${start.main}^{tree}`;
      const merged = await git('shop', 'commit-tree', '-m', 'Somebody else’s work', '-p', start.main, tree);
      await git('shop', 'push', '-q', 'origin', `${merged}:refs/heads/main`);
      await git('shop', 'update-ref', 'refs/remotes/origin/main', start.main);
      await git('shop', 'reset', '-q', '--hard', merged);
      await commit('My own work', 'own();\n');
    });
    assert.deepEqual(await page('#commits li'), ['My own work']);
  },

  'follows the template of the repository': async copilot => {
    gitHub.answers['/api/graphql'] = templates({ filename: 'pull_request_template.md', body: '## Why\n' });
    await prepare();
    assert.deepEqual(await page('#body'), ['## Why\n']);
    copilot.answer = async report => report(draft);
    await page('#draft', 'click');
    await until(async () => copilot.requests.length === 1);
    assert.match(copilot.requests[0].prompt, /# Template\n## Why\n/);
  },

  'lets the person pick one of several templates': async () => {
    gitHub.answers['/api/graphql'] = templates({ filename: 'bug.md', body: 'Bug' }, { filename: 'feature.md', body: 'Feature' });
    person.picks.push('feature.md');
    await prepare();
    assert.deepEqual(person.choices, ['bug.md', 'feature.md']);
    assert.deepEqual(await page('#body'), ['Feature']);
  },

  'points out what the person should know first': async () => {
    const url = `${gitHub.address}/octo/shop/pull/3`;
    gitHub.answers[`/repos/octo/shop/pulls?state=open&head=octo%3A${branch}`] = [200, [{ title: 'Export', html_url: url }]];
    gitHub.answers['/api/graphql'] = [500, { message: 'Try later.' }];
    await prepare(async () => {
      await writeFile(join(folder, 'shop', 'export.ts'), 'unfinished();\n');
    });
    assert.deepEqual(await page('.warning'), [
      'The template for descriptions can’t be read. GitHub answered 500: Try later.',
      `This branch already has an open pull request, “Export”: ${url}`,
      'Some of your changes aren’t committed yet. They won’t be part of the pull request.',
    ]);
    assert.deepEqual(await page('.warning a'), [url]);
  },

  'notices commits that are made while the tab is open': async () => {
    await prepare();
    await commit('Name the columns', 'columns();\n');
    // VS Code notices by itself what Git does, but only after a while.
    await (await openGit()).repositories[0].status();
    await until(async () => (await page('#commits li')).at(-1) === 'Name the columns');
  },

  'keeps everything when GitHub refuses, and lets the person try again': async () => {
    const path = '/repos/octo/shop/pulls';
    const accepted = gitHub.answers[path];
    gitHub.answers[path] = [422, { message: 'Validation Failed', errors: [{ message: 'Not today' }] }];
    await prepare();
    await page('#title', 'type', 'My title');
    await page('#open', 'click');
    const reason = 'GitHub answered 422: Validation Failed: Not today';
    await until(async () => (await page('#result'))[0] === reason);
    assert.deepEqual(person.errors, [reason]);
    gitHub.answers[path] = accepted;
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0].startsWith('octo/shop#8 is open.'));
    assert.deepEqual(posts(path).map(({ title }) => title), ['My title', 'My title']);
  },

  'opens nothing when Git can’t push': async () => {
    // Somebody else pushed to a branch with the same name.
    await prepare(async () => {
      const other = await git('shop', 'commit-tree', '-m', 'Something else', '-p', 'origin/main', 'origin/main^{tree}');
      await git('shop', 'push', '-q', 'origin', `${other}:refs/heads/${branch}`);
    });
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] !== '');
    assert.match((await page('#result'))[0], /^Git can’t push export-orders: ! \[rejected\] +export-orders -> export-orders/);
    assert.doesNotMatch((await page('#result'))[0], /hint:|\nTo /);
    assert.deepEqual(posts('/repos/octo/shop/pulls'), []);
  },

  'opens nothing when VS Code keeps a refused push to itself': async () => {
    await prepare();
    const { repositories } = await openGit();
    const prototype = Object.getPrototypeOf(repositories[0]);
    const { push } = prototype;
    prototype.push = async () => {};
    try {
      await page('#open', 'click');
      await until(async () => (await page('#result'))[0] !== '');
    } finally {
      prototype.push = push;
    }
    assert.deepEqual(await page('#result'), [`${branch} wasn’t pushed, so there is no pull request yet.`]);
    assert.deepEqual(posts('/repos/octo/shop/pulls'), []);
  },

  'opens a pull request from a fork in the original': async () => {
    await prepare(async () => {
      await git('.', 'clone', '-q', '--bare', 'octo/shop.git', 'rin/shop.git');
      await git('shop', 'remote', 'set-url', 'origin', `${gitHub.address}/rin/shop.git`);
    });
    assert.deepEqual(await page('#from, #into'), [`From ${branch} in rin/shop`, 'main in octo/shop']);
    assert.deepEqual(await page('#count'), ['2 commits'], 'the original isn’t a remote, but Git can fetch from it');
    await page('#open', 'click');
    await until(async () => posts('/repos/octo/shop/pulls').length === 1);
    assert.equal(posts('/repos/octo/shop/pulls')[0].head, `rin:${branch}`);
    assert.equal(await git('rin/shop.git', 'rev-parse', branch), await git('shop', 'rev-parse', branch));
    assert.equal(await git('octo/shop.git', 'branch', '--list', branch), '');
  },

  'stops when there is nothing to open': async () => {
    await prepare(async () => {
      await git('shop', 'reset', '-q', '--hard', 'origin/main');
    });
    assert.deepEqual(await page('#count'), ['No commits']);
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] === `${branch} has no commits that main doesn’t have.`);
    assert.equal(await git('octo/shop.git', 'branch', '--list', branch), '');
  },

  'stops on the default branch': async () => {
    await createBranch();
    await git('shop', 'switch', '-q', 'main');
    await openPullRequest();
    assert.deepEqual(person.errors, ['You are on main. Create a branch for your changes first.']);
    assert.equal(hasTab(), false);
  },

  'stops without a branch': async () => {
    await createBranch();
    await git('shop', 'switch', '-q', '--detach');
    await openPullRequest();
    assert.deepEqual(person.errors, ['Check out the branch that you want to open a pull request for.']);
    assert.equal(hasTab(), false);
  },

  'stops without a remote on GitHub': async () => {
    await createBranch();
    await git('shop', 'remote', 'set-url', 'origin', join(folder, 'octo', 'shop.git'));
    await openPullRequest();
    assert.deepEqual(person.errors, ['This repository has no remote on GitHub yet.']);
    assert.deepEqual(gitHub.requests, []);
  },
};

function templates(...pullRequestTemplates: { filename: string; body: string }[]): [number, unknown] {
  return [200, { data: { repository: { pullRequestTemplates } } }];
}

/** Makes a branch with two commits, changes it further if a test needs that, and opens the tab for it. */
async function prepare(change?: () => Promise<void>): Promise<void> {
  await createBranch();
  await change?.();
  await openPullRequest();
  await page('main');
}

async function openPullRequest(): Promise<void> {
  // VS Code notices by itself what Git does, but only after a while.
  const [repository] = (await openGit()).repositories;
  await repository.status();
  await vscode.commands.executeCommand('copilotPrReview.openPullRequest');
}

async function createBranch(): Promise<void> {
  if (!folder) {
    await createRepositories();
  }
  // Everything goes back to the start, whatever the test before did.
  await git('octo/shop.git', 'update-ref', 'refs/heads/main', start.main);
  await Promise.all([
    git('octo/shop.git', 'for-each-ref', '--format=%(refname)', 'refs/heads').then(async refs => {
      const others = refs.split('\n').filter(ref => ref !== 'refs/heads/main');
      await Promise.all(others.map(ref => git('octo/shop.git', 'update-ref', '-d', ref)));
    }),
    rm(join(folder, 'rin'), { recursive: true, force: true }),
  ]);
  await git('shop', 'remote', 'set-url', 'origin', `${gitHub.address}/octo/shop.git`);
  await git('shop', 'update-ref', 'refs/remotes/origin/main', start.main);
  await git('shop', 'update-ref', '-d', `refs/remotes/origin/${branch}`);
  await git('shop', 'switch', '-q', '--discard-changes', '-C', branch, start.branch);
  await git('shop', 'branch', '-q', '--set-upstream-to', 'origin/main');
}

async function commit(subject: string, content: string, body = ''): Promise<void> {
  await writeFile(join(folder, 'shop', 'export.ts'), content);
  await git('shop', 'add', '.');
  await git('shop', 'commit', '-q', '-m', subject, ...(body ? ['-m', body] : []));
}

async function createRepositories(): Promise<void> {
  folder = await mkdtemp(join(tmpdir(), 'copilot-pr-review-'));
  await git('.', 'init', '-q', '--bare', '-b', 'main', 'octo/shop.git');
  await git('.', 'init', '-q', '-b', 'main', 'shop');
  const settings = {
    'user.name': 'Test',
    'user.email': 'test@example.com',
    'commit.gpgSign': 'false',
    'core.autocrlf': 'false',
    [`url.${folder.replaceAll('\\', '/')}/.insteadOf`]: `${gitHub.address}/`,
  };
  for (const [name, value] of Object.entries(settings)) {
    await git('shop', 'config', name, value);
  }
  await git('shop', 'remote', 'add', 'origin', `${gitHub.address}/octo/shop.git`);
  await commit('Start', 'start();\n');
  await git('shop', 'push', '-q', 'origin', 'main');
  start.main = await git('shop', 'rev-parse', 'main');
  await git('shop', 'switch', '-q', '-c', branch);
  await commit('Export orders', 'toCsv();\n', 'Support asked for this.');
  await commit('Test the export', 'toCsv();\ntest();\n');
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

async function openGit(): Promise<Git> {
  return (await vscode.extensions.getExtension('vscode.git')!.activate()).getAPI(1);
}

async function git(place: string, ...args: string[]): Promise<string> {
  const { path } = (await openGit()).git;
  return (await promisify(execFile)(path, args, { cwd: join(folder, place) })).stdout.trim();
}

function posts(path: string): Record<string, unknown>[] {
  return gitHub.requests.filter(({ request }) => request === `POST ${path}`).map(({ body }) => JSON.parse(body));
}
