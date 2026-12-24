import * as vscode from 'vscode';
import { messageOf, type App } from './app.ts';
import { registerDiffEditor } from './diffEditor.ts';
import { prepareNewPullRequest } from './newPullRequest.ts';
import { GitHubError, parsePullRequestUrl } from './pullRequest.ts';
import { showPullRequestList } from './pullRequestList.ts';
import { reviewPullRequest } from './review.ts';
import { homeAddress, signIn, UnknownAddressError } from './signIn.ts';

export function activate(context: vscode.ExtensionContext): void {
  const { extensionUri } = context;
  const log = vscode.window.createOutputChannel('Copilot PR Review', { log: true });
  const refreshList = showPullRequestList(context);
  const app: App = { extensionUri, log, showError, refreshList };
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
        await reviewPullRequest(app, location);
      }
    }),
    register('copilotPrReview.openPullRequest', () => prepareNewPullRequest(app)),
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

async function askForUrl(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: 'Review a Pull Request',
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
