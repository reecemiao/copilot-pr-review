import * as vscode from 'vscode';
import type { Dismissed } from './history.ts';

/** What all commands of this extension share. */
export interface App {
  extensionUri: vscode.Uri;
  log: vscode.LogOutputChannel;
  showError: (error: unknown) => void;
  /** Loads the list in the sidebar again. */
  refreshList: () => void;
  dismissed: Dismissed;
}

/** Shows a notification with a Cancel button while a task runs. Canceling isn't an error, but there is no result then. */
export async function withProgress<Result>(
  task: (report: (message: string) => void, token: vscode.CancellationToken, signal: AbortSignal) => Promise<Result>,
): Promise<Result | undefined> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Copilot PR Review', cancellable: true },
    async (progress, token) => {
      const aborter = new AbortController();
      token.onCancellationRequested(() => aborter.abort());
      try {
        return await task(message => progress.report({ message }), token, aborter.signal);
      } catch (error) {
        if (!token.isCancellationRequested) {
          throw error;
        }
        return undefined;
      }
    },
  );
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
