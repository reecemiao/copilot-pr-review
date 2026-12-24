import * as vscode from 'vscode';

/** What all commands of this extension share. */
export interface App {
  extensionUri: vscode.Uri;
  log: vscode.LogOutputChannel;
  showError: (error: unknown) => void;
  /** Loads the list in the sidebar again. */
  refreshList: () => void;
}

/** Shows a notification with a Cancel button while a task runs. Canceling isn't an error. */
export async function withProgress(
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

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
