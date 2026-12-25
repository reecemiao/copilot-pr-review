import * as vscode from 'vscode';
import { messageOf, withProgress, type App } from './app.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { pickBranch, type LocalBranch, type RemoteBranch } from './git.ts';
import { isSameRepository, readRepository, readViewer, type Repository, type RepositoryLocation } from './gitHub.ts';
import type { BranchState, MessageFromNew, MessageToNew } from './messages.ts';
import { openPage } from './page.ts';
import { buildDraftPrompt, fitPrompt, readDraft } from './prompt.ts';
import {
  findOpenPullRequests,
  listBranches,
  listReviewers,
  openPullRequest,
  readTemplates,
  requestReviewers,
  type Reviewers,
} from './pullRequest.ts';
import { signIn } from './signIn.ts';

/** A draft needs the gist of the changes, not every detail. */
const maxPromptTokens = 30_000;

/** Opens a tab where a person prepares a pull request for the branch that is checked out. */
export async function prepareNewPullRequest(app: App): Promise<void> {
  const branch = await pickBranch();
  if (!branch) {
    return;
  }
  const accessToken = await signIn(branch.home.origin);
  let surroundings: Surroundings | undefined;
  await withProgress(async (report, _token, signal) => {
    report('Reading your branch…');
    surroundings = await readSurroundings(branch, accessToken, signal);
  });
  const template = surroundings && (await pickTemplate(surroundings.templates));
  if (surroundings && template !== undefined) {
    await openTab(app, branch, surroundings, template);
  }
}

/** What GitHub knows about the place where the branch goes. */
interface Surroundings {
  home: Repository;
  /** The repositories that the pull request can be opened in, the most likely one first. */
  targets: Repository[];
  baseCommit: string;
  templates: { filename: string; body: string }[];
  viewer: string;
  notes: string[];
}

async function readSurroundings(branch: LocalBranch, accessToken: string, signal: AbortSignal): Promise<Surroundings> {
  const home = await readRepository(branch.home, accessToken, signal);
  if (!home.parent && branch.name === home.defaultBranch) {
    throw new Error(`You are on ${branch.name}. Create a branch for your changes first.`);
  }
  // Work in a fork usually goes back into the original.
  const targets = home.parent ? [home.parent, home] : [home];
  const [target] = targets;
  const baseCommit = await branch.findCommit({ repository: target, name: target.defaultBranch });

  const notes: string[] = [];
  const [templates, viewer, existing] = await Promise.all([
    readTemplates(target, accessToken, signal).catch(error => {
      notes.push(`The template for descriptions can’t be read. ${messageOf(error)}`);
      return [];
    }),
    readViewer(home.origin, accessToken, signal),
    findOpenPullRequests(target, accessToken, home.owner, branch.name, signal),
  ]);
  for (const { title, html_url } of existing) {
    notes.push(`This branch already has an open pull request, “${title}”: ${html_url}`);
  }
  return { home, targets, baseCommit, templates, viewer, notes };
}

const body = `
    <main>
      <h1>Open a pull request</h1>
      <p id="from" class="hint"></p>
      <div id="notes"></div>
      <label for="title">Title</label>
      <input type="text" id="title">
      <label for="body">Description</label>
      <textarea id="body"></textarea>
      <button id="draft" class="secondary">Write with Copilot</button>
      <p id="drafted" hidden>Copilot replaced the text. <button id="undo" class="link">Bring the old one back</button></p>
    </main>
    <aside>
      <h2>Your pull request</h2>
      <h3>Into</h3>
      <p><span id="into"></span> <button id="choose-base" class="link">Change</button></p>
      <h3>Reviewers</h3>
      <p><span id="reviewers"></span> <button id="choose-reviewers" class="link">Choose</button></p>
      <label>
        <input type="checkbox" id="is-draft">
        Open as a draft
        <span class="hint">Nobody can merge it until you mark it as ready</span>
      </label>
      <h3 id="count"></h3>
      <ul id="commits"></ul>
      <div id="action">
        <button id="open">Open pull request</button>
        <p class="hint">Pushes your branch, and opens the pull request under your name.</p>
      </div>
      <p id="result" role="status"></p>
    </aside>
`;

