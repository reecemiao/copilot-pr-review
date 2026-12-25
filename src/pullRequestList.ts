import * as vscode from 'vscode';
import { findPullRequests, parsePullRequestUrl, type FoundPullRequest } from './pullRequest.ts';
import { findSignIn, homeAddress } from './signIn.ts';

export interface Item extends vscode.TreeItem {
  children?: Item[];
  /** The address of a pull request. */
  url?: string;
}

/** The command is what a click on a pull request does. */
const groups = [
  { label: 'Waiting for your review', filter: 'review-requested:@me', command: 'copilotPrReview.reviewPullRequest' },
  { label: 'Created by you', filter: 'author:@me', command: 'copilotPrReview.answerComments' },
];

/** Shows a person's pull requests in the sidebar. Returns a function that loads them again. */
export function showPullRequestList(context: vscode.ExtensionContext): () => void {
  const changed = new vscode.EventEmitter<void>();
  const refresh = () => changed.fire();
  const view = vscode.window.createTreeView<Item>('copilotPrReview.pullRequests', {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: item => item,
      getChildren: item => (item ? item.children : load()),
    },
  });
  context.subscriptions.push(
    changed,
    view,
    vscode.authentication.onDidChangeSessions(refresh),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('github-enterprise')) {
        refresh();
      }
    }),
  );
  return refresh;

  async function load(): Promise<Item[]> {
    view.message = undefined;
    try {
      const origin = homeAddress();
      const accessToken = await findSignIn(origin);
      if (!accessToken) {
        // While the list is empty, VS Code shows the text with the sign-in button from package.json.
        return [];
      }
      const results = await Promise.all(groups.map(({ filter }) => findPullRequests(origin, accessToken, filter)));
      if (results.some(({ isIncomplete }) => isIncomplete)) {
        view.message =
          'Some are missing, because your sign-in isn’t authorized for every organization with single sign-on. To fix that, review one of the missing pull requests by its URL.';
      }
      return results.map(({ pullRequests, total }, index) => ({
        label: groups[index].label,
        description: total > pullRequests.length ? `${pullRequests.length} of ${total}` : `${total}`,
        collapsibleState: vscode.TreeItemCollapsibleState[total ? 'Expanded' : 'None'],
        children: pullRequests.map(pullRequest => showPullRequest(pullRequest, groups[index].command)),
      }));
    } catch (error) {
      view.message = error instanceof Error ? error.message : String(error);
      return [];
    }
  }
}

function showPullRequest({ title, html_url, draft, user }: FoundPullRequest, command: string): Item {
  const { owner, repo, number } = parsePullRequestUrl(html_url)!;
  return {
    label: title,
    description: `${repo}#${number}`,
    tooltip: `${title}\n${owner}/${repo}#${number} by ${user?.login ?? 'a deleted account'}`,
    iconPath: new vscode.ThemeIcon(draft ? 'git-pull-request-draft' : 'git-pull-request'),
    command: { command, title: 'Open', arguments: [html_url] },
    url: html_url,
    contextValue: 'pullRequest',
  };
}
