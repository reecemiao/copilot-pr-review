import * as vscode from 'vscode';
import { messageOf, withProgress, type App } from './app.ts';
import {
  addToMenu,
  findMissing,
  findPictures,
  findUnlisted,
  hasCurrentScripts,
  inspectDocs,
  isOwnWebsite,
  isPage,
  isScript,
  makeMenu,
  readMenu,
  titleOf,
  type DocsFolder,
} from './docsFolder.ts';
import { writeFirstDocs } from './firstDocs.ts';
import { pickCopy, type LocalCopy } from './git.ts';
import { readPagesSite, readRepository, type PagesSite, type Repository } from './gitHub.ts';
import { findCommit, listAllFiles, listDocs, readTexts, replaceFiles, type RemoteFile } from './gitHubFiles.ts';
import type { DocsWebsite, MessageFromDocsWebsite, MessageToDocsWebsite, WebsitePlace } from './messages.ts';
import { writeNews } from './news.ts';
import { openPage } from './page.ts';
import { signIn } from './signIn.ts';
import { readSite } from './site.ts';

/** The branch for a website that has only some of the pages. */
const websiteBranch = 'gh-pages';

const body = `
    <main>
      <h1>Docs website</h1>
      <p id="repository" class="hint"></p>
      <p id="finding"></p>
      <section id="question">
        <h2>Can everything in the docs folder be published?</h2>
        <p id="audience"></p>
        <ul id="files" class="files"></ul>
        <label>
          <input type="radio" name="place" value="folder">
          Yes, everything
          <span class="hint">The files for the website go into the docs folder. From then on, every merge updates the website.</span>
        </label>
        <label>
          <input type="radio" name="place" value="branch">
          No, only some pages
          <span class="hint">They get copied to a branch of their own, and the docs folder stays as it is. After a merge, somebody has to click Publish docs.</span>
        </label>
      </section>
      <section id="in-folder">
        <h2>What is missing</h2>
        <dl id="missing"></dl>
      </section>
      <section id="unlisted">
        <h2>Pages that aren’t in the menu</h2>
        <ul id="not-in-menu" class="files"></ul>
        <button id="add-to-menu" class="link">Add them to docs/SUMMARY.md</button>
      </section>
      <section id="on-branch">
        <h2>Pages to publish</h2>
        <p class="hint">Pictures in these pages get published, too. Links to other pages lead to GitHub.</p>
        <div id="pages"></div>
      </section>
    </main>
    <aside>
      <h2>Your website</h2>
      <p id="settings"></p>
      <p><a id="settings-url">Open the settings of GitHub Pages</a></p>
      <button id="add">Add these files</button>
      <button id="publish">Publish docs</button>
      <p id="action-hint" class="hint"></p>
      <div id="first-docs">
        <button id="write" class="secondary">Let Copilot write the pages</button>
        <p class="hint">Drafts an overview, a setup guide and an architecture chart from the code. They become a pull request, together with the files for the website.</p>
      </div>
      <div id="news">
        <button id="write-news" class="secondary">Let Copilot write what’s new</button>
        <p class="hint">Drafts the next section of a page with news, from the pull requests that were merged. It becomes a pull request, too.</p>
      </div>
      <p id="result" role="status"></p>
    </aside>
`;

/** Opens a tab with the setup check, where a person can add what a docs website needs, and publish it. */
export async function openDocsWebsite(app: App): Promise<void> {
  const copy = await pickCopy('Which repository is the website for?');
  if (!copy) {
    return;
  }
  const accessToken = await signIn(copy.home.origin);
  let target: Repository | undefined;
  let website: DocsWebsite | undefined;
  await withProgress(async (report, _token, signal) => {
    report('Looking at the docs…');
    const home = await readRepository(copy.home, accessToken, signal);
    // The website belongs to the original, also for people who work in a fork of it.
    target = home.parent ?? home;
    website = await checkDocs(app, copy, target, signal);
  });
  if (target && website) {
    openTab(app, copy, target, website);
  }
}

