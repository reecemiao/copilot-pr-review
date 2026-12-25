// The tests for the page that tells what is new. Git is real here, and GitHub is a folder with bare repositories.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { website } from './docs.ts';
import { activity, gitHub, hasTab, page, person, until, type FakeCopilot } from './fakes.ts';
import { openPullRequests } from './gitApi.ts';
import { git, posts, putOnMain, refreshGit } from './repositories.ts';

const shop = '/repos/octo/shop';
const merged = (number: number, title: string, at: string, body: string | null = null, labels: string[] = []) => ({
  number,
  title,
  body,
  html_url: `https://git.example.com/pull/${number}`,
  labels: labels.map(name => ({ name })),
  pull_request: { merged_at: at },
});
const news = [
  merged(43, 'Escape commas', '2026-12-20T10:00:00Z'),
  merged(38, 'Round prices', '2026-12-01T10:00:00Z', 'Old news.'),
  merged(41, 'Export orders', '2026-12-10T10:00:00Z', 'As a CSV file.\r\n<!-- What did you test? -->\n<details>\nReport\n</details>', ['feature']),
  merged(42, 'Bump express', '2026-12-11T10:00:00Z', 'Routine.'),
];
const section = '## December 25, 2026\n\n### New\n\n- You can download your orders. (#41)';
const linked = section.replace('#41', '[#41](https://git.example.com/pull/41)');
const covers = '<!-- Covers everything that was merged until 2026-12-20T10:00:00Z. Copilot PR Review starts there the next time. -->';
const older = `# News of the shop

Only what matters.

${covers.replace('12-20', '12-05')}

## December 5, 2026

- Prices are right now. ([#38](https://git.example.com/pull/38))
`;

