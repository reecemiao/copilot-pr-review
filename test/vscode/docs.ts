// The tests for the docs website and the docs check. The repositories are real, and so is the browser that shows the
// website. It is the one inside of VS Code.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { gitHub, hasTab, list, openWebsite, page, person, until, type FakeCopilot } from './fakes.ts';
import { branch, commit, folder, git, posts, putOnMain, refreshGit, resetRepositories, start } from './repositories.ts';

const docs = {
  'docs/README.md': '# Shop docs\n\nHow to [set it up](guide/set-up.md), and [the code](../export.ts).\n',
  'docs/exports.md': '# Order exports\n\nThe file holds all orders.\n\n![Flow](images/flow.svg)\n',
  'docs/guide/set-up.md': '# Set up\n\nRun `npm install`.\n',
  'docs/images/flow.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>',
  'docs/meetings/budget.md': '# Budget\n\nSecret.\n',
};
const scripts = ['licenses.txt', 'markdown.js', 'marked.js', 'mermaid.js', 'version.txt', 'viewer.css', 'viewer.js'].map(name => `site/${name}`);
const shop = '/repos/octo/shop';
const since = {
  file: 'docs/exports.md',
  old: 'The file holds all orders.',
  new: 'The file holds all orders, or only those after `since`.',
  reason: 'An export can start at a date now.',
};
const newPage = { file: 'docs/guide/columns.md', new: '# Columns\n\nOne for each field.\n', reason: 'The columns are new.' };
const summary = { summary: 'The exports have a new option.' };
const newsPage = { 'docs/whats-new.md': '# What’s new\n\n<!-- Covers everything that was merged until 2026-12-20T10:00:00Z. -->\n' };
const firstPage = (name: string, text: string) => `<page file="docs/${name}.md">\n${text}\n</page>`;
const chart = '```mermaid\nflowchart LR\n  A["Routes"] --> B["Export"]\n```';
const firstDocs = [
  firstPage('README', '# Shop\n\nIt sells things. See [Set up](setup.md).'),
  firstPage('setup', '# Set up\n\nTODO: Which version of Node.js?\n\n    npm install'),
  firstPage('architecture', `# Architecture\n\n${chart}\n\n> [!NOTE]\n> There is no cache.`),
].join('\n\n');
const lines = (...objects: object[]) => objects.map(object => JSON.stringify(object)).join('\n');

