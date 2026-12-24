import * as vscode from 'vscode';
import { askCopilot, pickModel } from './copilot.ts';
import { openDiff, registerDiffEditor } from './diffEditor.ts';
import { readAnswer, type Finding } from './findings.ts';
import { fitPrompt, shorten } from './prompt.ts';
import {
  GitHubError,
  parsePullRequestUrl,
  postReview,
  readPullRequest,
  type PullRequestLocation,
  type ReviewToPost,
} from './pullRequest.ts';
import { showPullRequestList } from './pullRequestList.ts';
import { openReviewTab } from './reviewTab.ts';
import { homeAddress, signIn, UnknownAddressError } from './signIn.ts';

/** Room for all but the largest pull requests. Those would use a lot of anyone's Copilot allowance. */
const maxPromptTokens = 100_000;

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Copilot PR Review', { log: true });
  const refreshList = showPullRequestList(context);
  const register = (command: string, run: (argument: unknown) => Promise<void> | void) =>
    vscode.commands.registerCommand(command, async argument => {
      try {
        await run(argument);
      } catch (error) {
        showError(error);
      }
    });

  context.subscriptions.push(
    log,
    registerDiffEditor(),
    register('copilotPrReview.reviewPullRequest', async argument => {
      // The list passes a URL. VS Code itself passes other things, when somebody uses the button above the list.
      const location = parsePullRequestUrl(typeof argument === 'string' ? argument : ((await askForUrl()) ?? ''));
      if (location) {
        await review(location);
      }
    }),
    register('copilotPrReview.signIn', async () => {
      await signIn(homeAddress());
      refreshList();
    }),
    register('copilotPrReview.refresh', refreshList),
  );

  async function review(location: PullRequestLocation): Promise<void> {
    // Picking a model comes first. It is the chance to turn back before anything uses the Copilot allowance.
    const model = await pickModel();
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
        pullRequest,
        files,
        // Copilot counts some models' tokens only roughly, so this stays well below the limit.
        Math.min(maxPromptTokens, model.maxInputTokens * 0.7),
        text => model.countTokens(text, token),
      );

      report(`Waiting for Copilot (${model.name})…`);
      log.info(`${url}: sending ${tokens} tokens to ${model.name} (${model.id})`);
      const answer = await askCopilot(model, prompt, token);
      if (token.isCancellationRequested) {
        return;
      }
      const { findings, summary, isComplete } = readAnswer(answer, files);
      const unplaced = findings.filter(({ place }) => !place).length;
      log.info(`${url}: ${findings.length} findings, ${unplaced} of them not in the changes`);
      if (isComplete) {
        log.debug(`Copilot’s answer:\n${answer}`);
      } else {
        log.warn(`Copilot’s answer, which can’t be read in full:\n${answer}`);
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
        context.extensionUri,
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
            log.info(`${url}: posted ${comments.length} of ${findings.length} findings`);
            refreshList();
            return posted;
          },
          showError,
        },
      );
    });
  }

  function showError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    // The notification disappears, but this stays, so people can copy it for an administrator.
    log.error(message);
    const help = helpFor(error);
    // Nobody waits for this: the notification can stay open for as long as the person likes.
    void vscode.window
      .showErrorMessage(message, ...(help ? [help.button] : []))
      .then(button => (button ? help?.open() : undefined));
  }
}

async function askForUrl(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: 'Review a Pull Request',
    prompt: 'Paste the URL of a pull request.',
    placeHolder: 'https://github.com/owner/repository/pull/1',
    ignoreFocusOut: true,
    validateInput: text => (!text || parsePullRequestUrl(text) ? undefined : 'This isn’t the URL of a pull request.'),
  });
}

/** Shows a notification with a Cancel button while a task runs. Canceling isn't an error. */
async function withProgress(
  task: (report: (message: string) => void, token: vscode.CancellationToken, signal: AbortSignal) => Promise<void>,
): Promise<void> {
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Copilot PR Review', cancellable: true },
    async (progress, token) => {
      const aborter = new AbortController();
      token.onCancellationRequested(() => aborter.abort());
      try {
        await task(message => progress.report({ message }), token, aborter.signal);
      } catch (error) {
        if (!token.isCancellationRequested) {
          throw error;
        }
      }
    },
  );
}

/** Tells GitHub where the comment on a finding goes. */
function addressOf({ path, place }: Finding): Omit<ReviewToPost['comments'][number], 'body'> {
  const { side, startLine, line } = place!;
  return { path, side, line, ...(startLine < line && { start_side: side, start_line: startLine }) };
}

/** Some errors have a page where the person can solve them. */
function helpFor(error: unknown): { button: string; open: () => Thenable<unknown> } | undefined {
  if (error instanceof UnknownAddressError) {
    return {
      button: 'Open Settings',
      open: () => vscode.commands.executeCommand('workbench.action.openSettings', 'github-enterprise'),
    };
  }
  if (error instanceof GitHubError && error.authorizeUrl) {
    const page = vscode.Uri.parse(error.authorizeUrl);
    return { button: 'Authorize', open: () => vscode.env.openExternal(page) };
  }
  return undefined;
}
