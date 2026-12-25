import * as vscode from 'vscode';
import { findProblems, readActivity, type MergeWay } from './activity.ts';
import { withProgress, type App } from './app.ts';
import { repositoryUrl, send } from './gitHub.ts';
import type { PullRequestLocation } from './pullRequest.ts';
import { signIn } from './signIn.ts';

/** GitHub's own names for the ways to merge, and what they do. */
const ways: Record<MergeWay, { label: string; detail: string }> = {
  merge: { label: 'Create a merge commit', detail: 'Keeps all commits, and adds one that brings them together.' },
  squash: { label: 'Squash and merge', detail: 'Turns all commits into one.' },
  rebase: { label: 'Rebase and merge', detail: 'Puts the commits on top of the others, one by one.' },
};

/** Merges a pull request, after the person has seen what speaks against it. */
export async function mergePullRequest(app: App, location: PullRequestLocation): Promise<void> {
  const { origin, owner, repo, number } = location;
  const name = `${owner}/${repo}#${number}`;
  const accessToken = await signIn(origin);
  const activity = await withProgress((report, _token, signal) => {
    report('Looking for open problems…');
    return readActivity(location, accessToken, signal);
  });
  if (!activity) {
    return;
  }
  const { title, state, base, head, ownReview, decision, mergeWays } = activity;
  if (state !== 'OPEN') {
    throw new Error(`${name} is ${state === 'MERGED' ? 'merged' : 'closed'} already.`);
  }

  const items = mergeWays.map(way => ({ ...ways[way], way }));
  const item =
    items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { title: `How should ${name} be merged?` });
  if (!item) {
    return;
  }
  const problems = [
    ...findProblems(activity, ownReview?.commit),
    ...(decision === 'CHANGES_REQUESTED' ? ['Somebody has requested changes.'] : []),
    ...(decision === 'REVIEW_REQUIRED' ? ['An approval is missing.'] : []),
  ];
  const question = `Merge “${title}” into ${base}?`;
  const detail = [...problems, ...(problems.length ? [''] : []), `${item.label}: ${item.detail}`].join('\n');
  const button = problems.length ? 'Merge Anyway' : 'Merge';
  if ((await vscode.window.showWarningMessage(question, { modal: true, detail }, button)) !== button) {
    return;
  }
  // If somebody has pushed since, the person hasn't confirmed that, so GitHub turns it down.
  const body = JSON.stringify({ merge_method: item.way, sha: head });
  await send(`${repositoryUrl(location)}/pulls/${number}/merge`, accessToken, { method: 'PUT', body });
  app.log.info(`Merged ${name}`);
  app.refreshList();
  void vscode.window.showInformationMessage(`${name} is merged.`);
}