export const docsTests: Record<string, (copilot: FakeCopilot) => Promise<void>> = {
  'creates a docs folder with a website that works': async () => {
    await openSetup();
    assert.deepEqual(await page('#repository'), ['octo/shop']);
    assert.match((await page('#finding'))[0], /^This repository has no docs folder yet\./);
    assert.deepEqual(await page('#question, #on-branch, #unlisted, #publish'), []);
    assert.deepEqual(await page('dt'), ['docs/README.md', 'docs/SUMMARY.md', 'docs/.nojekyll', 'docs/index.html', 'docs/site/']);
    assert.match((await page('#settings'))[0], /^There is no website yet\. .* choose “Deploy from a branch”, main and \/docs\.$/);

    await page('#add', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The files are in your docs folder now.'));
    assert.match((await page('#finding'))[0], /^This extension has set up the docs folder\. Everything is there\.$/);
    assert.deepEqual(await page('#add, dt'), []);
    const added = ['.nojekyll', 'README.md', 'SUMMARY.md', 'index.html', ...scripts].map(path => `?? docs/${path}`);
    assert.deepEqual((await git('shop', 'status', '--porcelain', '-uall')).split('\n'), added, 'nothing is committed');
    assert.deepEqual(gitHub.requests.filter(({ request }) => !request.startsWith('GET ')), []);

    await showDocsFolder();
    await until(async () => (await page('h1'))[0] === 'shop docs');
    assert.deepEqual(await page('header a, nav a'), ['shop', 'shop docs']);
  },

  'lets the person decide about a docs folder that nothing uses': async () => {
    await openSetup(docs);
    assert.match((await page('#finding'))[0], /^No docs tool seems to use the docs folder\./);
    assert.deepEqual(await page('#files li'), Object.keys(docs));
    assert.match((await page('#audience'))[0], /every file in it, .* everybody on the internet/);
    assert.deepEqual(await page('#add, #publish, #in-folder, #on-branch'), [], 'nothing happens before there is an answer');

    await page('[value=folder]', 'click');
    assert.deepEqual(await page('dt'), ['docs/SUMMARY.md', 'docs/.nojekyll', 'docs/index.html', 'docs/site/']);
    await page('#add', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The files are in your docs folder now.'));
    assert.equal(await git('shop', 'diff', '--name-only'), '', 'no file has changed');
    const menu = await readFile(join(folder, 'shop/docs/SUMMARY.md'), 'utf8');
    assert.ok(menu.endsWith(`- [Shop docs](README.md)
- [Order exports](exports.md)
- guide
  - [Set up](guide/set-up.md)
- meetings
  - [Budget](meetings/budget.md)
`), menu);
  },

  'publishes only the pages that the person chose': async () => {
    await openSetup(docs);
    await page('[value=branch]', 'click');
    assert.deepEqual(await page('#pages label'), ['README.md', 'exports.md', 'guide/set-up.md', 'meetings/budget.md']);
    await page('#publish', 'click');
    assert.deepEqual(await page('#result'), ['Choose a page first.']);
    await page('#pages label:nth-child(1) input', 'click');
    await page('#pages label:nth-child(2) input', 'click');
    await page('#publish', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The pages are on the branch gh-pages now.'));

    const files = ['.nojekyll', 'README.md', 'SUMMARY.md', 'exports.md', 'images/flow.svg', 'index.html', ...scripts];
    assert.deepEqual(await filesOf('gh-pages'), files);
    assert.equal(await git('octo/shop.git', 'show', 'gh-pages:README.md'), docs['docs/README.md'].trim());
    assert.match(await git('octo/shop.git', 'show', 'gh-pages:SUMMARY.md'), /-->\n\n- \[Shop docs\]\(README\.md\)\n- \[Order exports\]\(exports\.md\)$/);
    assert.equal(await git('shop', 'status', '--porcelain'), '', 'the docs folder stays as it is');
    assert.equal(await git('octo/shop.git', 'rev-parse', 'main'), await git('shop', 'rev-parse', 'main'));

    // Links to pages that aren't on the website lead to GitHub.
    await showBranch();
    await until(async () => (await page('h1'))[0] === 'Shop docs');
    assert.deepEqual(await page('article a[href^="http"]'), ['set it up', 'the code']);
    const source = `${gitHub.address}/octo/shop/blob/main`;
    assert.equal((await page(`article a[href="${source}/docs/guide/set-up.md"], article a[href="${source}/export.ts"]`)).length, 2);
  },

  'publishes the newest version of the same pages again': async () => {
    await publishTwoPages();
    const before = await git('octo/shop.git', 'rev-parse', 'gh-pages');
    await page('#publish', 'click');
    await until(async () => (await page('#result'))[0].startsWith('Nothing has changed'));
    assert.equal(await git('octo/shop.git', 'rev-parse', 'gh-pages'), before);

    await commit('Change a page', { 'docs/exports.md': '# Exports of orders\n' });
    await git('shop', 'push', '-q', 'origin', 'main');
    await openSetup();
    assert.deepEqual(await page('[value=branch]:checked, #pages :checked'), ['branch', 'on', 'on'], 'the choice is still known');
    await page('#publish', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The pages are on the branch gh-pages now.'));
    assert.match(await git('octo/shop.git', 'show', 'gh-pages:SUMMARY.md'), /\[Exports of orders\]\(exports\.md\)$/);
    assert.ok(!(await filesOf('gh-pages')).includes('images/flow.svg'), 'no page shows it anymore');
    assert.equal(await git('octo/shop.git', 'rev-parse', 'gh-pages^'), before, 'the old version stays in the history');
    assert.match(await git('octo/shop.git', 'log', '-1', '--format=%s', 'gh-pages'), /^Publish the docs from main at [0-9a-f]{7}$/);
  },

  'leaves the folder of another docs tool alone': async () => {
    await openSetup({ ...docs, 'mkdocs.yml': 'site_name: Shop\n' });
    assert.match((await page('#finding'))[0], /^MkDocs uses the docs folder, as mkdocs\.yml shows\. So this extension leaves it alone\./);
    assert.deepEqual(await page('#question, #in-folder, #add'), []);
    assert.equal((await page('#pages label')).length, 4);
  },

  'asks before it replaces another website': async () => {
    await resetRepositories();
    const other = await git('shop', 'commit-tree', '-m', 'Another website', `${start.main}^{tree}`);
    await git('shop', 'push', '-q', 'origin', `${other}:refs/heads/gh-pages`);
    await openSetup(docs, false);
    await page('[value=branch]', 'click');
    await page('#pages input', 'click');
    person.confirms = false;
    await page('#publish', 'click');
    await until(async () => person.questions.length === 1);
    assert.match(person.questions[0], /^The branch gh-pages of octo\/shop has something else on it\./);
    await until(async () => (await page('#publish:not(:disabled)')).length === 1);
    assert.equal(await git('octo/shop.git', 'rev-parse', 'gh-pages'), other);

    person.confirms = true;
    await page('#publish', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The pages are on the branch gh-pages now.'));
    assert.equal(await git('octo/shop.git', 'rev-parse', 'gh-pages^'), other);
    assert.ok(!(await filesOf('gh-pages')).includes('export.ts'));
  },

  'keeps the website’s own domain, and scripts that are newer': async () => {
    await publishTwoPages();
    await git('shop', 'fetch', '-q', 'origin', 'gh-pages');
    await git('shop', 'switch', '-q', '--detach', 'FETCH_HEAD');
    await commit('Changed by others', { CNAME: 'docs.example.com', 'site/version.txt': '99.0.0\n', 'site/viewer.js': 'newer();\n' });
    await git('shop', 'push', '-q', 'origin', 'HEAD:gh-pages');
    await git('shop', 'switch', '-q', 'main');
    await openSetup();
    await page('#pages label:nth-child(3) input', 'click');
    await page('#publish', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The pages are on the branch gh-pages now.'));
    const show = (path: string) => git('octo/shop.git', 'show', `gh-pages:${path}`);
    assert.deepEqual([await show('CNAME'), await show('site/version.txt'), await show('site/viewer.js')], ['docs.example.com', '99.0.0', 'newer();']);
    assert.ok((await filesOf('gh-pages')).includes('guide/set-up.md'));
  },

  'adds pages to the menu that aren’t in it yet': async () => {
    await openSetup(docs);
    await page('[value=folder]', 'click');
    await page('#add', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The files are'));
    assert.deepEqual(await page('#unlisted'), []);
    await writeFile(join(folder, 'shop/docs/guide/deploy.md'), '# Deploy\n');
    await openSetup();
    assert.match((await page('#finding'))[0], /Everything is there\.$/);
    assert.deepEqual(await page('#not-in-menu li'), ['guide/deploy.md']);
    await page('#add-to-menu', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The pages are in docs/SUMMARY.md now.'));
    assert.match(await readFile(join(folder, 'shop/docs/SUMMARY.md'), 'utf8'), /\[Set up\]\(guide\/set-up\.md\)\n {2}- \[Deploy\]\(guide\/deploy\.md\)\n- meetings/);
    assert.deepEqual(await page('#unlisted'), []);
  },

  'says what GitHub Pages does now': async () => {
    const site = { html_url: 'https://octo.github.io/shop/', build_type: 'legacy', status: 'built', public: true };
    const states: [object, RegExp][] = [
      [{ ...site, source: { branch: 'gh-pages', path: '/' } }, /^It is at https:\/\/octo\.github\.io\/shop\/\. Everybody can open it\.$/],
      [{ ...site, public: false, status: 'errored', source: { branch: 'gh-pages', path: '/' } }, /Only people who can read the repository can open it\. GitHub couldn’t publish the last version\.$/],
      [{ ...site, status: null, source: { branch: 'gh-pages', path: '/' } }, /GitHub hasn’t published it yet\.$/],
      [{ ...site, source: { branch: 'main', path: '/docs' } }, /^This repository already has a website from \/docs on main, .* It can have only one\./],
      [{ ...site, build_type: 'workflow', source: { branch: 'gh-pages', path: '/' } }, /^This repository already has a website from a GitHub Actions workflow/],
    ];
    gitHub.answers[shop] = [200, { ...(gitHub.answers[shop][1] as object), has_pages: true }];
    gitHub.answers[`${shop}/pages`] = [403, { message: 'Ask an administrator.' }];
    await publishTwoPages();
    assert.deepEqual(await page('#settings'), ['GitHub answered 403: Ask an administrator.']);
    for (const [state, text] of states) {
      gitHub.answers[`${shop}/pages`] = [200, state];
      await openSetup();
      assert.match((await page('#settings'))[0], text);
    }
    assert.deepEqual(await page('#settings a'), ['https://octo.github.io/shop/']);
  },

  'touches no file that Git ignores': async () => {
    await openSetup({ '.gitignore': 'docs/index.html\n' });
    await commitNothing({ 'docs/index.html': 'made by another tool' });
    await page('#add', 'click');
    await until(async () => (await page('#result'))[0].startsWith('Git ignores docs/index.html, so the website would never get it.'));
    assert.equal(await readFile(join(folder, 'shop/docs/index.html'), 'utf8'), 'made by another tool');
    assert.equal(await git('shop', 'status', '--porcelain', '-uall'), '', 'and no other file is there either');

    await openSetup({ '.gitignore': 'site/\n' });
    await page('#add', 'click');
    await until(async () => (await page('#result'))[0].startsWith('The files are there now, but Git ignores docs/site/licenses.txt.'));
  },

  'says when the person may not publish': async () => {
    await openSetup(docs);
    gitHub.answers[`${shop}/git/blobs`] = [404, { message: 'Not Found' }];
    await page('[value=branch]', 'click');
    await page('#pages input', 'click');
    await page('#publish', 'click');
    await until(async () => (await page('#result'))[0] === 'Your account can’t change octo/shop.');
    assert.equal(await git('octo/shop.git', 'branch', '--list', 'gh-pages'), '');
  },

  'shows the pages of a website, its charts and its search': async () => {
    await showWebsiteWith({
      'README.md': '# Shop docs\n\nHow to [set up](guide/set%20up.md#second-step).\n',
      'guide/set up.md': `# Set up\n\n${'Some text.\n\n'.repeat(60)}## Second step\n\n> [!WARNING]\n> Not on Fridays.\n\n![Flow](../flow.svg)\n`,
      'mermaid.md': '---\nsidebar_position: 2\n---\n# Mermaid\n\n```mermaid\nflowchart LR\n  A[Request] --> B[Answer]\n```\n\n```mermaid\nflowchart LR\n  A[Broken\n```\n',
      'flow.svg': docs['docs/images/flow.svg'],
      'SUMMARY.md': '# Contents\n\n- [Shop docs](README.md)\n- [Charts](mermaid.md)\n- guide\n  - [Set up](guide/set%20up.md)\n',
    });
    await until(async () => (await page('h1'))[0] === 'Shop docs');
    assert.deepEqual(await page('nav a'), ['Shop docs', 'Charts', 'Set up']);
    assert.deepEqual(await page('nav [aria-current]'), ['Shop docs']);

    await page('article a', 'click');
    await until(async () => (await page('h1'))[0] === 'Set up');
    assert.deepEqual(await page('.alert.warning'), ['Warning\n\nNot on Fridays.']);
    assert.equal((await page('img[src="flow.svg"]')).length, 1);

    // A heading that is called Mermaid must not get in the way of the script with the same name.
    await page('nav li:nth-child(2) a', 'click');
    await until(async () => (await page('figure svg')).length === 1 && (await page('figcaption')).length === 1);
    assert.match((await page('figcaption'))[0], /^This chart can’t be shown\. Error at line 2/);
    assert.deepEqual(await page('figure pre'), ['flowchart LR\n  A[Broken\n']);
    assert.ok(!(await page('article'))[0].includes('sidebar_position'));

    await page('header input', 'type', 'fridays not');
    await until(async () => (await page('section a')).length === 1);
    assert.deepEqual(await page('section a, section span, section mark'), ['Second step', 'Set up', 'Not', 'Fridays']);
    assert.deepEqual(await page('article'), []);
    await page('section a', 'click');
    await until(async () => (await page('#second-step')).length === 1);
  },

  'runs nothing that is written on a page of the website': async () => {
    const attack = 'document.body.textContent = 1';
    await showWebsiteWith({
      'README.md': `# Start\n\n<script>${attack}</script><img src="none.png" onerror="${attack}"><iframe srcdoc="<script>parent.${attack}</script>"></iframe>\n\n<a id="bad" href="javascript:${attack}">Click</a>\n\n<b>Bold</b>\n`,
      'SUMMARY.md': '- [Start](README.md)\n',
    });
    await until(async () => (await page('h1'))[0] === 'Start');
    await page('#bad', 'click');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(await page('h1, article b, article iframe'), ['Start', 'Bold']);
  },

  'commits the edits for the docs that the person picked': async copilot => {
    await openCheck(copilot, lines(since, newPage, { ...since, old: 'Not there.' }, summary), await website());
    assert.deepEqual(await page('h1, h1 + p, #summary'), ['Export orders', 'octo/shop#7 by octocat', summary.summary]);
    assert.match(copilot.requests[0].prompt, /<page file="docs\/exports\.md">\n# Order exports\n/);
    assert.match((await page('.warning'))[0], /^1 more of Copilot’s edits can’t be used/);
    assert.deepEqual(await page('article h3'), [since.reason, newPage.reason]);
    assert.deepEqual(await page('#edit-0 tr'), ['-\tThe file holds all orders.', '+\tThe file holds all orders, or only those after `since`.']);
    assert.deepEqual(await page('#edit-1 .hint'), ['The menu of the docs website gets a link to it, too.']);

    await page('#commit', 'click');
    assert.deepEqual(await page('#result'), ['Select an edit first.']);
    await page('#edit-0 .link', 'click');
    await page('#edit-0 textarea', 'type', 'The file holds the orders after `since`.');
    await page('#edit-0 .link', 'click');
    assert.equal((await page('#edit-0 tr'))[1], '+\tThe file holds the orders after `since`.');
    await page('#edit-1 > input', 'click');
    assert.deepEqual(await page('#count, #selected a'), ['2 edits selected', 'docs/exports.md', 'docs/guide/columns.md']);
    await page('#message', 'type', 'Explain the new export');
    await page('#commit', 'click');
    await until(async () => (await page('#result'))[0] === 'Committed. Look at it on GitHub');

    const show = (path: string) => git('octo/shop.git', 'show', `${branch}:${path}`);
    assert.equal(await git('octo/shop.git', 'log', '-1', '--format=%s', branch), 'Explain the new export');
    assert.equal(await git('octo/shop.git', 'rev-parse', `${branch}^`), await git('shop', 'rev-parse', branch));
    assert.match(await show('docs/exports.md'), /^# Order exports\n\nThe file holds the orders after `since`\.\n\n!\[Flow\]/);
    assert.equal(await show('docs/guide/columns.md'), newPage.new.trim());
    assert.match(await show('docs/SUMMARY.md'), /\n {2}- \[Set up\]\(guide\/set-up\.md\)\n {2}- \[Columns\]\(guide\/columns\.md\)\n/);
    assert.deepEqual(await page('article header strong'), ['Edit', 'Committed', 'New page', 'Committed']);
    assert.deepEqual(await page('article > input, article .link'), [], 'nobody can commit it twice');
  },

  'sends the author a comment instead': async copilot => {
    await openCheck(copilot, lines(since, newPage, summary));
    await page('#edit-0 > input', 'click');
    await page('#comment', 'click');
    await until(async () => (await page('#result'))[0] === 'Sent. Look at it on GitHub');
    const [{ body }] = posts(`${shop}/issues/7/comments`);
    const address = `${gitHub.address}/octo/shop/blob/${await git('shop', 'rev-parse', branch)}/docs/exports.md`;
    assert.ok((body as string).includes(`**[docs/exports.md](${address})**: ${since.reason}\n\n\`\`\`diff\n- ${since.old}\n+ ${since.new}\n\`\`\``), body as string);
    assert.equal(await git('octo/shop.git', 'rev-parse', branch), await git('shop', 'rev-parse', branch), 'the branch stays as it is');

    // Whatever wasn't sent can still be committed.
    await page('#edit-1 > input', 'click');
    await page('#commit', 'click');
    await until(async () => (await page('#result'))[0] === 'Committed. Look at it on GitHub');
    assert.deepEqual(await git('octo/shop.git', 'diff', '--name-only', `${branch}^`, branch), 'docs/guide/columns.md');
  },

  'commits edits one after the other': async copilot => {
    const second = { ...since, old: '# Order exports', new: '# Exports of orders' };
    await openCheck(copilot, lines(since, second, summary));
    for (const index of [0, 1]) {
      await page(`#edit-${index} > input`, 'click');
      await page('#commit', 'click');
      await until(async () => (await page('article header strong')).filter(text => text === 'Committed').length === index + 1);
    }
    assert.match(await git('octo/shop.git', 'show', `${branch}:docs/exports.md`), /^# Exports of orders\n\nThe file holds all orders, or only those after/);
  },

  'commits nothing when somebody else has pushed': async copilot => {
    await openCheck(copilot, lines(since, summary));
    const other = await git('shop', 'commit-tree', '-m', 'Theirs', '-p', branch, `${branch}^{tree}`);
    await git('shop', 'push', '-q', 'origin', `${other}:refs/heads/${branch}`);
    await page('#edit-0 > input', 'click');
    await page('#commit', 'click');
    await until(async () => (await page('#result'))[0].startsWith('GitHub answered: Expected branch to point to'));
    assert.equal(await git('octo/shop.git', 'rev-parse', branch), other);
    assert.deepEqual(await page('#edit-0 > input:checked'), ['on'], 'the choice is still there');
  },

  'checks the menu of the website, too': async copilot => {
    await openCheck(copilot, lines(summary), await website(), { 'docs/guide/refunds.md': '# Refunds\n' });
    assert.deepEqual(await page('.warning'), []);
    assert.deepEqual(await page('article h3'), ['The menu of the docs website doesn’t lead to guide/refunds.md yet.']);
    assert.deepEqual(await page('#edit-0 tr'), [' \t  - [Set up](guide/set-up.md)', '+\t  - [Refunds](guide/refunds.md)', ' \t- meetings']);
    await page('#edit-0 > input', 'click');
    await page('#commit', 'click');
    await until(async () => (await page('#result'))[0] === 'Committed. Look at it on GitHub');
    assert.match(await git('octo/shop.git', 'show', `${branch}:docs/SUMMARY.md`), /\[Refunds\]\(guide\/refunds\.md\)/);
  },

  'points out what the website lacks': async copilot => {
    const { 'docs/.nojekyll': _, ...files } = await website();
    await openCheck(copilot, lines(summary), { ...files, 'docs/site/version.txt': '0.0.1\n' });
    assert.deepEqual(await page('.warning'), [
      'Some files of the docs website are missing or old: docs/.nojekyll, docs/site/. “Set Up or Publish the Docs Website” adds them.',
    ]);
    assert.deepEqual(await page('#summary'), [`Copilot sees nothing to change in the docs. ${summary.summary}`]);
  },

  'only sends comments when nobody can commit anymore': async copilot => {
    await openCheck(copilot, lines(since, summary), docs, {}, { state: 'closed' });
    assert.deepEqual(await page('#commit, #message'), []);
    assert.deepEqual(await page('#comment'), ['Send as a comment']);
  },

  'reports that there are no docs': async copilot => {
    await startCheck(copilot, '', {});
    assert.deepEqual(person.errors, ['This repository has no docs yet: no README, and no pages in a docs folder.']);
    assert.deepEqual(copilot.requests, []);
    assert.equal(hasTab(), false);
  },

  'reports an answer about the docs that it can’t read': async copilot => {
    await startCheck(copilot, 'All good!', docs);
    assert.deepEqual(person.errors, ['Copilot’s answer can’t be read. You can find it in the Output panel.']);
    assert.equal(hasTab(), false);
  },

  'writes the first docs, and opens them as a pull request': async copilot => {
    await openSetup();
    await writeFirst(copilot, firstDocs, () => page('#write', 'click'));
    assert.match(copilot.requests[0].prompt, /# Repository\nocto\/shop\n\n# All files\nexport\.ts\n[^]*<file path="export\.ts">\nstart\(\);/);
    assert.deepEqual(await page('header strong'), ['docs/README.md', 'docs/setup.md', 'docs/architecture.md']);
    assert.match((await page('#summary'))[0], /It marked one gap with TODO\.$/);
    assert.deepEqual(await page('.warning, #count'), ['3 pages']);
    assert.deepEqual(gitHub.requests.filter(({ request }) => /^(POST|PATCH) \/repos/.test(request)), [], 'nothing happens yet');

    assert.deepEqual(await page('#has-website:checked'), ['on']);
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] === 'octo/shop#8 is open. Look at it on GitHub');
    const files = ['.nojekyll', 'README.md', 'SUMMARY.md', 'architecture.md', 'index.html', 'setup.md', ...scripts];
    assert.deepEqual(await filesOf('first-docs'), [...files.map(path => `docs/${path}`), 'export.ts']);
    assert.equal(await git('octo/shop.git', 'rev-parse', 'first-docs^'), start.main);
    assert.equal(await git('octo/shop.git', 'rev-parse', 'main'), start.main);
    const show = (path: string) => git('octo/shop.git', 'show', `first-docs:docs/${path}`);
    assert.equal(await show('README.md'), '# Shop\n\nIt sells things. See [Set up](setup.md).');
    assert.match(await show('SUMMARY.md'), /-->\n\n- \[Shop\]\(README\.md\)\n- \[Set up\]\(setup\.md\)\n- \[Architecture\]\(architecture\.md\)$/);

    const [{ body, ...rest }] = posts(`${shop}/pulls`);
    assert.deepEqual(rest, { title: 'Add the first docs', head: 'first-docs', base: 'main', draft: false });
    assert.match(body as string, new RegExp(`from the code at ${start.main.slice(0, 7)}, so please check[^]*docs/site are for a website`));
    assert.deepEqual(await page('#open'), [], 'nobody can open it twice');
    assert.equal(await git('shop', 'status', '--porcelain'), '', 'the folder on this computer stays as it is');
  },

  'shows the first docs the way they will look': async copilot => {
    const attack = '<img src="none" onerror="document.body.textContent = 1"><script>document.body.textContent = 1</script>';
    await openFirst(copilot, firstDocs.replace('It sells things.', `It sells things.${attack}`));
    await until(async () => (await page('.preview figure svg')).length === 1);
    assert.deepEqual(await page('.preview h1'), ['Shop', 'Set up', 'Architecture']);
    assert.deepEqual(await page('.preview .alert strong'), ['Note']);
    await page('article:nth-of-type(3) .link', 'click');
    await page('article:nth-of-type(3) textarea', 'type', '# How it works\n\n```mermaid\nflowchart LR\n  A[Broken\n```\n');
    await page('article:nth-of-type(3) .link', 'click');
    await until(async () => (await page('.preview figcaption')).length === 1);
    assert.match((await page('.preview figcaption'))[0], /^This chart can’t be shown\. Error at line 2/);
    assert.deepEqual(await page('.preview h1'), ['Shop', 'Set up', 'How it works']);
  },

  'opens only what the person picked of the first docs': async copilot => {
    await openFirst(copilot);
    assert.deepEqual(await page('#has-website:checked'), [], 'nobody has asked for a website here');
    assert.doesNotMatch((await page('#description'))[0], /website/);
    await page('article:nth-of-type(1) > input', 'click');
    await page('article:nth-of-type(3) > input', 'click');
    assert.deepEqual(await page('#count'), ['1 page']);
    await page('article:nth-of-type(2) .link', 'click');
    await page('article:nth-of-type(2) textarea', 'type', '# Set up\n\nUse Node.js 24.\n');
    await page('#title', 'type', 'Explain the setup');
    await page('#branch', 'type', ' ');
    await page('#open', 'click');
    assert.deepEqual(await page('#result'), ['The pull request needs a title and a branch.']);
    await page('#branch', 'type', 'docs/set-up');
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0].startsWith('octo/shop#8 is open.'));
    assert.deepEqual(await filesOf('docs/set-up'), ['docs/setup.md', 'export.ts']);
    assert.equal(await git('octo/shop.git', 'show', 'docs/set-up:docs/setup.md'), '# Set up\n\nUse Node.js 24.');
    assert.equal(await git('octo/shop.git', 'log', '-1', '--format=%s', 'docs/set-up'), 'Explain the setup');
    assert.deepEqual(posts(`${shop}/pulls`).map(({ title, head }) => [title, head]), [['Explain the setup', 'docs/set-up']]);
  },

  'leaves no branch behind when the first docs can’t be opened': async copilot => {
    const accepted = gitHub.answers[`${shop}/pulls`];
    gitHub.answers[`${shop}/pulls`] = [422, { message: 'Validation Failed', errors: [{ message: 'Not today' }] }];
    await openFirst(copilot);
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] === 'GitHub answered 422: Validation Failed: Not today');
    assert.equal(await git('octo/shop.git', 'branch', '--list', 'first-docs'), '');
    gitHub.answers[`${shop}/pulls`] = accepted;
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0].startsWith('octo/shop#8 is open.'));
  },

  'touches no other branch with the same name': async copilot => {
    await openFirst(copilot);
    await git('octo/shop.git', 'update-ref', 'refs/heads/first-docs', start.main);
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0] === 'GitHub answered 422: Reference already exists');
    assert.equal(await git('octo/shop.git', 'rev-parse', 'first-docs'), start.main);
    assert.deepEqual(posts(`${shop}/pulls`), []);
  },

  'opens the first docs from a fork in the original': async copilot => {
    await openFirst(copilot, firstDocs, async () => {
      await git('.', 'clone', '-q', '--bare', 'octo/shop.git', 'rin/shop.git');
      await git('shop', 'remote', 'set-url', 'origin', `${gitHub.address}/rin/shop.git`);
    });
    assert.deepEqual(await page('h1 + .hint'), ['octo/shop']);
    await page('#open', 'click');
    await until(async () => (await page('#result'))[0].startsWith('octo/shop#8 is open.'));
    assert.equal(posts(`${shop}/pulls`)[0].head, 'rin:first-docs');
    assert.equal((await git('rin/shop.git', 'ls-tree', '--name-only', 'first-docs:docs')).split('\n').length, 3);
    assert.equal(await git('octo/shop.git', 'branch', '--list', 'first-docs'), '');
  },

  'says what is missing in the first docs': async copilot => {
    await openFirst(copilot, firstDocs.slice(0, firstDocs.indexOf('npm install')));
    assert.deepEqual(await page('.warning'), ['Copilot didn’t finish docs/setup.md.', 'Copilot left out docs/architecture.md.']);
    assert.deepEqual(await page('header strong'), ['docs/README.md', 'docs/setup.md']);
  },

  'says how much of the code Copilot saw': async copilot => {
    await putOnMain({ 'src/long.ts': 'x'.repeat(600_000) });
    await writeFirst(copilot, firstDocs, () => startFirst(copilot));
    assert.deepEqual(await page('.warning'), ['Of long files, Copilot saw only the start.']);
    await putOnMain(Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`src/${index}.ts`, 'code();\n'])));
    await writeFirst(copilot, firstDocs, () => startFirst(copilot));
    assert.deepEqual(await page('.warning'), ['Copilot saw only 250 of the 301 files with code, and of long files only the start.']);
  },

  'writes no first docs where there are some already': async copilot => {
    await putOnMain(docs);
    await startFirst(copilot);
    assert.match(person.errors[0], /^octo\/shop has docs already\./);
    assert.deepEqual(copilot.requests, []);
    assert.equal(hasTab(), false);
  },

  'doesn’t take a page with news for docs': async copilot => {
    await openFirst(copilot, firstDocs, () => putOnMain(newsPage));
    assert.equal((await page('.preview')).length, 3);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await openCheck(copilot, lines(summary), { ...docs, ...newsPage });
    const { prompt } = copilot.requests.at(-1)!;
    assert.match(prompt, /<page file="docs\/exports\.md">/);
    assert.doesNotMatch(prompt, /What’s new/, 'its news come from pull requests that are merged');
  },

  'checks the docs of a pull request from the list': async copilot => {
    await prepareCheck(copilot, lines(summary), docs);
    const [group] = (await list.items.getChildren())!;
    const [item] = (await list.items.getChildren(group))!;
    assert.equal(item.contextValue, 'pullRequest');
    await vscode.commands.executeCommand('copilotPrReview.checkDocs', item);
    assert.deepEqual(await page('h1'), ['Export orders']);
  },
};

