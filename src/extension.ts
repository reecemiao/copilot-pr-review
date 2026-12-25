import * as vscode from 'vscode';
import { answerComments } from './answerComments.ts';
import { messageOf, type App } from './app.ts';
import { registerDiffEditor } from './diffEditor.ts';
import { checkDocsOf } from './docsCheck.ts';
import { openDocsWebsite } from './docsWebsite.ts';
import { writeFirstDocs } from './firstDocs.ts';
import { GitHubError } from './gitHub.ts';
import { openDismissed } from './history.ts';
import { mergePullRequest } from './merge.ts';
import { writeNews } from './news.ts';
import { prepareNewPullRequest } from './newPullRequest.ts';
import { parsePullRequestUrl, type PullRequestLocation } from './pullRequest.ts';
import { showPullRequestList, type Item } from './pullRequestList.ts';
import { reviewPullRequest } from './review.ts';
import { homeAddress, signIn, UnknownAddressError } from './signIn.ts';

export function activate(context: vscode.ExtensionContext): void {
  const { extensionUri, globalState } = context;
  const log = vscode.window.createOutputChannel('Copilot PR Review', { log: true });
  const refreshList = showPullRequestList(context);
  const app: App = { extensionUri, log, showError, refreshList, dismissed: openDismissed(globalState) };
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
      const location = await findPullRequest(argument, 'Review a Pull Request');
      if (location) {
        await reviewPullRequest(app, location);
      }
    }),
    register('copilotPrReview.answerComments', async argument => {
      const location = await findPullRequest(argument, 'Answer the Comments on a Pull Request');
      if (location) {
        await answerComments(app, location);
      }
    }),
    register('copilotPrReview.mergePullRequest', async argument => {
      const location = await findPullRequest(argument, 'Merge a Pull Request');
      if (location) {
        await mergePullRequest(app, location);
      }
    }),
    register('copilotPrReview.checkDocs', async argument => {
      const location = await findPullRequest(argument, 'Check the Docs of a Pull Request');
      if (location) {
        await checkDocsOf(app, location);
      }
    }),
    register('copilotPrReview.openPullRequest', () => prepareNewPullRequest(app)),
    register('copilotPrReview.openDocsWebsite', () => openDocsWebsite(app)),
    register('copilotPrReview.writeFirstDocs', () => writeFirstDocs(app, false)),
    register('copilotPrReview.writeNews', () => writeNews(app)),
    register('copilotPrReview.signIn', async () => {
      await signIn(homeAddress());
      refreshList();
    }),
    register('copilotPrReview.refresh', refreshList),
  );

  function showError(error: unknown): void {
    const message = messageOf(error);
    // The notification disappears, but this stays, so people can copy it for an administrator.
    log.error(message);
    const help = helpFor(error);
    // Nobody waits for this: the notification can stay open for as long as the person likes.
    void vscode.window
      .showErrorMessage(message, ...(help ? [help.button] : []))
      .then(button => (button ? help?.open() : undefined));
  }
}

/** Finds out which pull request a command is for. Without one from the list, the person has to paste a URL. */
async function findPullRequest(argument: unknown, title: string): Promise<PullRequestLocation | undefined> {
  // A click on the list passes a URL, and a button on it passes the whole item. The buttons above the list pass
  // something else.
  const url = typeof argument === 'string' ? argument : (argument as Item | undefined)?.url;
  return parsePullRequestUrl(url ?? (await askForUrl(title)) ?? '');
}

async function askForUrl(title: string): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title,
    prompt: 'Paste the URL of a pull request.',
    placeHolder: 'https://github.com/owner/repository/pull/1',
    ignoreFocusOut: true,
    validateInput: text => (!text || parsePullRequestUrl(text) ? undefined : 'This isn’t the URL of a pull request.'),
  });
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