function openTab(app: App, copy: LocalCopy, target: Repository, website: DocsWebsite): void {
  openPage<MessageFromDocsWebsite, MessageToDocsWebsite>(app.extensionUri, {
    title: 'Docs website',
    script: 'docsWebsite',
    data: website,
    body,
    onMessage: async (message, tellPage) => {
      try {
        let result: string | undefined;
        if (message.type === 'writeFirstDocs') {
          await writeFirstDocs(app, true, copy);
        } else if (message.type === 'writeNews') {
          await writeNews(app, copy);
        } else if (message.type === 'addFiles') {
          result = await addFiles(app, copy, target);
        } else if (message.type === 'addToMenu') {
          result = await addPagesToMenu(copy);
        } else if (message.type === 'publish') {
          result = await publish(app, target, message.pages);
        }
        if (result !== undefined) {
          tellPage({ type: 'done', result, website: await checkDocs(app, copy, target) });
        }
      } catch (error) {
        tellPage({ type: 'notDone', reason: messageOf(error) });
        app.showError(error);
      }
    },
  });
}

/** Finds out what the docs folder on this computer is for, and what is on GitHub already. */
async function checkDocs(app: App, copy: LocalCopy, target: Repository, signal?: AbortSignal): Promise<DocsWebsite> {
  const { origin, owner, repo, defaultBranch, isPrivate, hasPages } = target;
  const paths = await copy.listFiles();
  const [wrongName] = paths.flatMap(path => /^docs(?=\/)/i.exec(path)?.[0] ?? []).filter(name => name !== 'docs');
  if (wrongName) {
    throw new Error(`GitHub Pages only knows a folder called docs, in lower case. Rename ${wrongName} first.`);
  }
  const read = readerOf(copy);
  const folder = await inspectDocs(paths, read);
  const site = await readSite(app.extensionUri.fsPath, target, false);
  const missing = folder.kind === 'other' ? [] : await findMissing(paths, read, site, repo);

  const accessToken = await signIn(origin);
  const commit = await findCommit(target, accessToken, defaultBranch);
  const onGitHub = commit ? await listDocs(target, accessToken, commit, signal) : [];
  const [html = ''] = await readTexts(target, accessToken, onGitHub.filter(({ path }) => path === 'docs/index.html'), signal);
  const branch = await readWebsiteBranch(target, accessToken);
  // Why GitHub Pages can't be read is worth knowing, but it doesn't keep anybody from adding files.
  const pagesSite = hasPages ? await readPagesSite(target, accessToken, signal).catch(messageOf) : undefined;
  return {
    repository: `${owner}/${repo}`,
    finding: explainFolder(folder, missing.length === 0),
    isUndecided: folder.kind === 'undecided',
    place: findPlace(folder, branch.isOwn),
    audience: isPrivate
      ? 'Depending on your GitHub, everybody on the internet can open them, even though this repository is private.'
      : 'This repository is public, so everybody can read them already.',
    files: paths.filter(path => path.startsWith('docs/')),
    missing: missing
      .filter(({ path }) => !path.startsWith('docs/site/') || path === 'docs/site/viewer.js')
      .map(({ path, purpose }) => ({ path: path.replace(/^docs\/site\/.*/, 'docs/site/'), purpose })),
    notInMenu: folder.kind === 'ours' ? (await findUnlisted(paths, read)).map(({ path }) => path) : [],
    pages: listPages(onGitHub).map(path => ({ path, isPublished: branch.pages.includes(path) })),
    settings: {
      folder: explainSettings(pagesSite, defaultBranch, '/docs', isOwnWebsite(html)),
      branch: explainSettings(pagesSite, websiteBranch, '/', branch.isOwn),
    },
    settingsUrl: `${origin}/${owner}/${repo}/settings/pages`,
  };
}