/** Puts files on the main branch, here and on GitHub, and opens the tab with the setup check. */
async function openSetup(files?: Record<string, string>, fromStart = true): Promise<void> {
  if (files || !(await isOnMain())) {
    await putOnMain(files ?? {}, fromStart);
  }
  await refreshGit();
  await vscode.commands.executeCommand('copilotPrReview.openDocsWebsite');
  await until(async () => (await page('#finding'))[0] !== '');
}

async function isOnMain(): Promise<boolean> {
  return folder !== '' && (await git('shop', 'branch', '--show-current')) === 'main';
}

/** Leaves files in the working folder that nobody has committed. */
async function commitNothing(files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await vscode.workspace.fs.writeFile(vscode.Uri.file(join(folder, 'shop', path)), Buffer.from(content));
  }
}

async function publishTwoPages(): Promise<void> {
  await openSetup(docs);
  await page('[value=branch]', 'click');
  await page('#pages label:nth-child(1) input', 'click');
  await page('#pages label:nth-child(2) input', 'click');
  await page('#publish', 'click');
  await until(async () => (await page('#result'))[0].startsWith('The pages are on the branch gh-pages now.'));
}

async function filesOf(name: string): Promise<string[]> {
  return (await git('octo/shop.git', 'ls-tree', '-r', '--name-only', name)).split('\n');
}

