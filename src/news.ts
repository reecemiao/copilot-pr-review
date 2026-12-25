import * as vscode from 'vscode';
import { findMentions, linkMentions } from '../webview/mentions.ts';
import { withProgress, type App } from './app.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { openDocsDraft } from './docsDraft.ts';
import { addToMenu, readMenu, titleOf } from './docsFolder.ts';
import { pickCopy, type LocalCopy } from './git.ts';
import { getAll, readRepository, repositoryUrl, type Repository, type RepositoryLocation } from './gitHub.ts';
import { findCommit, listDocs, readTexts, type NewFile } from './gitHubFiles.ts';
import { offerChanges } from './lookUps.ts';
import type { MessageFromDocsDraft, Source } from './messages.ts';
import { addSection, findNewsPage, readCovered, readNewestSections, readSection } from './newsPage.ts';
import { buildNewsPrompt, fitPrompt, shorten } from './prompt.ts';
import { findBranches, findFreeName, propose } from './proposal.ts';
import { findLastRelease, findMergedPullRequests, type ChangedFile, type MergedPullRequest } from './pullRequest.ts';
import { signIn } from './signIn.ts';

/** Room for the pull requests of several months. More would use a lot of anyone's Copilot allowance. */
const maxTokens = 100_000;
/** The part of it that is for the code that Copilot wants to see. */
const shareForChanges = 0.2;

/** Lets Copilot write what is new since the last time, and shows it before anything happens with it. */
export async function writeNews(app: App, chosen?: LocalCopy): Promise<void> {
  const copy = chosen ?? (await pickCopy('Which repository has news?'));
  const model = copy && (await pickModel('Which Copilot model should write what’s new?'));
  if (!copy || !model) {
    return;
  }
  const accessToken = await signIn(copy.home.origin);
  const material = await withProgress((report, _token, signal) => {
    report('Reading the docs…');
    return readMaterial(copy, accessToken, signal);
  });
  const start = material && (await pickStart(readCovered(material.page), material.release));
  const draft = start && (await askForNews(app, accessToken, model, material, start));
  if (draft) {
    showNews(app, material, start, draft);
  }
}

type Material = Awaited<ReturnType<typeof readMaterial>>;

/** Reads what is there already: the page, and the last release. */
async function readMaterial(copy: LocalCopy, accessToken: string, signal: AbortSignal) {
  const home = await readRepository(copy.home, accessToken, signal);
  const target = home.parent ?? home;
  const { branches } = await findBranches(home, accessToken, 'whats-new');
  const open = branches.find(({ pullRequest }) => pullRequest)?.pullRequest;
  if (open) {
    const name = `${target.owner}/${target.repo}#${open.number}`;
    throw new Error(`${name} already adds to this page. Merge or close it first. Otherwise, the same news would be there twice.`);
  }
  const { paths, read } = await readDocs(target, accessToken, 'HEAD', signal);
  const path = findNewsPage(paths);
  return {
    home,
    target,
    path,
    page: await read(path),
    readme: await read(paths.find(path => /^readme\.md$/i.test(path)) ?? ''),
    release: await findLastRelease(target, accessToken, signal),
    branch: findFreeName('whats-new', branches),
  };
}

interface Draft {
  merged: MergedPullRequest[];
  /** How many were merged. GitHub doesn't list all of them if there are very many. */
  total: number;
  section: string;
}

/** Lets Copilot write a section about everything that was merged. Returns undefined if that is nothing. */
async function askForNews(
  app: App,
  accessToken: string,
  model: vscode.LanguageModelChat,
  { target, page, readme }: Material,
  start: Start,
): Promise<Draft | undefined> {
  const name = `${target.owner}/${target.repo}`;
  return withProgress(async (report, token, signal) => {
    report('Looking for merged pull requests…');
    const { merged, total } = await findMergedPullRequests(target, accessToken, target.defaultBranch, start.date, signal);
    if (merged.length === 0) {
      void vscode.window.showInformationMessage(`Nothing was merged into ${target.defaultBranch} ${start.name}.`);
      return undefined;
    }
    const room = roomIn(model, maxTokens);
    const today = showDate(new Date(), true);
    const news = { name, readme, older: readNewestSections(page), today, merged };
    const { prompt, tokens } = await fitPrompt(
      maxCharacters => buildNewsPrompt(news, maxCharacters),
      room * (1 - shareForChanges),
      text => model.countTokens(text, token),
    );
    report(`Waiting for Copilot (${model.name})…`);
    app.log.info(`${name}: sending ${tokens} tokens to ${model.name} (${model.id}) about ${merged.length} merged pull requests`);
    const tools = offerChanges(
      number => getAll<ChangedFile>(`${repositoryUrl(target)}/pulls/${number}/files`, accessToken, signal),
      // Code has about three characters per token.
      room * shareForChanges * 3,
      what => {
        report(`Copilot looks at ${what}…`);
        app.log.info(`${name}: Copilot looks at ${what}`);
      },
    );
    const justification = 'It sends the texts of the merged pull requests to Copilot, and the changes of some of them, to write what is new.';
    const answer = await askCopilot(model, prompt, justification, token, tools);
    app.log.debug(`What’s new, by Copilot:\n${answer}`);
    return token.isCancellationRequested ? undefined : { merged, total, section: readSection(answer, today) };
  });
}