/** Decides where the website goes. Returns undefined when only the person can tell. */
function findPlace({ kind }: DocsFolder, isOnBranch: boolean): WebsitePlace | undefined {
  if (kind === 'undecided') {
    return isOnBranch ? 'branch' : undefined;
  }
  return kind === 'other' ? 'branch' : 'folder';
}

function explainFolder(folder: DocsFolder, isComplete: boolean): string {
  switch (folder.kind) {
    case 'missing':
      return 'This repository has no docs folder yet. The extension can create one, with a start page and the files for a website.';
    case 'ours':
      return `This extension has set up the docs folder. ${isComplete ? 'Everything is there.' : 'Something is missing now, or old.'}`;
    case 'other': {
      const user = folder.tool ? `${folder.tool} uses the docs folder` : 'The docs folder has a website of its own';
      return `${user}, as ${folder.sign} shows. So this extension leaves it alone. If you want a website from this extension anyway, choose its pages below.`;
    }
    case 'undecided':
      return 'No docs tool seems to use the docs folder. So only you can tell whether it is meant to be published.';
  }
}

/** Says what GitHub Pages does now, and what somebody has to choose in its settings. */
function explainSettings(site: PagesSite | string | undefined, branch: string, path: string, isOwn: boolean): string {
  if (typeof site === 'string') {
    return site;
  }
  const choice = `“Deploy from a branch”, ${branch} and ${path === '/' ? '/ (root)' : path}`;
  if (!site) {
    return `There is no website yet. When the files are on ${branch}, open the settings of GitHub Pages, and choose ${choice}.`;
  }
  const { html_url, build_type, source, status } = site;
  const audience = site.public ? 'Everybody can open it.' : 'Only people who can read the repository can open it.';
  if (build_type !== 'workflow' && source?.branch === branch && source.path === path) {
    const state = { built: '', building: ' GitHub is publishing a new version now.', errored: ' GitHub couldn’t publish the last version.' };
    const news = status ? state[status] : ' GitHub hasn’t published it yet.';
    return isOwn
      ? `It is at ${html_url}. ${audience}${news}`
      : `GitHub Pages already publishes a website from here, at ${html_url}. The new one takes its place as soon as the files are on ${branch}.`;
  }
  const from = build_type === 'workflow' || !source ? 'a GitHub Actions workflow' : `${source.path} on ${source.branch}`;
  return `This repository already has a website from ${from}, at ${html_url}. It can have only one. If you choose ${choice} in the settings of GitHub Pages, the new one takes its place.`;
}

/** Reads what is on the branch for a website with only some of the pages. */
async function readWebsiteBranch(
  target: Repository,
  accessToken: string,
): Promise<{ files: RemoteFile[]; isOwn: boolean; pages: string[]; version: string }> {
  const commit = await findCommit(target, accessToken, websiteBranch);
  const files = commit ? await listAllFiles(target, accessToken, commit) : [];
  const read = async (path: string) => {
    const file = files.find(file => file.path === path);
    return file ? (await readTexts(target, accessToken, [file]))[0] : '';
  };
  const [html, menu, version] = await Promise.all(['index.html', 'SUMMARY.md', 'site/version.txt'].map(read));
  return { files, isOwn: isOwnWebsite(html), pages: readMenu(menu), version };
}

