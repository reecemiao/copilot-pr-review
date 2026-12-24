import { withProgress, type App } from './app.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { openDiff } from './diffEditor.ts';
import { readAnswer, type Finding } from './findings.ts';
import { buildReviewPrompt, fitPrompt, shorten } from './prompt.ts';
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

  await withProgress(async (report, token, signal) => {
    report('Reading the pull request…');
    const { pullRequest, files, viewer } = await readPullRequest(location, accessToken, signal);
    const { prompt, unseen, tokens } = await fitPrompt(
      maxCharacters => buildReviewPrompt(pullRequest, files, maxCharacters),
      roomIn(model, maxPromptTokens),
      text => model.countTokens(text, token),
    );

    report(`Waiting for Copilot (${model.name})…`);
    app.log.info(`${url}: sending ${tokens} tokens to ${model.name} (${model.id})`);
    const justification = 'It sends the pull request you picked to Copilot, to find problems in it.';
    const answer = await askCopilot(model, prompt, justification, token);
    if (token.isCancellationRequested) {
      return;
    }
    const { findings, summary, isComplete } = readAnswer(answer, files);
    const unplaced = findings.filter(({ place }) => !place).length;
    app.log.info(`${url}: ${findings.length} findings, ${unplaced} of them not in the changes`);
    if (isComplete) {
      app.log.debug(`Copilot’s answer:\n${answer}`);
    } else {
      app.log.warn(`Copilot’s answer, which can’t be read in full:\n${answer}`);
    }
    if (!isComplete && findings.length === 0) {
      throw new Error('Copilot’s answer can’t be read. You can find it in the Output panel.');
    }

    const notes = [];
    if (!isComplete) {
      notes.push('Copilot’s answer broke off or can’t be read in full, so findings may be missing.');
    }
    if (unseen.length) {
      const seen = `${files.length - unseen.length} of the ${files.length} changed files`;
      notes.push(`Copilot saw only ${seen}. The rest is binary or too long: ${shorten(unseen, 10)}.`);
    }
    openReviewTab(
      app.extensionUri,
      {
        name: `${owner}/${repo}#${number}`,
        url,
        title: pullRequest.title,
        author: pullRequest.user.login,
        isOwn: pullRequest.user.login === viewer,
        notes,
        findings,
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
          app.refreshList();
          return posted;
        },
        showError: app.showError,
      },
    );
  });
}

/** Tells GitHub where the comment on a finding goes. */
function addressOf({ path, place }: Finding): Omit<ReviewToPost['comments'][number], 'body'> {
  const { side, startLine, line } = place!;
  return { path, side, line, ...(startLine < line && { start_side: side, start_line: startLine }) };
}
