// Runs inside VS Code. Only GitHub, Copilot and the person are fake. The review tab and the diff editor are real.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { betterFindingsTests } from './betterFindings.ts';
import { docsTests } from './docs.ts';
import { activity, gitHub, hasTab, list, page, person, startGitHub, until, type FakeCopilot } from './fakes.ts';
import { openPullRequests } from './gitApi.ts';
import { laterRoundsTests } from './laterRounds.ts';
import { newPullRequestTests } from './newPullRequest.ts';
import { newsTests } from './news.ts';
import { removeRepositories } from './repositories.ts';

const patch = [
  '@@ -1,4 +1,4 @@',
  ' function toCsv(rows) {',
  "-  if (!rows.length) return '';",
  "-  return rows.join('\\n');",
  '+  const header = Object.keys(rows[0]);',
  "+  return [header, ...rows].join('\\n');",
  ' }',
].join('\n');
const file = { filename: 'src/export.ts', status: 'modified', patch };
const newVersion = "function toCsv(rows) {\n  const header = Object.keys(rows[0]);\n  return [header, ...rows].join('\\n');\n}\n";
const oldVersion = "function toCsv(rows) {\n  if (!rows.length) return '';\n  return rows.join('\\n');\n}\n";

const crash = {
  file: 'src/export.ts',
  line: 3, // It is line 2.
  code: '  const header = Object.keys(rows[0]);',
  severity: 'major',
  category: 'bug',
  title: 'An empty export crashes',
  comment: '`rows[0]` is undefined without orders.',
  suggestion: '  const header = Object.keys(rows[0] ?? {});',
};
const removed = { ...crash, line: 2, code: "  if (!rows.length) return '';", title: 'The check is gone', comment: 'Why?', suggestion: '' };
const misquoted = { ...crash, code: 'send(rows)', title: 'Commas break the columns', comment: 'Values aren’t quoted.', suggestion: '' };
const summary = { summary: 'One thing to fix.' };
const lines = (...objects: object[]) => objects.map(object => JSON.stringify(object)).join('\n');