/** Adds what the website in the docs folder needs. Committing it is up to the person. */
async function addFiles(app: App, copy: LocalCopy, target: Repository): Promise<string> {
  const paths = await copy.listFiles();
  const site = await readSite(app.extensionUri.fsPath, target, false);
  const missing = await findMissing(paths, readerOf(copy), site, target.repo);
  const uriOf = (path: string) => vscode.Uri.joinPath(copy.folder, path);
  const isOnDisk = (path: string) => vscode.workspace.fs.stat(uriOf(path)).then(() => true, () => false);
  for (const { path } of missing) {
    // Whatever Git ignores isn't in the list. It must not get lost, and couldn't get into the repository either.
    if (!paths.includes(path) && (await isOnDisk(path))) {
      throw new Error(`Git ignores ${path}, so the website would never get it. Change your .gitignore first.`);
    }
  }
  for (const { path, content } of missing) {
    await vscode.workspace.fs.writeFile(uriOf(path), Buffer.from(content));
  }
  const added = await copy.listFiles();
  const ignored = missing.find(({ path }) => !added.includes(path));
  if (ignored) {
    throw new Error(`The files are there now, but Git ignores ${ignored.path}. Change your .gitignore before you commit them.`);
  }
  return 'The files are in your docs folder now. Look at them, commit them on a branch, and open a pull request.';
}

async function addPagesToMenu(copy: LocalCopy): Promise<string> {
  const read = readerOf(copy);
  const pages = await findUnlisted(await copy.listFiles(), read);
  const path = 'docs/SUMMARY.md';
  const menu = addToMenu(await read(path), pages);
  await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(copy.folder, path), Buffer.from(menu));
  return 'The pages are in docs/SUMMARY.md now. You can move them around there, and commit the file when it is right.';
}

/** Copies pages from the default branch to the branch for the website. */
async function publish(app: App, target: Repository, chosen: string[]): Promise<string> {
  const { origin, owner, repo, defaultBranch } = target;
  const accessToken = await signIn(origin);
  const old = await readWebsiteBranch(target, accessToken);
  if (old.files.length && !old.isOwn) {
    const replace = 'Replace It';
    const answer = await vscode.window.showWarningMessage(
      `The branch ${websiteBranch} of ${owner}/${repo} has something else on it. Replace it with the docs website?`,
      { modal: true, detail: 'It is probably another website. Its files stay in the history of the branch.' },
      replace,
    );
    if (answer !== replace) {
      return '';
    }
  }

  const commit = await findCommit(target, accessToken, defaultBranch);
  const files = commit ? await listDocs(target, accessToken, commit) : [];
  const fromDocs = (path: string) => {
    const file = files.find(file => file.path === `docs/${path}`);
    return file ? [{ path, sha: file.sha }] : [];
  };
  const pages = chosen.flatMap(fromDocs);
  const texts = await readTexts(target, accessToken, pages);
  const pictures = [...new Set(texts.flatMap((text, index) => findPictures(text, pages[index].path)))].flatMap(fromDocs);
  const menu = makeMenu(pages.map(({ path }, index) => ({ path, title: titleOf(texts[index], path) })));

  const site = await readSite(app.extensionUri.fsPath, target, true);
  const isCurrent = hasCurrentScripts(path => old.files.some(file => file.path === path), old.version, site);
  const message = `Publish the docs from ${defaultBranch} at ${commit?.slice(0, 7)}`;
  const isNew = await replaceFiles(target, accessToken, websiteBranch, message, [
    ...pages,
    ...pictures,
    { path: 'SUMMARY.md', content: menu },
    ...site.filter(file => !isScript(file)),
    ...(isCurrent ? old.files : site).filter(isScript),
    // GitHub keeps the website's own domain in this file.
    ...old.files.filter(({ path }) => old.isOwn && path === 'CNAME'),
  ]);
  app.log.info(`${owner}/${repo}: published ${pages.length} pages and ${pictures.length} pictures`);
  return isNew
    ? `The pages are on the branch ${websiteBranch} now. GitHub needs a few minutes for a new version of the website.`
    : 'Nothing has changed since the last time, so there was nothing to publish.';
}

function readerOf({ folder }: LocalCopy): (path: string) => Promise<string> {
  return async path => new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder, path)));
}

/** Lists the pages in the docs folder. Their paths start there. */
function listPages(files: RemoteFile[]): string[] {
  return files.flatMap(({ path }) => (path.startsWith('docs/') ? path.slice('docs/'.length) : [])).filter(isPage);
}
