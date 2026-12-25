import { messageOf, withProgress, type App } from './app.ts';
import { cutMark, pickFiles } from './codeDigest.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { isDocsPage } from './docsEdits.ts';
import { addToMenu, findMissing, inspectDocs, makeMenu, titleOf } from './docsFolder.ts';
import { pickCopy, type LocalCopy } from './git.ts';
import { readRepository, type Repository } from './gitHub.ts';
import { commitFiles, createBranch, deleteBranch, findCommit, listAllFiles, readTexts, type NewFile } from './gitHubFiles.ts';
import type { FirstDocs, MessageFromFirstDocs, MessageToFirstDocs } from './messages.ts';
import { openPage } from './page.ts';
import { buildFirstDocsPrompt, fitPrompt, readFirstDocs } from './prompt.ts';
import { describeHead, openPullRequest } from './pullRequest.ts';
import { signIn } from './signIn.ts';
import { readSite } from './site.ts';

/** Room for all the code of a small repository, and for the most important parts of a large one. */
const maxPromptTokens = 100_000;
/** With more files than this, there would be too little room for each of them. */
const maxFiles = 250;

const body = `
    <main></main>
    <aside>
      <h2>Your pull request</h2>
      <h3 id="count"></h3>
      <label for="title">Title</label>
      <input type="text" id="title" value="Add the first docs">
      <label for="description">Description</label>
      <textarea id="description"></textarea>
      <label for="branch">New branch</label>
      <input type="text" id="branch" value="first-docs">
      <label id="website">
        <input type="checkbox" id="has-website">
        Add the files for a docs website
        <span class="hint">With them, GitHub Pages can publish the docs folder</span>
      </label>
      <div id="action">
        <button id="open">Open pull request</button>
        <p class="hint">Commits the pages to the new branch on GitHub, and opens the pull request under your name.</p>
      </div>
      <p id="result" role="status"></p>
    </aside>
`;

/** Where the first docs go. */
interface Place {
  /** The repository that gets the docs. */
  target: Repository;
  /** The one that gets the new branch. For somebody who works in a fork, that is the fork. */
  home: Repository;
  /** The files that the repository has now. */
  paths: string[];
}

/** Lets Copilot write the first docs of a repository, and shows them before anything happens with them. */
export async function writeFirstDocs(app: App, wantsWebsite: boolean, chosen?: LocalCopy): Promise<void> {
  const copy = chosen ?? (await pickCopy('Which repository needs docs?'));
  const model = copy && (await pickModel('Which Copilot model should write the first docs?'));
  if (!copy || !model) {
    return;
  }
  const accessToken = await signIn(copy.home.origin);
  await withProgress(async (report, token, signal) => {
    report('Reading the code…');
    const home = await readRepository(copy.home, accessToken, signal);
    const target = home.parent ?? home;
    const name = `${target.owner}/${target.repo}`;
    const commit = await findCommit(target, accessToken, target.defaultBranch);
    const files = commit ? await listAllFiles(target, accessToken, commit) : [];
    const paths = files.map(({ path }) => path);
    if (paths.some(path => path.startsWith('docs/') && isDocsPage(path))) {
      throw new Error(`${name} has docs already. To find out what is missing there, check the docs of a pull request.`);
    }
    const all = pickFiles(files, Infinity);
    if (all.length === 0) {
      throw new Error(`There is no code in ${name} that Copilot could write about.`);
    }
    const picked = all.slice(0, maxFiles);
    const texts = await readTexts(target, accessToken, picked, signal);
    const code = picked.map(({ path }, index) => ({ path, text: texts[index] }));

    const { prompt, unseen, tokens } = await fitPrompt(
      maxCharacters => buildFirstDocsPrompt(name, paths, code, maxCharacters),
      roomIn(model, maxPromptTokens),
      text => model.countTokens(text, token),
    );
    report(`Waiting for Copilot (${model.name})…`);
    app.log.info(`${name}: sending ${tokens} tokens to ${model.name} (${model.id}) for the first docs`);
    const justification = 'It sends the names of all files and much of the code of this repository to Copilot, to write its first docs.';
    const answer = await askCopilot(model, prompt, justification, token);
    if (token.isCancellationRequested) {
      return;
    }
    const { pages, problems } = readFirstDocs(answer);
    app.log[problems.length ? 'warn' : 'debug'](`Copilot’s first docs:\n${answer}`);
    if (pages.length === 0) {
      throw new Error('Copilot’s answer can’t be read. You can find it in the Output panel.');
    }

    const read = async (path: string) => (await readTexts(target, accessToken, files.filter(file => file.path === path), signal))[0];
    const { kind } = await inspectDocs(paths, read);
    // A website would publish what is in the docs folder now, and only the tab for the website asks about that.
    const canHaveWebsite = kind === 'missing' || (kind === 'undecided' && wantsWebsite);
    const notes = [...problems];
    const seen = picked.length - unseen.length;
    if (seen < all.length) {
      notes.push(`Copilot saw only ${seen} of the ${all.length} files with code, and of long files only the start.`);
    } else if (prompt.includes(cutMark)) {
      notes.push('Of long files, Copilot saw only the start.');
    }
    openTab(app, { target, home, paths }, {
      repository: name,
      notes,
      pages,
      body: `This adds the first docs. Copilot wrote them from the code at ${commit!.slice(0, 7)}, so please check whether they are right.`,
      ...(canHaveWebsite && { hasWebsite: wantsWebsite }),
    });
  });
}