/** Opens the tab, where the person can change the section before it becomes a pull request. */
function showNews(app: App, { home, target, path, branch }: Material, start: Start, { merged, total, section }: Draft): void {
  const name = `${target.owner}/${target.repo}`;
  const isOne = merged.length === 1;
  const sources = merged.map(({ number, title, html_url }) => ({ number, title, url: html_url }));
  const mentions = [...new Set(findMentions(section))];
  const unknown = mentions.filter(number => !sources.some(source => source.number === number)).map(number => `#${number}`);
  const notes = [
    ...(mentions.length ? [] : ['Copilot found nothing in these pull requests that readers would notice.']),
    ...(total > merged.length ? [`GitHub lists only ${merged.length} of the ${total} pull requests, so something may be missing.`] : []),
    ...(unknown.length
      ? [`Copilot mentions something that isn’t one of these pull requests: ${shorten(unknown, 5)}. Check whether that is right.`]
      : []),
  ];
  const draft = {
    repository: name,
    heading: 'What’s new',
    subtitle: `${name}, ${merged.length} ${isOne ? 'pull request' : 'pull requests'} merged ${start.name}`,
    notes,
    intro: `Copilot wrote this section from the pull requests, and it can be wrong. Read it before you open the pull request. It goes to the top of ${path}.`,
    pages: [{ path, text: section }],
    sources,
    title: `Add what’s new until ${showDate(new Date())}`,
    body: `Copilot wrote this from the ${isOne ? 'pull request that was' : `${merged.length} pull requests that were`} merged into ${target.defaultBranch} ${start.name}. Please check whether it is right, and whether something is missing.`,
    branch,
  };
  const until = merged.at(-1)!.pull_request.merged_at;
  openDocsDraft(app, `What’s new in ${name}`, draft, openIn({ home, target, path, sources, until }));
}

/** Where a section goes. */
interface Place {
  /** The repository that gets the new branch. For somebody who works in a fork, that is the fork. */
  home: Repository;
  /** The one that has the page. */
  target: Repository;
  path: string;
  sources: Source[];
  /** The moment until which the section covers everything. */
  until: string;
}

/** Puts the section on the page as it is by then, and opens a pull request. */
function openIn({ home, target, path, sources, until }: Place) {
  return async ({ title, body, branch, pages: [{ text }] }: MessageFromDocsDraft) => {
    const accessToken = await signIn(target.origin);
    const base = target.defaultBranch;
    const parent = (await findCommit(target, accessToken, base))!;
    const { read } = await readDocs(target, accessToken, parent);
    const content = addSection(await read(path), linkMentions(text, sources), until);
    const files: NewFile[] = [{ path, content }];
    const menu = await read('docs/SUMMARY.md');
    const address = path.slice('docs/'.length);
    if (menu && !readMenu(menu).includes(address)) {
      files.push({ path: 'docs/SUMMARY.md', content: addToMenu(menu, [{ path: address, title: titleOf(content, address) }]) });
    }
    return propose(home, target, accessToken, { branch, parent, base, title, body, message: title, files });
  };
}

/** Lists the docs at a commit. What isn't there reads like an empty file. */
async function readDocs(
  target: RepositoryLocation,
  accessToken: string,
  commit: string,
  signal?: AbortSignal,
): Promise<{ paths: string[]; read: (path: string) => Promise<string> }> {
  const files = await listDocs(target, accessToken, commit, signal);
  const read = async (path: string) => (await readTexts(target, accessToken, files.filter(file => file.path === path), signal))[0] ?? '';
  return { paths: files.map(({ path }) => path), read };
}

interface Start {
  /** Such as "since v2.4.0". */
  name: string;
  date: string;
}

/** Asks which pull requests the section should be about. */
async function pickStart(covered: string | undefined, release: { name: string; date: string } | undefined): Promise<Start | undefined> {
  const monthAgo = new Date();
  monthAgo.setDate(monthAgo.getDate() - 30);
  const items = [
    ...(covered ? [{ label: 'Since the last section of the page', name: `since ${showDate(covered)}`, date: covered }] : []),
    ...(release ? [{ label: `Since ${release.name}`, name: `since ${release.name}`, date: release.date }] : []),
    { label: 'In the last 30 days', name: 'in the last 30 days', date: monthAgo.toISOString() },
    { label: 'Since another day…', name: '', date: '' },
  ].map(item => ({ ...item, description: item.date && showDate(item.date) }));
  const item = await vscode.window.showQuickPick(items, { title: 'Which merged pull requests should Copilot write about?' });
  if (!item || item.date) {
    return item;
  }
  const isDay = (text: string) => /^\d{4}-\d\d-\d\d$/.test(text.trim()) && Date.parse(text) < Date.now();
  const day = await vscode.window.showInputBox({
    title: 'Which merged pull requests should Copilot write about?',
    prompt: 'The first day, such as 2026-10-01.',
    ignoreFocusOut: true,
    validateInput: text => (!text || isDay(text) ? undefined : 'Write a day in the past, such as 2026-10-01.'),
  });
  if (!day) {
    return undefined;
  }
  const date = new Date(`${day.trim()}T00:00`);
  return { name: `since ${showDate(date)}`, date: date.toISOString() };
}

/** Leaves out the year when it is this one. */
function showDate(date: Date | string, withYear = false): string {
  const day = new Date(date);
  const needsYear = withYear || day.getFullYear() !== new Date().getFullYear();
  return day.toLocaleDateString('en', { day: 'numeric', month: 'long', ...(needsYear && { year: 'numeric' }) });
}
