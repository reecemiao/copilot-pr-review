import * as vscode from 'vscode';
import type { Finding } from './findings.ts';
import type { Choice, MessageFromPage, MessageToPage, Review } from './messages.ts';

interface Actions {
  openDiff: (finding: Finding) => Promise<void>;
  /** Returns the page where GitHub shows the posted review. */
  post: (choice: Choice) => Promise<string>;
  showError: (error: unknown) => void;
}

/** Opens a tab with Copilot's findings, where the person decides what gets posted. */
export function openReviewTab(extension: vscode.Uri, review: Review, actions: Actions): void {
  const styles = vscode.Uri.joinPath(extension, 'webview');
  const scripts = vscode.Uri.joinPath(extension, 'dist', 'webview');
  const panel = vscode.window.createWebviewPanel(
    'copilotPrReview.review',
    `Review ${review.name}`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      enableFindWidget: true,
      localResourceRoots: [styles, scripts],
      // People go back and forth between this tab and the diffs. That must not cost them what they wrote.
      retainContextWhenHidden: true,
    },
  );
  let isClosed = false;
  panel.onDidDispose(() => (isClosed = true));
  const tellPage = (message: MessageToPage) => {
    if (!isClosed) {
      void panel.webview.postMessage(message);
    }
  };

  panel.webview.onDidReceiveMessage(async (message: MessageFromPage) => {
    try {
      if (message.type === 'openDiff') {
        await actions.openDiff(review.findings[message.finding]);
      } else if (message.type === 'post') {
        tellPage({ type: 'posted', url: await actions.post(message.choice) });
      }
    } catch (error) {
      if (message.type === 'post') {
        tellPage({ type: 'notPosted', reason: error instanceof Error ? error.message : String(error) });
      }
      actions.showError(error);
    }
  });

  panel.webview.html = page(review, {
    source: panel.webview.cspSource,
    style: panel.webview.asWebviewUri(vscode.Uri.joinPath(styles, 'review.css')),
    script: panel.webview.asWebviewUri(vscode.Uri.joinPath(scripts, 'review.js')),
  });
}

function page(review: Review, { source, style, script }: { source: string; style: vscode.Uri; script: vscode.Uri }): string {
  // Inside a script element, only "<" could end the data early.
  const data = JSON.stringify(review).replaceAll('<', '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${source}; script-src ${source};">
    <link rel="stylesheet" href="${style}">
    <script type="application/json" id="review">${data}</script>
    <script type="module" src="${script}"></script>
  </head>
  <body>
    <main></main>
    <aside>
      <h2>Your review</h2>
      <fieldset>
        <legend>Decision</legend>
        <label>
          <input type="radio" name="decision" value="COMMENT" checked>
          Comment
          <span class="hint">Give feedback without a verdict</span>
        </label>
        <label>
          <input type="radio" name="decision" value="APPROVE">
          Approve
          <span class="hint">Ready to merge</span>
        </label>
        <label>
          <input type="radio" name="decision" value="REQUEST_CHANGES">
          Request changes
          <span class="hint">Must be fixed before merging</span>
        </label>
        <p id="own" class="hint" hidden>GitHub lets nobody approve or turn down their own pull request.</p>
      </fieldset>
      <label for="overall">Overall comment</label>
      <textarea id="overall"></textarea>
      <button id="insert-summary" class="link">Insert Copilot’s summary</button>
      <h3 id="count"></h3>
      <ul id="selected"></ul>
      <button id="post">Post review</button>
      <p id="result" role="status"></p>
    </aside>
  </body>
</html>`;
}
