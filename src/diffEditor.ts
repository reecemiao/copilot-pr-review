import { basename } from 'node:path/posix';
import * as vscode from 'vscode';
import { parsePatch, undoPatch, type Place } from './diff.ts';
import { readFile } from './gitHub.ts';
import type { ChangedFile, PullRequestLocation } from './pullRequest.ts';
import { signIn } from './signIn.ts';

const scheme = 'copilot-pr-review';

/** The files that people opened, before and after the change. They exist only here, not on the computer's disk. */
const contents = new Map<string, string>();

export function registerDiffEditor(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(scheme, {
    provideTextDocumentContent: uri => contents.get(uri.toString()),
  });
}

/** Shows a changed file in VS Code's own diff editor, at the lines of a finding or at the first change. */
export async function openDiff(
  location: PullRequestLocation,
  commit: string,
  { filename, status, patch = '' }: ChangedFile,
  place?: Place,
): Promise<void> {
  const { origin, owner, repo, number } = location;
  const path = `/${owner}/${repo}/${number}/${commit}/${filename}`;
  const before = vscode.Uri.from({ scheme, path, query: 'before' });
  const after = vscode.Uri.from({ scheme, path, query: 'after' });
  if (!contents.has(after.toString())) {
    const content = status === 'removed' ? '' : await readFile(location, await signIn(origin), filename, commit);
    contents.set(after.toString(), content);
    // GitHub doesn't say which commit the changes start from, but the changes themselves lead back to it.
    contents.set(before.toString(), undoPatch(content, parsePatch(patch)));
  }

  const title = `${basename(filename)} (${repo}#${number})`;
  const options: vscode.TextDocumentShowOptions = place ? { selection: linesOf(place) } : {};
  await vscode.commands.executeCommand('vscode.diff', before, after, title, options);
}

/** Finds the lines of a finding in the new version. Lines that are gone have no place there, but their neighbors do. */
function linesOf({ side, startLine, line, snippet }: Place): vscode.Range {
  const neighbor = snippet.find(({ newLine }) => newLine)?.newLine ?? 1;
  const [first, last] = side === 'RIGHT' ? [startLine, line] : [neighbor, neighbor];
  return new vscode.Range(first - 1, 0, last, 0);
}