async function openTab(app: App, branch: LocalBranch, surroundings: Surroundings, template: string): Promise<void> {
  const { home, targets, viewer, notes } = surroundings;
  let base: RemoteBranch = { repository: targets[0], name: targets[0].defaultBranch };
  let baseCommit = surroundings.baseCommit;
  let reviewers: Reviewers = { reviewers: [], team_reviewers: [] };

  const commits = (await branch.readCommits(baseCommit)).filter(({ isMerge }) => !isMerge);
  const [first] = commits;
  openPage<MessageFromNew, MessageToNew>(app.extensionUri, {
    title: 'Open a pull request',
    script: 'newPullRequest',
    data: {
      from: `From ${branch.name} in ${home.owner}/${home.repo}`,
      // GitHub, too, uses the only commit or the name of the branch when there is nothing better.
      title: commits.length === 1 ? first.subject : titleFrom(branch.name),
      body: template || (commits.length === 1 ? first.body : ''),
      state: await readState(),
    },
    body,

    onMessage: async (message, tellPage) => {
      try {
        if (message.type === 'chooseBase') {
          await chooseBase();
          tellPage({ type: 'state', state: await readState() });
        } else if (message.type === 'chooseReviewers') {
          reviewers = (await pickReviewers(base.repository, viewer, reviewers)) ?? reviewers;
          tellPage({ type: 'state', state: await readState() });
        } else if (message.type === 'draft') {
          const draft = await draftText();
          tellPage(draft ? { type: 'drafted', ...draft } : { type: 'notDrafted' });
        } else if (message.type === 'open') {
          tellPage(await open(message.title, message.body, message.isDraft));
        }
      } catch (error) {
        if (message.type === 'draft') {
          tellPage({ type: 'notDrafted' });
        } else if (message.type === 'open') {
          tellPage({ type: 'notOpened', reason: messageOf(error) });
        }
        app.showError(error);
      }
    },

    // Whoever commits something more wants to see it in the list.
    updates: {
      event: branch.onDidChange,
      onEvent: tellPage => readState().then(state => tellPage({ type: 'state', state }), app.showError),
    },
  });

  async function readState(): Promise<BranchState> {
    const { repository, name } = base;
    const { owner, repo } = repository;
    const commits = (await branch.readCommits(baseCommit)).filter(({ isMerge }) => !isMerge);
    return {
      into: isSameRepository(repository, home) ? name : `${name} in ${owner}/${repo}`,
      reviewers: [...reviewers.reviewers, ...reviewers.team_reviewers.map(slug => `${owner}/${slug}`)],
      commits: commits.map(({ subject }) => subject),
      notes: branch.hasUncommittedChanges()
        ? [...notes, 'Some of your changes aren’t committed yet. They won’t be part of the pull request.']
        : notes,
    };
  }

  async function chooseBase(): Promise<void> {
    const chosen = await pickBase(targets, { repository: home, name: branch.name });
    if (chosen) {
      baseCommit = await branch.findCommit(chosen);
      if (!isSameRepository(chosen.repository, base.repository)) {
        reviewers = { reviewers: [], team_reviewers: [] };
      }
      base = chosen;
    }
  }

  /** Lets Copilot write the title and the description. Returns undefined when the person changes their mind. */
  async function draftText(): Promise<{ title: string; body: string } | undefined> {
    const commits = await readWork();
    const model = await pickModel('Which Copilot model should write the title and the description?');
    if (!model) {
      return undefined;
    }
    let draft: { title: string; body: string } | undefined;
    await withProgress(async (report, token) => {
      report('Reading your changes…');
      const changes = await branch.readChanges(baseCommit);
      const work = { from: branch.name, into: base.name, commits, changes, template };
      const { prompt, tokens } = await fitPrompt(
        maxCharacters => buildDraftPrompt(work, maxCharacters),
        roomIn(model, maxPromptTokens),
        text => model.countTokens(text, token),
      );
      report(`Waiting for Copilot (${model.name})…`);
      app.log.info(`${branch.name}: sending ${tokens} tokens to ${model.name} (${model.id})`);
      const justification = 'It sends your commits and changes to Copilot, to write the text of a pull request.';
      const answer = await askCopilot(model, prompt, justification, token);
      if (!token.isCancellationRequested) {
        draft = readDraft(answer);
      }
    });
    return draft;
  }

  async function open(title: string, body: string, isDraft: boolean): Promise<MessageToNew> {
    await readWork();
    const accessToken = await signIn(home.origin);
    const head = await branch.push();
    const { repository } = base;
    const isElsewhere = !isSameRepository(head, repository);
    const { number, html_url } = await openPullRequest(repository, accessToken, {
      title,
      body,
      head: isElsewhere ? `${head.owner}:${branch.name}` : branch.name,
      ...(isElsewhere && head.owner === repository.owner && { head_repo: head.repo }),
      base: base.name,
      draft: isDraft,
    });
    app.log.info(`Opened ${html_url}`);
    app.refreshList();

    // Whatever happens to the reviewers, the pull request is open now.
    let problem: string | undefined;
    if (reviewers.reviewers.length || reviewers.team_reviewers.length) {
      await requestReviewers({ ...repository, number }, accessToken, reviewers).catch(error => {
        problem = `The reviewers couldn’t be asked. ${messageOf(error)}`;
        app.log.error(problem);
      });
    }
    return { type: 'opened', name: `${repository.owner}/${repository.repo}#${number}`, url: html_url, problem };
  }

  /** Reads the commits, and stops when there are none. Then there is nothing to describe, push or open. */
  async function readWork() {
    const commits = await branch.readCommits(baseCommit);
    if (commits.length === 0) {
      throw new Error(`${branch.name} has no commits that ${base.name} doesn’t have.`);
    }
    return commits.filter(({ isMerge }) => !isMerge);
  }
}