export const newsTests: Record<string, (copilot: FakeCopilot) => Promise<void>> = {
  'writes what is new since the last release': async copilot => {
    await prepare({ ...(await website()), 'README.md': '# Shop\n\nIt sells things.\n' });
    release('v2.4.0', '2026-12-09T10:00:00Z');
    person.picks.push('Auto', 'Since v2.4.0');
    await write(copilot);

    assert.deepEqual(person.choices.slice(2), ['Since v2.4.0', 'In the last 30 days', 'Since another day…']);
    const { prompt, tools } = copilot.requests[0];
    assert.ok(prompt.includes('# The product\nocto/shop\n\n# Shop\n\nIt sells things.\n'));
    assert.ok(
      prompt.includes(
        '# Merged pull requests, the oldest one first\n\n## #41 Export orders\nLabels: feature\n\nAs a CSV file.\n\n## #42 Bump express\n\nRoutine.\n\n## #43 Escape commas\n\nNo description.\n\nThat was everything.',
      ),
      prompt,
    );
    assert.deepEqual(tools, ['read_changes']);
    assert.deepEqual(await page('h1, h1 + p'), ['What’s new', 'octo/shop, 3 pull requests merged since v2.4.0']);
    assert.match((await page('#summary'))[0], /It goes to the top of docs\/whats-new\.md\.$/);
    assert.deepEqual(await page('.preview h2, .preview li'), ['December 25, 2026', 'You can download your orders. (#41)']);
    assert.deepEqual(await page('.preview a[href="https://git.example.com/pull/41"]'), ['#41']);
    assert.deepEqual(await page('#unused li, .warning, article > input, #website'), ['#42 Bump express', '#43 Escape commas']);

    await page('header button', 'click');
    await page('article textarea', 'type', section.replace('(#41)', 'Commas don’t break the columns. (#41, #43)'));
    assert.deepEqual(await page('#unused li'), ['#42 Bump express']);
    assert.deepEqual(gitHub.requests.filter(({ request }) => request.startsWith('POST /repos')), [], 'nothing happens yet');
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] === 'octo/shop#8 is open. Look at it on GitHub');

    const points = 'Commas don’t break the columns. ([#41](https://git.example.com/pull/41), [#43](https://git.example.com/pull/43))';
    assert.equal(await show('whats-new', 'docs/whats-new.md'), `# What’s new\n\n${covers}\n\n${section.replace('(#41)', points)}`);
    assert.match(await show('whats-new', 'docs/SUMMARY.md'), /\n- \[Order exports\]\(exports\.md\)\n- \[What’s new\]\(whats-new\.md\)\n- guide/);
    const [{ title, body, head, base }] = posts(`${shop}/pulls`);
    assert.match(title as string, /^Add what’s new until [A-Z][a-z]+ \d+$/);
    assert.match(body as string, /^Copilot wrote this from the 3 pull requests that were merged into main since v2\.4\.0\./);
    assert.deepEqual([head, base], ['whats-new', 'main']);
  },

  'continues where the last section ends': async copilot => {
    await prepare({ 'docs/README.md': '# Shop\n', 'docs/changelog.md': older, 'docs/SUMMARY.md': '- [News](changelog.md)\n' });
    person.picks.push('Auto', 'Since the last section of the page');
    await write(copilot);
    assert.deepEqual(person.choices.slice(2, 4), ['Since the last section of the page', 'Since v2.3.0']);
    const { prompt } = copilot.requests[0];
    assert.ok(prompt.includes('# The newest sections of the page\n\n## December 5, 2026\n\n- Prices are right now. (#38)\n\n\n# Merged'), prompt);
    assert.match(prompt, /Keep to their language[^]*## #41[^]*## #42[^]*## #43/);
    assert.doesNotMatch(prompt, /## #38|What you have to do/);
    // Next year, this has a year.
    assert.match((await page('h1 + p'))[0], /merged since December 5(, 2026)?$/);
    await openIt();
    const text = await show('whats-new', 'docs/changelog.md');
    assert.equal(text, `# News of the shop\n\nOnly what matters.\n\n${covers}\n\n${linked}\n\n## December 5, 2026\n\n- Prices are right now. ([#38](https://git.example.com/pull/38))`);
    assert.equal(await git('octo/shop.git', 'diff', '--name-only', 'main', 'whats-new'), 'docs/changelog.md', 'it is in the menu already');
  },

  'starts at the day that the person wants': async copilot => {
    await prepare({});
    person.picks.push('Auto', 'Since another day…');
    person.url = '2026-12-15';
    await write(copilot);
    assert.match((await page('h1 + p'))[0], /1 pull request merged since December 15(, 2026)?$/);
    assert.match((await page('#description'))[0], /^Copilot wrote this from the pull request that was merged into main since December 15(, 2026)?\./);
    await openIt();
    assert.equal(await git('octo/shop.git', 'diff', '--name-only', 'main', 'whats-new'), 'docs/whats-new.md', 'there is no menu');
  },

  'knows the last 30 days, and other years': async copilot => {
    await prepare({});
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    gitHub.merged.splice(0, Infinity, merged(50, 'Too old', daysAgo(31)), merged(51, 'Just in time', daysAgo(29)));
    person.picks.push('Auto', 'In the last 30 days', 'Auto', 'Since another day…');
    await write(copilot);
    assert.deepEqual(await page('h1 + p, #unused li'), ['octo/shop, 1 pull request merged in the last 30 days', '#51 Just in time']);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    person.url = '2024-10-01';
    await write(copilot);
    assert.deepEqual(await page('h1 + p'), ['octo/shop, 2 pull requests merged since October 1, 2024']);
  },

  'does nothing when there is no news, or the person turns back': async copilot => {
    await prepare({});
    release('v2.5.0', '2026-12-21T10:00:00Z');
    person.picks.push('Auto', 'Since v2.5.0', 'Auto', null);
    await vscode.commands.executeCommand('copilotPrReview.writeNews');
    assert.deepEqual(person.messages, ['Nothing was merged into main since v2.5.0.']);
    await vscode.commands.executeCommand('copilotPrReview.writeNews');
    assert.deepEqual([copilot.requests.length, hasTab(), person.errors], [0, false, []]);
  },

  'lets Copilot look at the changes of a pull request': async copilot => {
    await prepare({});
    const long = { filename: 'package-lock.json', status: 'modified', patch: '+'.repeat(9_000) };
    const files = [{ filename: 'csv.ts', status: 'modified', patch: '@@ -1 +1 @@\n-join\n+quote' }, long];
    gitHub.answers[`${shop}/pulls/43/files?per_page=100&page=1`] = [200, files];
    copilot.lookUps = [[['read_changes', { number: 43 }], ['read_changes', { number: 99 }]]];
    await write(copilot);
    assert.deepEqual(copilot.requests[1].results, [
      '## csv.ts (modified)\n@@ -1 +1 @@\n-join\n+quote\n\nAlso changed, but too long to show: package-lock.json\n\nLook up more, or write your whole answer now, as described at the top.',
      "The changes of #99 can't be read. Go by its title and description.",
    ]);
    assert.deepEqual(await page('.preview li'), ['You can download your orders. (#41)']);
  },

  'points out what looks odd in the news': async copilot => {
    await prepare({});
    await write(copilot, `Here it is:\n\n${section.replace('#41', '#41, #7')}`);
    assert.deepEqual(await page('.warning'), [
      'Copilot mentions something that isn’t one of these pull requests: #7. Check whether that is right.',
    ]);
    assert.equal((await page('.preview'))[0].startsWith('December 25, 2026'), true, 'without the words in front');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await write(copilot, '## December 25, 2026');
    assert.deepEqual(await page('.warning'), ['Copilot found nothing in these pull requests that readers would notice.']);
    assert.equal((await page('#unused li')).length, 4);
  },

  'tells the same news only once': async copilot => {
    await prepare({});
    await git('shop', 'push', '-q', 'origin', 'main:whats-new');
    await write(copilot);
    assert.deepEqual(await page('#branch'), ['whats-new-2'], 'the last pull request is closed, but its branch is still there');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    openPullRequests.set('whats-new', { number: 12, url: 'https://git.example.com/pull/12' });
    await vscode.commands.executeCommand('copilotPrReview.writeNews');
    assert.match(person.errors[0], /^octo\/shop#12 already adds to this page\. Merge or close it first\./);
    assert.deepEqual([copilot.requests.length, hasTab()], [1, false]);
  },

  'offers to write what is new in the tab for the website': async copilot => {
    await prepare({ 'docs/README.md': '# Shop\n' });
    copilot.answer = async report => report(section);
    await vscode.commands.executeCommand('copilotPrReview.openDocsWebsite');
    await until(async () => (await page('#write-news')).length > 0);
    await page('#write-news', 'click');
    await until(async () => (await page('.preview')).length > 0);
    assert.deepEqual(await page('h1'), ['What’s new']);
  },
};

/** Puts files on the main branch, and tells GitHub what was merged since a release. */
async function prepare(files: Record<string, string>): Promise<void> {
  await putOnMain(files);
  await refreshGit();
  gitHub.merged.push(...news);
  release('v2.3.0', '2026-11-25T10:00:00Z');
}

/** Lets GitHub know about a release, and when it left the main branch. */
function release(tagName: string, date: string): void {
  gitHub.answers['/api/graphql'] = activity({}, { latestRelease: { tagName } });
  const commit = { committer: { date } };
  gitHub.answers[`${shop}/compare/${tagName}...HEAD?per_page=1&page=2`] = [200, { merge_base_commit: { commit } }];
}

/** Lets Copilot write a section, and waits until the tab shows it. */
async function write(copilot: FakeCopilot, answer = section): Promise<void> {
  copilot.answer = async report => report(answer);
  await vscode.commands.executeCommand('copilotPrReview.writeNews');
  await until(async () => (await page('.preview')).length > 0);
}

async function openIt(): Promise<void> {
  await page('#open', 'click');
  await until(async () => (await page('#result'))[0].includes('is open.'));
}

function show(name: string, path: string): Promise<string> {
  return git('octo/shop.git', 'show', `${name}:${path}`);
}