function openTab(app: App, place: Place, docs: FirstDocs): void {
  openPage<MessageFromFirstDocs, MessageToFirstDocs>(app.extensionUri, {
    title: `First docs for ${docs.repository}`,
    script: 'firstDocs',
    data: docs,
    body,
    showsMarkdown: true,
    onMessage: async (message, tellPage) => {
      if (message.type !== 'open') {
        return;
      }
      try {
        const { number, html_url } = await open(app, place, message);
        app.log.info(`Opened ${html_url}`);
        app.refreshList();
        tellPage({ type: 'opened', name: `${docs.repository}#${number}`, url: html_url });
      } catch (error) {
        tellPage({ type: 'notOpened', reason: messageOf(error) });
        app.showError(error);
      }
    },
  });
}

/** Commits the pages to a new branch, and opens a pull request for it. */
async function open(
  app: App,
  { target, home, paths }: Place,
  { title, body, branch, pages, hasWebsite }: MessageFromFirstDocs,
): Promise<{ number: number; html_url: string }> {
  const accessToken = await signIn(home.origin);
  const files: NewFile[] = pages.map(({ path, text }) => ({ path, content: text }));
  if (hasWebsite) {
    const [start, ...rest] = files.map(({ path, content }) => {
      const page = path.slice('docs/'.length);
      return { path: page, title: titleOf(content, page) };
    });
    if (!paths.includes('docs/SUMMARY.md')) {
      // The pages are in a good order already. A menu that is made later goes by their names.
      files.push({ path: 'docs/SUMMARY.md', content: addToMenu(makeMenu([start]), rest) });
    }
    const site = await readSite(app.extensionUri.fsPath, target, false);
    const read = async (path: string) => files.find(file => file.path === path)!.content;
    files.push(...(await findMissing([...paths, ...files.map(({ path }) => path)], read, site, target.repo)));
  }
  const parent = await findCommit(target, accessToken, target.defaultBranch);
  await createBranch(home, accessToken, branch, parent!);
  try {
    await commitFiles(home, accessToken, { branch, parent: parent!, message: title, files });
    const head = describeHead(home, target, branch);
    return await openPullRequest(target, accessToken, { title, body, ...head, base: target.defaultBranch, draft: false });
  } catch (error) {
    // Otherwise the branch would be in the way when the person tries again.
    await deleteBranch(home, accessToken, branch).catch(() => {});
    throw error;
  }
}