function titleFrom(branch: string): string {
  const words = branch.replace(/[-_]+/g, ' ');
  return words[0].toUpperCase() + words.slice(1);
}

/** Returns the template's text. It is empty without a template, and undefined when the person changes their mind. */
async function pickTemplate(templates: { filename: string; body: string }[]): Promise<string | undefined> {
  if (templates.length < 2) {
    return templates[0]?.body ?? '';
  }
  const items = templates.map(({ filename, body }) => ({ label: filename, body }));
  const item = await vscode.window.showQuickPick(items, { title: 'Which template should the description follow?' });
  return item?.body;
}

/** Lets the person pick the branch that the changes go into. It can't be the one that they come from. */
async function pickBase(repositories: Repository[], from: RemoteBranch): Promise<RemoteBranch | undefined> {
  const load = async (repository: Repository) => {
    const { origin, owner, repo, defaultBranch } = repository;
    const names = await listBranches(repository, await signIn(origin));
    const isFrom = (name: string) => name === from.name && isSameRepository(repository, from.repository);
    const separator = { label: `${owner}/${repo}`, kind: vscode.QuickPickItemKind.Separator, branch: undefined };
    const items = [...new Set([defaultBranch, ...names])]
      .filter(name => !isFrom(name))
      .map(name => ({ label: name, branch: { repository, name } }));
    return [separator, ...items];
  };
  const items = Promise.all(repositories.map(load)).then(lists => lists.flat());
  const item = await vscode.window.showQuickPick(items, { title: 'Which branch should the changes go into?' });
  return item?.branch;
}

async function pickReviewers(
  repository: RepositoryLocation,
  viewer: string,
  current: Reviewers,
): Promise<Reviewers | undefined> {
  const load = async () => {
    const { reviewers, team_reviewers } = await listReviewers(repository, await signIn(repository.origin));
    // Nobody can review their own pull request.
    const people = reviewers.filter(login => login !== viewer);
    return [
      ...people.map(name => ({ label: name, picked: current.reviewers.includes(name), isTeam: false })),
      ...team_reviewers.map(name => {
        return { label: name, description: 'Team', picked: current.team_reviewers.includes(name), isTeam: true };
      }),
    ];
  };
  const title = 'Who should review the pull request?';
  const picked = await vscode.window.showQuickPick(load(), { title, canPickMany: true });
  return (
    picked && {
      reviewers: picked.filter(({ isTeam }) => !isTeam).map(({ label }) => label),
      team_reviewers: picked.filter(({ isTeam }) => isTeam).map(({ label }) => label),
    }
  );
}
