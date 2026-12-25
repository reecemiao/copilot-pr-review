import { messageOf, withProgress, type App } from './app.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { isDocsPage, readEdits, writeComment, type Pages } from './docsEdits.ts';
import { addToMenu, findMissing, findUnlisted, inspectDocs, isPage, titleOf } from './docsFolder.ts';
import { applyEdits } from './edits.ts';
import { readRepository, type RepositoryLocation } from './gitHub.ts';
import { commitFiles, listDocs, readTexts, type NewFile } from './gitHubFiles.ts';
import type { DocsCheck, DocsEdit, MessageFromDocsCheck, MessageToDocsCheck, PickedEdits } from './messages.ts';
import { readCovered } from './newsPage.ts';
import { openPage } from './page.ts';
import { buildDocsPrompt, fitPrompt, shorten } from './prompt.ts';
import { postComment, readPullRequest, type PullRequest, type PullRequestLocation } from './pullRequest.ts';
import { signIn } from './signIn.ts';
import { readSite } from './site.ts';

/** Room for the changes and most docs folders. Larger ones would use a lot of anyone's Copilot allowance. */
const maxPromptTokens = 100_000;

const body = `
    <main></main>
    <aside>
      <h2>Edits for the docs</h2>
      <h3 id="count"></h3>
      <ul id="selected"></ul>
      <div id="on-branch">
        <label for="message">Commit message</label>
        <input type="text" id="message" value="Update the docs">
        <button id="commit">Commit to the pull request</button>
        <p id="branch" class="hint"></p>
      </div>
      <button id="comment" class="secondary">Send as a comment</button>
      <p class="hint">Shows the edits to the author, and changes nothing.</p>
      <p id="result" role="status"></p>
    </aside>
`;

/** What the check needs to know about the docs of a pull request. */
interface Docs {
  pages: Pages;
  /** The menu of the docs website, if this extension has made one. */
  menu?: string;
  notes: string[];
  /** What Copilot isn't needed for. */
  edits: DocsEdit[];
}

/** Lets Copilot compare a pull request with the docs, and shows the edits that it drafts. */
export async function checkDocsOf(app: App, location: PullRequestLocation): Promise<void> {
  const model = await pickModel('Which Copilot model should check the docs?');
  if (!model) {
    return;
  }
  const accessToken = await signIn(location.origin);
  const { origin, owner, repo, number } = location;
  const url = `${origin}/${owner}/${repo}/pull/${number}`;

  await withProgress(async (report, token, signal) => {
    report('Reading the pull request and the docs…');
    const { pullRequest, files } = await readPullRequest(location, accessToken, signal);
    const newFiles = files.filter(({ status }) => status !== 'modified' && status !== 'removed').map(file => file.filename);
    const docs = await readDocs(app, location, accessToken, pullRequest.head.sha, newFiles, signal);

    const { prompt, unseen, tokens } = await fitPrompt(
      maxCharacters => buildDocsPrompt(pullRequest, files, docs.pages, maxCharacters),
      roomIn(model, maxPromptTokens),
      text => model.countTokens(text, token),
    );
    report(`Waiting for Copilot (${model.name})…`);
    app.log.info(`${url}: sending ${tokens} tokens to ${model.name} (${model.id}) to check the docs`);
    const justification = 'It sends the pull request you picked and pages of the docs to Copilot, to find out which pages need an edit.';
    const answer = await askCopilot(model, prompt, justification, token);
    if (token.isCancellationRequested) {
      return;
    }
    const { edits, summary, unplaced, isComplete } = readEdits(answer, docs.pages);
    app.log.info(`${url}: ${edits.length} edits, and ${unplaced} that don’t fit the pages`);
    app.log[isComplete && !unplaced ? 'debug' : 'warn'](`Copilot’s answer about the docs:\n${answer}`);
    if (!isComplete && edits.length === 0) {
      throw new Error('Copilot’s answer can’t be read. You can find it in the Output panel.');
    }

    const notes = [...docs.notes];
    if (!isComplete) {
      notes.push('Copilot’s answer broke off or can’t be read in full, so edits may be missing.');
    }
    if (unplaced) {
      notes.push(`${unplaced} more of Copilot’s edits can’t be used, because they quote something that isn’t on the page. They are in the Output panel.`);
    }
    if (unseen.length) {
      notes.push(`Copilot didn’t see some files, because they are binary or there was no room: ${shorten(unseen, 10)}.`);
    }
    openTab(app, location, pullRequest, docs, {
      name: `${owner}/${repo}#${number}`,
      url,
      title: pullRequest.title,
      author: pullRequest.user.login,
      notes,
      edits: [...edits, ...docs.edits],
      summary,
      hasMenu: docs.menu !== undefined,
      ...(pullRequest.state === 'open' && pullRequest.head.repo && { branch: pullRequest.head.ref }),
    });
  });
}

