import * as vscode from 'vscode';
import { findProblems, readActivity, resolveThread, showOpenComment } from './activity.ts';
import { withProgress, type App } from './app.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { parsePatch } from './diff.ts';
import { openDiff } from './diffEditor.ts';
import { readAnswer, type Answer, type Finding } from './findings.ts';
import { readNewChanges } from './followUp.ts';
import { isRaised, type Point } from './history.ts';
import { offerLookUps, readCode } from './lookUps.ts';
import { mergePullRequest } from './merge.ts';
import { buildReviewPrompt, fitPrompt, shorten, type Change } from './prompt.ts';
import { postReview, readPullRequest, type PullRequestLocation, type ReviewToPost } from './pullRequest.ts';
import { openReviewTab } from './reviewTab.ts';
import { readRules, rulesPath, saveRule } from './rules.ts';
import { signIn } from './signIn.ts';

/** Room for all but the largest pull requests. Those would use a lot of anyone's Copilot allowance. */
const maxTokens = 125_000;
/** The part of it that is for the code that Copilot looks up. The rest is for the changes. */
const shareForLookUps = 0.2;

/** Lets Copilot review a pull request, and shows what it found. */
export async function reviewPullRequest(app: App, location: PullRequestLocation): Promise<void> {
  // Picking a model comes first. It is the chance to turn back before anything uses the Copilot allowance.
  const model = await pickModel('Which Copilot model should review the pull request?');
  if (!model) {
    return;
  }
  const accessToken = await signIn(location.origin);
  const material = await withProgress((report, _token, signal) => {
    report('Reading the pull request…');
    return readMaterial(location, accessToken, signal);
  });
  const scope = material && (await pickScope(material));
  const result = scope && (await askForReview(app, location, accessToken, model, material, scope));
  if (result) {
    showReview(app, location, material, scope, result);
  }
}

type Material = Awaited<ReturnType<typeof readMaterial>>;

/** Reads everything that Copilot needs from the start. */
async function readMaterial(location: PullRequestLocation, accessToken: string, signal: AbortSignal) {
  const { pullRequest, files, viewer } = await readPullRequest(location, accessToken, signal);
  const { threads, ownReview } = await readActivity(location, accessToken, signal);
  const versions = ownReview && { base: pullRequest.base.ref, reviewed: ownReview.commit, files };
  const news = versions && (await readNewChanges(location, accessToken, versions, signal));
  const rules = await readRules(location, accessToken);
  return { pullRequest, files, viewer, threads, ownReview, news, rules };
}

interface Scope {
  label: string;
  changes: Change[];
  isFollowUp: boolean;
}

/** Decides what Copilot looks at. Whoever has reviewed the pull request before can leave out what they know. */
async function pickScope({ files, news, ownReview }: Material): Promise<Scope | undefined> {
  const everything = files.map(file => ({ file, hunks: parsePatch(file.patch ?? '') }));
  const all = { label: 'Everything', changes: everything, isFollowUp: false };
  if (!ownReview || !news) {
    return all;
  }
  const last = `your review on ${new Date(ownReview.date).toLocaleDateString('en', { day: 'numeric', month: 'long' })}`;
  if (news.length === 0) {
    const title = `Nothing is new since ${last}`;
    return vscode.window.showQuickPick([{ ...all, label: 'Look at everything again' }], { title });
  }
  const items = [{ label: `What is new since ${last}`, changes: news, isFollowUp: true }, all];
  return vscode.window.showQuickPick(items, { title: 'What should Copilot look at?' });
}

interface Result extends Answer {
  /** Whether Copilot has repeated something that is known already. */
  hasRepeated: boolean;
  notes: string[];
}

/** Lets Copilot look at the changes. Returns undefined when the person cancels. */
async function askForReview(
  app: App,
  location: PullRequestLocation,
  accessToken: string,
  model: vscode.LanguageModelChat,
  { pullRequest, files, threads, ownReview, news, rules }: Material,
  { changes, isFollowUp }: Scope,
): Promise<Result | undefined> {
  const url = urlOf(location);
  return withProgress(async (report, token, signal) => {
    report(`Waiting for Copilot (${model.name})…`);
    const comments = threads.map(thread => ({ ...showOpenComment(thread), isResolved: thread.isResolved }));
    const dismissed = app.dismissed.read(url);
    const room = roomIn(model, maxTokens);
    const { prompt, unseen, tokens } = await fitPrompt(
      maxCharacters => buildReviewPrompt(pullRequest, changes, { comments, dismissed, rules, isFollowUp }, maxCharacters),
      room * (1 - shareForLookUps),
      text => model.countTokens(text, token),
    );
    app.log.info(`${url}: sending ${tokens} tokens to ${model.name} (${model.id})`);
    const lookUps = offerLookUps(
      () => readCode(location, accessToken, pullRequest.head.sha, AbortSignal.any([signal, AbortSignal.timeout(60_000)])),
      // Code has about three characters per token.
      room * shareForLookUps * 3,
      what => {
        report(`Copilot looks up ${what}…`);
        app.log.info(`${url}: Copilot looks up ${what}`);
      },
    );
    const justification = 'It sends the pull request you picked to Copilot, and the code that Copilot looks up, to find problems in it.';
    const text = await askCopilot(model, prompt, justification, token, lookUps.tools);
    if (token.isCancellationRequested) {
      return undefined;
    }
    const answer = readAnswer(text, files, path => lookUps.code.get(path)?.toString());
    const { findings: all, isComplete } = answer;
    app.log.info(`${url}: ${all.length} findings, ${all.filter(({ place }) => !place).length} of them not in the changes`);
    if (isComplete) {
      app.log.debug(`Copilot’s answer:\n${text}`);
    } else {
      app.log.warn(`Copilot’s answer, which can’t be read in full:\n${text}`);
    }
    if (!isComplete && all.length === 0) {
      throw new Error('Copilot’s answer can’t be read. You can find it in the Output panel.');
    }

    // Copilot knows what has been said already, but that doesn't always keep it from saying it again.
    const known = [...threads.map(({ path, comments }) => ({ path, text: comments[0].text })), ...dismissed];
    const findings = all.filter(finding => !isRaised(pointOf(finding), known));
    const repeated = all.filter(finding => !findings.includes(finding)).map(({ title }) => `“${title}”`);
    const notes = [];
    if (!isComplete) {
      notes.push('Copilot’s answer broke off or can’t be read in full, so findings may be missing.');
    }
    if (unseen.length) {
      const seen = `${changes.length - unseen.length} of the ${changes.length} changed files`;
      notes.push(`Copilot saw only ${seen}. The rest is binary or too long: ${shorten(unseen, 10)}.`);
    }
    if (lookUps.problem) {
      notes.push(`Copilot couldn’t look beyond the changes, because the code can’t be read: ${lookUps.problem}`);
    }
    if (ownReview && !news) {
      notes.push('This covers everything again, because GitHub doesn’t have the version anymore that you reviewed last.');
    }
    if (repeated.length) {
      notes.push(`Left out, because somebody has already raised or dismissed much the same: ${repeated.join(', ')}.`);
    }
    return { ...answer, findings, hasRepeated: repeated.length > 0, notes };
  });
}