/** Asks for the first docs, and waits until the tab shows them. */
async function writeFirst(copilot: FakeCopilot, answer: string, start: () => Promise<unknown>): Promise<void> {
  copilot.answer = async report => report(answer);
  await start();
  await until(async () => (await page('.preview')).length > 0);
}

async function openFirst(copilot: FakeCopilot, answer = firstDocs, change?: () => Promise<void>): Promise<void> {
  await putOnMain({});
  await change?.();
  await writeFirst(copilot, answer, () => startFirst(copilot, answer));
}

async function startFirst(copilot: FakeCopilot, answer = firstDocs): Promise<void> {
  copilot.answer = async report => report(answer);
  await refreshGit();
  await vscode.commands.executeCommand('copilotPrReview.writeFirstDocs');
}

const readOrNothing = (path: string) => readFile(path, 'utf8').catch(() => undefined);

async function showDocsFolder(): Promise<void> {
  gitHub.website = path => readOrNothing(join(folder, 'shop/docs', path));
  await openWebsite('');
}

async function showBranch(): Promise<void> {
  gitHub.website = path => git('octo/shop.git', 'show', `gh-pages:${path}`).catch(() => undefined);
  await openWebsite('');
}

/** Opens a website that has these pages, and the files that the extension brings along. */
async function showWebsiteWith(files: Record<string, string>): Promise<void> {
  const site = join(import.meta.dirname, '../../site');
  const html = (await readFile(join(site, 'index.html'), 'utf8')).replace('{{source}}', 'https://github.com/octo/shop/blob/main/docs/').replace('{{partial}}', '').replace('{{name}}', 'shop');
  gitHub.website = async path => (path === 'index.html' ? html : (files[path] ?? readOrNothing(join(site, path.replace('site/', '')))));
  await openWebsite('');
}

