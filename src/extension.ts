import * as vscode from 'vscode';
import { askCopilot, pickModel } from './copilot.ts';
import { buildPrompt, cutToFit } from './prompt.ts';
import { GitHubError, parsePullRequestUrl, readPullRequest } from './pullRequest.ts';
import { signIn, UnknownAddressError } from './signIn.ts';

/** Room for most pull requests, without using much of anyone's Copilot allowance. */
const maxPromptTokens = 30_000;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Copilot PR Review', 'markdown');
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand('copilotPrReview.askAboutPullRequest', () =>
      askAboutPullRequest(output).catch(error => showError(error, output)),
    ),
  );
}

async function askAboutPullRequest(output: vscode.OutputChannel): Promise<void> {
  const url = await vscode.window.showInputBox({
    title: 'Ask Copilot About a Pull Request',
    prompt: 'Paste the URL of a pull request.',
    placeHolder: 'https://github.com/owner/repository/pull/1',
    ignoreFocusOut: true,
    validateInput: text => (!text || parsePullRequestUrl(text) ? undefined : 'This isn’t the URL of a pull request.'),
  });
  const location = parsePullRequestUrl(url ?? '');
  if (!location) {
    return;
  }
  output.clear();

  // Copilot comes first, so that a problem with GitHub can't hide whether Copilot is available.
  const model = await pickModel();
  if (!model) {
    return;
  }
  const accessToken = await signIn(location.origin);

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Copilot PR Review', cancellable: true },
    async (progress, token) => {
      const aborter = new AbortController();
      token.onCancellationRequested(() => aborter.abort());
      try {
        progress.report({ message: 'Reading the pull request…' });
        const { pullRequest, files } = await readPullRequest(location, accessToken, aborter.signal);
        const { prompt, tokens, isCut } = await cutToFit(
          buildPrompt(pullRequest, files),
          Math.min(maxPromptTokens, model.maxInputTokens / 2),
          text => model.countTokens(text, token),
        );

        output.show(true);
        output.appendLine(`# ${pullRequest.title}\n`);
        output.appendLine(`- Pull request: ${url}`);
        output.appendLine(`- Changed files: ${files.length}`);
        output.appendLine(`- Model: ${model.name} (${model.id})`);
        output.appendLine(`- Sent to Copilot: ${tokens} tokens${isCut ? ', without the last part of the changes' : ''}`);
        output.appendLine(`- VS Code: ${vscode.version}\n`);

        progress.report({ message: `Waiting for ${model.name}…` });
        await askCopilot(model, prompt, token, text => output.append(text));
        if (!token.isCancellationRequested) {
          output.appendLine('\n\nResult: Copilot answered this extension.');
        }
      } catch (error) {
        if (!token.isCancellationRequested) {
          throw error;
        }
      }
    },
  );
}

function showError(error: unknown, output: vscode.OutputChannel): void {
  const message = error instanceof Error ? error.message : String(error);
  // The notification disappears, but this stays, so people can copy it for an administrator.
  output.appendLine(`\nResult: ${message}`);
  output.show(true);

  const help = helpFor(error);
  // Nobody waits for this: the notification can stay open for as long as the person likes.
  void vscode.window
    .showErrorMessage(message, ...(help ? [help.button] : []))
    .then(button => (button ? help?.open() : undefined));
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