const tests: Record<string, (copilot: FakeCopilot) => Promise<void>> = {
  'shows what Copilot found': async copilot => {
    await review(`${gitHub.address}/octo/shop/pull/7/files`);

    assert.deepEqual(person.choices, ['Auto', 'GPT Large'], 'Auto comes first, and nothing is listed twice');
    assert.deepEqual(person.signIns, ['github-enterprise: repo']);
    assert.deepEqual([...new Set(gitHub.requests.map(({ token }) => token))], ['Bearer test-token']);
    assert.deepEqual(copilot.requests.map(({ model }) => model), ['auto']);
    assert.match(copilot.requests[0].prompt, /Export orders[^]*Adds a CSV export\.[^]*\n2\|\+  const header/);

    assert.deepEqual(await page('h1, h1 + p'), ['Export orders', 'octo/shop#7 by octocat']);
    assert.deepEqual(await page('h2'), ['src/export.ts', 'Your review']);
    assert.deepEqual(await page('article h3'), ['An empty export crashes', 'The check is gone', 'Commas break the columns']);
    assert.deepEqual(await page('article span'), ['bug', 'Line 2', 'bug', 'Removed line 2', 'bug', 'Not in the changes']);
    assert.deepEqual(await page('#finding-0 .commented'), ['\t2\t+\t  const header = Object.keys(rows[0]);']);
    assert.deepEqual(await page('.suggestion pre'), ['  const header = Object.keys(rows[0] ?? {});']);
    assert.deepEqual(await page('#count, .warning'), ['No findings selected']);
    assert.deepEqual(person.errors, []);
  },

  'posts what the person picked, the way they left it': async () => {
    await review();
    await page('#finding-0 input', 'click');
    await page('#finding-1 header button', 'click');
    await page('#finding-1 textarea', 'type', 'Please bring it back.');
    assert.deepEqual(await page('#count, #selected a'), ['2 findings selected', 'An empty export crashes', 'The check is gone']);
    await page('[value=REQUEST_CHANGES]', 'click');
    await page('#overall', 'type', 'Two things.\n');
    await page('#post', 'click');
    await until(async () => (await page('#result'))[0] === 'Review posted. Open it on GitHub');

    assert.deepEqual(postedReviews(), [
      {
        commit_id: 'abc123',
        event: 'REQUEST_CHANGES',
        body: 'Two things.',
        comments: [
          {
            path: 'src/export.ts',
            side: 'RIGHT',
            line: 2,
            body: '`rows[0]` is undefined without orders.\n\n```suggestion\n  const header = Object.keys(rows[0] ?? {});\n```',
          },
          { path: 'src/export.ts', side: 'LEFT', line: 2, body: 'Please bring it back.' },
        ],
      },
    ]);
    assert.deepEqual(await page('#post'), [], 'nobody can post it twice');
    assert.equal((await page('#finding-0 input:disabled')).length, 1);
  },

  'leaves out what the person takes back': async () => {
    await review();
    await page('#finding-0 input', 'click');
    await page('#finding-1 input', 'click');
    await page('#finding-0 input', 'click');
    await page('#post', 'click');
    await until(async () => postedReviews().length === 1);
    assert.deepEqual(postedReviews()[0].comments.map(({ body }) => body), ['Why?']);
    assert.equal(postedReviews()[0].event, 'COMMENT');
  },

  'posts nothing that GitHub would turn down': async () => {
    await review();
    await page('#post', 'click');
    assert.deepEqual(await page('#result'), ['Select a finding or write an overall comment first.']);
    await page('#finding-0 header button', 'click');
    await page('#finding-0 textarea', 'type', ' ');
    await page('#post', 'click');
    assert.deepEqual(await page('#result'), ['A selected comment is empty.']);
    assert.deepEqual(postedReviews(), []);
  },

  'approves without a comment': async () => {
    await review();
    await page('[value=APPROVE]', 'click');
    await until(async () => (await page('#problems'))[0] === 'No check has failed, and no comment is open.');
    await page('#post', 'click');
    await until(async () => postedReviews().length === 1);
    assert.deepEqual(postedReviews(), [{ commit_id: 'abc123', event: 'APPROVE', body: '', comments: [] }]);
  },

  'lets the person try again when a review isn’t accepted': async () => {
    const path = '/repos/octo/shop/pulls/7/reviews';
    const accepted = gitHub.answers[path];
    gitHub.answers[path] = [422, { message: 'Unprocessable Entity', errors: ['Not today'] }];
    await review();
    await page('#finding-0 input', 'click');
    await page('#post', 'click');
    const reason = 'GitHub answered 422: Unprocessable Entity: Not today';
    await until(async () => (await page('#result'))[0] === reason);
    assert.deepEqual(person.errors, [reason]);

    gitHub.answers[path] = accepted;
    await page('#post', 'click');
    await until(async () => (await page('#result'))[0].startsWith('Review posted.'));
    const [first, second] = postedReviews();
    assert.deepEqual(first, second);
  },

  'takes only comments on the person’s own pull request': async () => {
    gitHub.answers['/user'] = [200, { login: 'octocat' }];
    await review();
    assert.deepEqual(await page('input:disabled'), ['APPROVE', 'REQUEST_CHANGES']);
    assert.match((await page('#own'))[0], /own pull request/);
  },

  'puts the summary and findings without a line into the overall comment': async () => {
    await review();
    assert.deepEqual(await page('#finding-2 input'), []);
    await page('#insert-summary', 'click');
    await page('#finding-2 button', 'click');
    assert.deepEqual(await page('#overall'), ['One thing to fix.\n\n`src/export.ts`: Values aren’t quoted.']);
  },

  'opens the diff at a finding': async () => {
    await review();
    await page('#finding-0 .open-diff', 'click');
    await until(async () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff);
    const { original, modified } = vscode.window.tabGroups.activeTabGroup.activeTab!.input as vscode.TabInputTextDiff;
    const text = async (uri: vscode.Uri) => (await vscode.workspace.openTextDocument(uri)).getText().replaceAll('\r\n', '\n');
    assert.equal(await text(original), oldVersion);
    assert.equal(await text(modified), newVersion);
    await until(async () => vscode.window.activeTextEditor?.selection.start.line === 1);
    assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), modified.toString());
  },

  'says when Copilot didn’t see everything': async copilot => {
    gitHub.answers['/repos/octo/shop/pulls/7/files?per_page=100&page=1'] = [200, [file, { filename: 'logo.png', status: 'added' }]];
    copilot.answer = async report => report(`${lines(crash)}\n{"file":"src/exp`);
    await review();
    assert.deepEqual(await page('.warning'), [
      'Copilot’s answer broke off or can’t be read in full, so findings may be missing.',
      'Copilot saw only 1 of the 2 changed files. The rest is binary or too long: logo.png.',
    ]);
    assert.deepEqual(await page('#insert-summary'), [], 'there is no summary');
  },

  'says when Copilot found nothing': async copilot => {
    copilot.answer = async report => report(lines(summary));
    await review();
    assert.deepEqual(await page('main > p:last-child, .warning'), ['Copilot found no problems.']);
  },

  'treats everything from Copilot and GitHub as plain text': async copilot => {
    const attack = '</script><img src=x onerror="document.body.textContent = 1"><b>bold</b>';
    gitHub.answers['/repos/octo/shop/pulls/7'] = [200, { ...pullRequest, title: attack }];
    copilot.answer = async report => report(lines({ ...crash, title: attack, comment: attack }, { summary: attack }));
    await review();
    assert.deepEqual(await page('h1, #finding-0 h3, #finding-0 .comment p'), [attack, attack, attack]);
    assert.deepEqual(await page('img, b'), []);
  },

  'reports an answer that it can’t read': async copilot => {
    copilot.answer = async report => report('I looked at it. All good!');
    await fails('Copilot’s answer can’t be read. You can find it in the Output panel.');
  },

  'sends nothing to a server that isn’t in the settings': async () => {
    await fails('VS Code doesn’t know https://git.example.com', 'https://git.example.com/octo/shop/pull/7');
    assert.deepEqual(person.signIns, []);
    assert.match(person.errors[0], / \| Open Settings$/);
  },

  'sends nothing while there is more than one enterprise address': async () => {
    await setAddresses([gitHub.address, 'https://octo.ghe.com']);
    await fails('The setting github-enterprise.uris lists 2 addresses.');
    assert.deepEqual(person.signIns, []);
    assert.deepEqual(gitHub.requests, []);
  },

  'signs in to github.com without any setting': async () => {
    await setAddresses(undefined);
    const { fetch } = globalThis;
    const urls: unknown[] = [];
    globalThis.fetch = async url => {
      urls.push(url);
      return Response.json({ message: 'Bad credentials' }, { status: 401 });
    };
    try {
      await fails('GitHub answered 401: Bad credentials', 'https://github.com/octo/shop/pull/7');
    } finally {
      globalThis.fetch = fetch;
    }
    assert.deepEqual(person.signIns, ['github: repo']);
    assert.deepEqual(urls, ['https://api.github.com/repos/octo/shop/pulls/7']);
  },

  'reports that the person didn’t sign in': async () => {
    person.refusesToSignIn = true;
    await fails('Can’t sign in to GitHub: User did not consent to login.');
    assert.deepEqual(gitHub.requests, []);
  },

  'reports a pull request that isn’t there': async copilot => {
    await fails('GitHub can’t find this pull request', `${gitHub.address}/octo/shop/pull/404`);
    assert.deepEqual(copilot.requests, []);
  },

  'offers to authorize the sign-in for single sign-on': async () => {
    const headers = { 'x-github-sso': 'required; url=https://github.com/orgs/octo/sso' };
    gitHub.answers['/repos/octo/shop/pulls/7'] = [403, { message: 'Not authorized.' }, headers];
    await fails('GitHub answered 403: Not authorized.');
    assert.match(person.errors[0], / \| Authorize$/);
  },

  'reports that Copilot isn’t there': async copilot => {
    copilot.models = [];
    await fails('Copilot offers no models here. Sign in to Copilot in VS Code first.');
    assert.deepEqual(person.signIns, []);
  },

  'reports that the extension may not use Copilot': async copilot => {
    copilot.answer = async () => {
      throw vscode.LanguageModelError.NoPermissions('No.');
    };
    await fails('This extension isn’t allowed to use Copilot.');
  },

  'passes on what Copilot says about a used-up allowance': async copilot => {
    copilot.answer = async () => {
      // This is how Copilot 0.79 reports it, although the API's documentation says LanguageModelError.Blocked.
      throw Object.assign(new vscode.LanguageModelError('You’ve used it all.'), { name: 'ChatQuotaExceeded' });
    };
    await fails('Copilot didn’t answer: You’ve used it all.');
  },

  'doesn’t show half an answer when the connection breaks': async copilot => {
    copilot.answer = async report => {
      report(lines(crash));
      throw new Error('Connection lost.');
    };
    await fails('Copilot didn’t answer: Connection lost.');
  },

  'reports an empty answer': async copilot => {
    copilot.answer = async report => report('\n');
    await fails('Copilot sent an empty answer.');
  },

  'stops when the person cancels': async copilot => {
    copilot.answer = async (report, token) => {
      report(lines(crash, summary));
      const stopped = new Promise(resolve => token.onCancellationRequested(resolve));
      person.cancel.cancel();
      await stopped;
    };
    await start();
    assert.equal(hasTab(), false);
    assert.deepEqual(person.errors, []);
  },

  'lists the person’s pull requests': async () => {
    const [waiting, own] = (await list.items.getChildren())!;
    assert.deepEqual([waiting.label, waiting.description], ['Waiting for your review', '1']);
    assert.deepEqual([own.label, own.description], ['Created by you', '0']);
    assert.deepEqual(await list.items.getChildren(own), []);

    const [item] = (await list.items.getChildren(waiting))!;
    assert.deepEqual([item.label, item.description], ['Export orders', 'shop#7']);
    assert.equal(item.tooltip, 'Export orders\nocto/shop#7 by octocat');
    await vscode.commands.executeCommand(item.command!.command, ...item.command!.arguments!);
    assert.deepEqual(await page('h1'), ['Export orders']);
    assert.equal(list.view.message, undefined);
  },

  'asks nobody to sign in only to show the list': async () => {
    person.hasSignedIn = false;
    assert.deepEqual(await list.items.getChildren(), []);
    assert.deepEqual(person.signIns, []);
    assert.deepEqual(gitHub.requests, []);
    assert.equal(list.view.message, undefined, 'the sign-in button only shows up without a message');
  },

  'says why the list is empty or incomplete': async () => {
    const path = Object.keys(gitHub.answers).find(path => path.includes('author'))!;
    const [status, content] = gitHub.answers[path];
    gitHub.answers[path] = [status, content, { 'x-github-sso': 'partial-results; organizations=1' }];
    assert.equal((await list.items.getChildren())?.length, 2);
    assert.match(list.view.message!, /^Some are missing/);

    gitHub.answers[path] = [500, { message: 'Try again later.' }];
    assert.deepEqual(await list.items.getChildren(), []);
    assert.equal(list.view.message, 'GitHub answered 500: Try again later.');
  },
};