/** A docs folder with a complete website. */
export async function website(): Promise<Record<string, string>> {
  const site = join(import.meta.dirname, '../../site');
  const read = async (path: string) => [`docs/${path === 'index.html' ? path : `site/${path}`}`, await readFile(join(site, path), 'utf8')];
  const files = ['index.html', ...scripts.map(path => path.replace('site/', ''))];
  const menu = '- [Shop docs](README.md)\n- [Order exports](exports.md)\n- guide\n  - [Set up](guide/set-up.md)\n- meetings\n  - [Budget](meetings/budget.md)\n';
  return { ...docs, ...Object.fromEntries(await Promise.all(files.map(read))), 'docs/.nojekyll': '', 'docs/SUMMARY.md': menu };
}

/** Makes a pull request in a repository with these docs. */
async function prepareCheck(
  copilot: FakeCopilot,
  answer: string,
  files: Record<string, string>,
  added: Record<string, string> = {},
  changes: object = {},
): Promise<void> {
  await putOnMain(files);
  await git('shop', 'switch', '-q', '-C', branch, 'main');
  await commit('Export since a date', { 'export.ts': 'since();\n', ...added });
  await git('shop', 'push', '-q', 'origin', branch);
  const sha = await git('shop', 'rev-parse', branch);
  const head = { ref: branch, sha, repo: { owner: { login: 'octo' }, name: 'shop' } };
  gitHub.answers[`${shop}/pulls/7`] = [200, { title: 'Export orders', body: '', state: 'open', user: { login: 'octocat' }, head, ...changes }];
  gitHub.answers[`${shop}/pulls/7/files?per_page=100&page=1`] = [
    200,
    [
      { filename: 'export.ts', status: 'modified', patch: '@@ -1 +1 @@\n-start();\n+since();' },
      ...Object.keys(added).map(filename => ({ filename, status: 'added', patch: '@@ -0,0 +1 @@\n+new' })),
    ],
  ];
  gitHub.answers[`${shop}/issues/7/comments`] = [201, { html_url: `${gitHub.address}/octo/shop/pull/7#issuecomment-1` }];
  copilot.answer = async report => report(answer);
}

async function startCheck(...options: Parameters<typeof prepareCheck>): Promise<void> {
  await prepareCheck(...options);
  person.url = `${gitHub.address}/octo/shop/pull/7`;
  await vscode.commands.executeCommand('copilotPrReview.checkDocs');
}

async function openCheck(copilot: FakeCopilot, answer: string, files: Record<string, string> = docs, added = {}, changes = {}): Promise<void> {
  await startCheck(copilot, answer, files, added, changes);
  await page('main');
}
