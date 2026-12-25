import * as vscode from 'vscode';
import { findProblems, readActivity, resolveThread, showOpenComment, type Activity } from './activity.ts';
import { withProgress, type App } from './app.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { parsePatch } from './diff.ts';
import { openDiff } from './diffEditor.ts';
import { readAnswer, type Finding } from './findings.ts';
import { readNewChanges } from './followUp.ts';
import { isRaised, type Point } from './history.ts';
import { mergePullRequest } from './merge.ts';
import { buildReviewPrompt, fitPrompt, shorten, type Change } from './prompt.ts';
import { postReview, readPullRequest, type PullRequestLocation, type ReviewToPost } from './pullRequest.ts';
import { openReviewTab } from './reviewTab.ts';
import { signIn } from './signIn.ts';

/** Room for all but the largest pull requests. Those would use a lot of anyone's Copilot allowance. */
const maxPromptTokens = 100_000;

/** Lets Copilot review a pull request, and shows what it found. */
export async function reviewPullRequest(app: App, location: PullRequestLocation): Promise<void> {
  // Picking a model comes first. It is the chance to turn back before anything uses the Copilot allowance.
  const model = await pickModel('Which Copilot model should review the pull request?');
  if (!model) {
    return;
  }
  const accessToken = await signIn(location.origin);
  const { origin, owner, repo, number } = location;
  const url = `${origin}/${owner}/${repo}/pull/${number}`;

  const material = await withProgress(async (report, _token, signal) => {
    report('Reading the pull request…');
    const { pullRequest, files, viewer } = await readPullRequest(location, accessToken, signal);
    const { threads, ownReview } = await readActivity(location, accessToken, signal);
    const versions = ownReview && { base: pullRequest.base.ref, reviewed: ownReview.commit, files };
    const news = versions && (await readNewChanges(location, accessToken, versions, signal));
    return { pullRequest, files, viewer, threads, ownReview, news };
  });
  if (!material) {
    return;
  }
  const { pullRequest, files, viewer, threads, ownReview, news } = material;
  const everything = files.map(file => ({ file, hunks: parsePatch(file.patch ?? '') }));
  const scope = await pickScope(everything, news, ownReview);
  if (!scope) {
    return;
  }

  await withProgress(async (report, token) => {
    report(`Waiting for Copilot (${model.name})…`);
    const { changes, isFollowUp } = scope;
    const comments = threads.map(thread => ({ ...showOpenComment(thread), isResolved: thread.isResolved }));
    const dismissed = app.dismissed.read(url);
    const { prompt, unseen, tokens } = await fitPrompt(
      maxCharacters => buildReviewPrompt(pullRequest, changes, { comments, dismissed, isFollowUp }, maxCharacters),
      roomIn(model, maxPromptTokens),
      text => model.countTokens(text, token),
    );
    app.log.info(`${url}: sending ${tokens} tokens to ${model.name} (${model.id})`);
    const justification = 'It sends the pull request you picked to Copilot, to find problems in it.';
    const answer = await askCopilot(model, prompt, justification, token);
    if (token.isCancellationRequested) {
      return;
    }
    const { findings: allFindings, verdicts, summary, isComplete } = readAnswer(answer, files);
    const unplaced = allFindings.filter(({ place }) => !place).length;
    app.log.info(`${url}: ${allFindings.length} findings, ${unplaced} of them not in the changes`);
    if (isComplete) {
      app.log.debug(`Copilot’s answer:\n${answer}`);
    } else {
      app.log.warn(`Copilot’s answer, which can’t be read in full:\n${answer}`);
    }
    if (!isComplete && allFindings.length === 0) {
      throw new Error('Copilot’s answer can’t be read. You can find it in the Output panel.');
    }

    // Copilot knows what has been said already, but that doesn't always keep it from saying it again.
    const known = [...threads.map(({ path, comments }) => ({ path, text: comments[0].text })), ...dismissed];
    const findings = allFindings.filter(finding => !isRaised(pointOf(finding), known));
    const repeated = allFindings.filter(finding => !findings.includes(finding)).map(({ title }) => `“${title}”`);
    const notes = [];
    if (!isComplete) {
      notes.push('Copilot’s answer broke off or can’t be read in full, so findings may be missing.');
    }
    if (unseen.length) {
      const seen = `${changes.length - unseen.length} of the ${changes.length} changed files`;
      notes.push(`Copilot saw only ${seen}. The rest is binary or too long: ${shorten(unseen, 10)}.`);
    }
    if (ownReview && !news) {
      notes.push('This covers everything again, because GitHub doesn’t have the version anymore that you reviewed last.');
    }
    if (repeated.length) {
      notes.push(`Left out, because somebody has already raised or dismissed much the same: ${repeated.join(', ')}.`);
    }

    const open = threads.map((thread, index) => ({ thread, verdict: verdicts.get(index + 1) })).filter(({ thread }) => !thread.isResolved);
    openReviewTab(
      app.extensionUri,
      {
        name: `${owner}/${repo}#${number}`,
        url,
        title: pullRequest.title,
        author: pullRequest.user.login,
        isOwn: pullRequest.user.login === viewer,
        scope: isFollowUp ? scope.label : '',
        hasHistory: isFollowUp || threads.length > 0 || repeated.length > 0,
        notes,
        findings,
        earlier: open.map(({ thread, verdict }) => ({ ...showOpenComment(thread), verdict, canResolve: thread.canResolve })),
        summary,
      },
      {
        openDiff: ({ path, place }) => {
          const file = files.find(({ filename }) => filename === path);
          return openDiff(location, pullRequest.head.sha, file!, place!);
        },
        post: async ({ decision, body, comments }) => {
          const posted = await postReview(location, await signIn(origin), {
            commit_id: pullRequest.head.sha,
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
        findProblems: async () => findProblems(await readActivity(location, await signIn(origin)), pullRequest.head.sha),
        merge: () => mergePullRequest(app, location),
        showError: app.showError,
      },
    );
  });
}

interface Scope {
  label: string;
  changes: Change[];
  isFollowUp: boolean;
}

/** Decides what Copilot looks at. Whoever has reviewed the pull request before can leave out what they know. */
async function pickScope(
  everything: Change[],
  news: Change[] | undefined,
  ownReview: Activity['ownReview'],
): Promise<Scope | undefined> {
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

function pointOf({ path, title, comment }: Finding): Point {
  return { path, text: `${title}. ${comment}` };
}

/** Tells GitHub where the comment on a finding goes. */
function addressOf({ path, place }: Finding): Omit<ReviewToPost['comments'][number], 'body'> {
  const { side, startLine, line } = place!;
  return { path, side, line, ...(startLine < line && { start_side: side, start_line: startLine }) };
}