const pullRequest = {
  title: 'Export orders',
  body: 'Adds a CSV export.',
  user: { login: 'octocat' },
  base: { ref: 'main' },
  head: { sha: 'abc123' },
};

export async function run(): Promise<void> {
  const stopGitHub = await startGitHub();
  const copilot = (await vscode.extensions.getExtension('test.fake-copilot')?.activate()) as FakeCopilot;
  await vscode.extensions.getExtension('reecemiao.copilot-pr-review')?.activate();
  const { models } = copilot;
  // VS Code would look at the repositories after every change. The tests say when it has to.
  await vscode.workspace.getConfiguration('git').update('autorefresh', false, vscode.ConfigurationTarget.Global);

  const allTests = Object.entries({ ...tests, ...newPullRequestTests, ...docsTests, ...laterRoundsTests, ...betterFindingsTests, ...newsTests });
  const { WINDOW, WINDOWS } = process.env;
  let failures = 0;
  for (const [name, test] of allTests.filter((_, index) => index % Number(WINDOWS) === Number(WINDOW))) {
    copilot.models = models;
    copilot.answer = async report => report(lines(crash, removed, misquoted, summary));
    person.cancel = new vscode.CancellationTokenSource();
    Object.assign(person, { hasSignedIn: true, refusesToSignIn: false, confirms: true });
    const { signIns, choices, errors, messages, questions, picks } = person;
    const { requests, merged } = gitHub;
    for (const list of [signIns, choices, errors, messages, questions, picks, requests, merged, copilot.requests, copilot.lookUps]) {
      list.length = 0;
    }
    openPullRequests.clear();
    const search = (filter: string) => `/search/issues?q=is%3Apr+is%3Aopen+archived%3Afalse+${filter}%3A%40me&sort=updated&per_page=100`;
    const shop = { owner: { login: 'octo' }, name: 'shop', default_branch: 'main', private: true, has_pages: false };
    const found = { title: 'Export orders', html_url: `${gitHub.address}/octo/shop/pull/7`, user: { login: 'octocat' } };
    gitHub.answers = {
      '/user': [200, { login: 'reviewer' }],
      '/repos/octo/shop/pulls/7': [200, pullRequest],
      '/repos/octo/shop/pulls/7/files?per_page=100&page=1': [200, [file]],
      '/repos/octo/shop/pulls/7/reviews': [200, { html_url: `${gitHub.address}/octo/shop/pull/7#pullrequestreview-1` }],
      '/repos/octo/shop/contents/src/export.ts?ref=abc123': [200, newVersion],
      [search('review-requested')]: [200, { total_count: 1, items: [found] }],
      [search('author')]: [200, { total_count: 0, items: [] }],
      '/repos/octo/shop': [200, shop],
      '/repos/rin/shop': [200, { ...shop, owner: { login: 'rin' }, parent: shop }],
      '/api/graphql': activity(),
      '/repos/octo/shop/pulls?state=open&head=octo%3Aexport-orders': [200, []],
      '/repos/octo/shop/pulls?state=open&head=rin%3Aexport-orders': [200, []],
      '/repos/octo/shop/branches?per_page=100&page=1': [200, [{ name: 'export-orders' }, { name: 'main' }, { name: 'release' }]],
      '/repos/octo/shop/assignees?per_page=100&page=1': [200, ['mika', 'reviewer', 'rin'].map(login => ({ login, type: 'User' }))],
      '/repos/octo/shop/teams?per_page=100&page=1': [200, [{ slug: 'backend' }]],
      '/repos/octo/shop/pulls': [201, { number: 8, html_url: `${gitHub.address}/octo/shop/pull/8` }],
      '/repos/octo/shop/pulls/8/requested_reviewers': [201, {}],
    };
    await setAddresses([gitHub.address]);
    const startTime = Date.now();
    try {
      await Promise.race([test(copilot), giveUp(30_000)]);
      report(`✔ ${name} (${Date.now() - startTime} ms)`);
    } catch (error) {
      failures++;
      report(`✖ ${name}\n${error instanceof Error ? error.stack : error}\n`);
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  }
  await setAddresses(undefined);
  await removeRepositories();
  stopGitHub();
  assert.equal(failures, 0, `${failures} tests failed`);
}

/** Starts a review by pasting a URL. */
async function start(url = `${gitHub.address}/octo/shop/pull/7`): Promise<void> {
  person.url = url;
  await vscode.commands.executeCommand('copilotPrReview.reviewPullRequest');
}

/** Starts a review, and waits until the tab shows it. */
async function review(url?: string): Promise<void> {
  await start(url);
  await page('main');
}

/** Starts a review that has to end with an error and without a tab. */
async function fails(message: string, url?: string): Promise<void> {
  await start(url);
  assert.equal(person.errors.length, 1);
  assert.ok(person.errors[0].startsWith(message), person.errors[0]);
  assert.equal(hasTab(), false);
}

function postedReviews(): { event: string; comments: { body: string }[] }[] {
  return gitHub.requests.filter(({ request }) => request.startsWith('POST /repos')).map(({ body }) => JSON.parse(body));
}

async function giveUp(milliseconds: number): Promise<never> {
  await new Promise(resolve => setTimeout(resolve, milliseconds));
  throw new Error(`Still not done after ${milliseconds / 1000} seconds`);
}

async function setAddresses(addresses: string[] | undefined): Promise<void> {
  const settings = vscode.workspace.getConfiguration('github-enterprise');
  await settings.update('uris', addresses, vscode.ConfigurationTarget.Global);
}

function report(line: string): void {
  appendFileSync(process.env.REPORT_FILE ?? '', `${line}\n`);
}