/** Opens the tab, where the person decides what happens with the findings. */
function showReview(
  app: App,
  location: PullRequestLocation,
  { pullRequest, files, viewer, threads, rules }: Material,
  { label, changes, isFollowUp }: Scope,
  { guide, findings, verdicts, summary, hasRepeated, notes }: Result,
): void {
  const { origin, owner, repo, number } = location;
  const url = urlOf(location);
  const { sha } = pullRequest.head;
  const findFile = (path: string) => files.find(({ filename }) => filename === path)!;
  const open = threads.map((thread, index) => ({ thread, verdict: verdicts.get(index + 1) })).filter(({ thread }) => !thread.isResolved);
  const inGuide = guide.steps.flatMap(step => step.files);
  const rest = changes.map(({ file }) => file.filename).filter(name => !inGuide.includes(name));
  openReviewTab(
    app.extensionUri,
    {
      name: `${owner}/${repo}#${number}`,
      url,
      title: pullRequest.title,
      author: pullRequest.user.login,
      isOwn: pullRequest.user.login === viewer,
      scope: isFollowUp ? label : '',
      hasHistory: isFollowUp || threads.length > 0 || hasRepeated,
      notes,
      ...(rules.trim() && { rulesUrl: `${origin}/${owner}/${repo}/blob/HEAD/${rulesPath}` }),
      ...(inGuide.length && { guide: { ...guide, rest: shorten(rest, 10) } }),
      findings,
      earlier: open.map(({ thread, verdict }) => ({ ...showOpenComment(thread), verdict, canResolve: thread.canResolve })),
      summary,
    },
    {
      openDiff: ({ path, place }) => openDiff(location, sha, findFile(path), place),
      openFile: path => openDiff(location, sha, findFile(path)),
      saveRule: async (finding, rule) => {
        const reason = `For “${finding.title}” in ${finding.path}, which Copilot reported on ${url}.`;
        const saved = await saveRule(location, await signIn(origin), rule, reason);
        app.log.info(`${url}: saved a review rule in ${saved.url}`);
        app.dismissed.add(url, [pointOf(finding)]);
        app.refreshList();
        return { name: `${owner}/${repo}#${saved.number}`, url: saved.url };
      },
      post: async ({ decision, body, comments }) => {
        const posted = await postReview(location, await signIn(origin), {
          commit_id: sha,
          event: decision,
          body,
          comments: comments.map(({ finding, body }) => ({ ...addressOf(findings[finding]), body })),
        });
        app.log.info(`${url}: posted ${comments.length} of ${findings.length} findings`);
        // From now on, GitHub has the comments. What the person didn't want to post is only known here.
        const isPosted = (index: number) => comments.some(({ finding }) => finding === index);
        app.dismissed.add(url, findings.filter((_, index) => !isPosted(index)).map(pointOf));
        app.refreshList();
        return posted;
      },
      resolve: async comment => resolveThread(origin, await signIn(origin), open[comment].thread.id),
      findProblems: async () => findProblems(await readActivity(location, await signIn(origin)), sha),
      merge: () => mergePullRequest(app, location),
      showError: app.showError,
    },
  );
}

function urlOf({ origin, owner, repo, number }: PullRequestLocation): string {
  return `${origin}/${owner}/${repo}/pull/${number}`;
}

function pointOf({ path, title, comment }: Finding): Point {
  return { path, text: `${title}. ${comment}` };
}

/** Tells GitHub where the comment on a finding goes. */
function addressOf({ path, place }: Finding): Omit<ReviewToPost['comments'][number], 'body'> {
  const { side, startLine, line } = place!;
  return { path, side, line, ...(startLine < line && { start_side: side, start_line: startLine }) };
}