async function readDocs(
  app: App,
  location: RepositoryLocation,
  accessToken: string,
  commit: string,
  newFiles: string[],
  signal: AbortSignal,
): Promise<Docs> {
  const files = await listDocs(location, accessToken, commit, signal);
  const pageFiles = files.filter(({ path }) => isDocsPage(path));
  if (pageFiles.length === 0) {
    throw new Error('This repository has no docs yet: no README, and no pages in a docs folder.');
  }
  const texts = await readTexts(location, accessToken, pageFiles, signal);
  const allPages = pageFiles.map(({ path }, index) => [path, texts[index]] as const);
  // The page with news is about pull requests that are merged, and this one isn't yet.
  const pages: Pages = new Map(allPages.filter(([, text]) => !readCovered(text)));

  // The setup check for the docs website is part of this one.
  const paths = files.map(({ path }) => path);
  const read = async (path: string) =>
    pages.get(path) ?? (await readTexts(location, accessToken, files.filter(file => file.path === path), signal))[0];
  if ((await inspectDocs(paths, read)).kind !== 'ours') {
    return { pages, notes: [], edits: [] };
  }
  const repository = await readRepository(location, accessToken, signal);
  const site = await readSite(app.extensionUri.fsPath, repository, false);
  const missing = await findMissing(paths, read, site, location.repo);
  const names = [...new Set(missing.map(({ path }) => path.replace(/^docs\/site\/.*/, 'docs/site/')))];
  const notes = names.length
    ? [`Some files of the docs website are missing or old: ${names.join(', ')}. “Set Up or Publish the Docs Website” adds them.`]
    : [];
  if (!paths.includes('docs/SUMMARY.md')) {
    return { pages, notes, edits: [] };
  }
  const menu = await read('docs/SUMMARY.md');
  const unlisted = (await findUnlisted(paths, read)).filter(({ path }) => newFiles.includes(`docs/${path}`));
  const reason = `The menu of the docs website doesn’t lead to ${unlisted.map(({ path }) => path).join(', ')} yet.`;
  return {
    pages,
    menu,
    notes,
    edits: unlisted.length ? [{ path: 'docs/SUMMARY.md', reason, before: menu, after: addToMenu(menu, unlisted) }] : [],
  };
}

function openTab(app: App, location: PullRequestLocation, { head }: PullRequest, docs: Docs, check: DocsCheck): void {
  const { origin, owner, repo } = location;
  // Both change with every commit from here.
  let commit = head.sha;
  const pages: Pages = new Map([...docs.pages, ...(docs.menu === undefined ? [] : [['docs/SUMMARY.md', docs.menu] as const])]);

  openPage<MessageFromDocsCheck, MessageToDocsCheck>(app.extensionUri, {
    title: `Docs for ${check.name}`,
    script: 'docsCheck',
    data: check,
    body,
    onMessage: async (message, tellPage) => {
      try {
        if (message.type === 'commit') {
          const { edits } = message;
          tellPage({ type: 'committed', url: await commitEdits(edits.map(asLeftByPerson), message.message), edits });
        } else if (message.type === 'comment') {
          const { edits } = message;
          tellPage({ type: 'commented', url: await sendEdits(edits.map(asLeftByPerson)), edits });
        }
      } catch (error) {
        tellPage({ type: 'notDone', reason: messageOf(error) });
        app.showError(error);
      }
    },
  });

  function asLeftByPerson({ edit, after }: PickedEdits[number]): DocsEdit {
    return { ...check.edits[edit], after };
  }

  async function commitEdits(edits: DocsEdit[], message: string): Promise<string> {
    const files = addNewPagesToMenu(applyEdits(edits, pages));
    const home = { origin, owner: head.repo!.owner.login, repo: head.repo!.name };
    const options = { branch: head.ref, parent: commit, message, files };
    const { sha, url } = await commitFiles(home, await signIn(origin), options);
    commit = sha;
    files.forEach(({ path, content }) => pages.set(path, content));
    app.log.info(`${check.url}: committed ${edits.length} edits for the docs`);
    return url;
  }

  async function sendEdits(edits: DocsEdit[]): Promise<string> {
    const addressOf = (path: string) => `${origin}/${owner}/${repo}/blob/${head.sha}/${path}`;
    const url = await postComment(location, await signIn(origin), writeComment(edits, addressOf));
    app.log.info(`${check.url}: sent ${edits.length} edits for the docs as a comment`);
    return url;
  }

  /** Nobody finds a new page on the docs website unless the menu leads to it. */
  function addNewPagesToMenu(files: NewFile[]): NewFile[] {
    const path = 'docs/SUMMARY.md';
    const added = files
      .filter(file => !pages.has(file.path))
      .map(file => ({ path: file.path.slice('docs/'.length), content: file.content }))
      .filter(({ path }) => isPage(path))
      .map(({ path, content }) => ({ path, title: titleOf(content, path) }));
    if (docs.menu === undefined || added.length === 0) {
      return files;
    }
    const menu = files.find(file => file.path === path)?.content ?? pages.get(path)!;
    return [...files.filter(file => file.path !== path), { path, content: addToMenu(menu, added) }];
  }
}
