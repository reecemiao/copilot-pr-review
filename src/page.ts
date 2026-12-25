import * as vscode from 'vscode';

interface PageOptions<MessageFromPage, MessageToPage> {
  title: string;
  /** The script in the webview folder, without its extension. */
  script: string;
  /** What the script gets to see. */
  data: unknown;
  body: string;
  /** Whether the page shows Markdown and charts, the way the docs website does. */
  showsMarkdown?: boolean;
  onMessage: (message: MessageFromPage, tellPage: (message: MessageToPage) => void) => Promise<void>;
  /** Something that the page has to know about, for as long as it is open. */
  updates?: { event: vscode.Event<void>; onEvent: (tellPage: (message: MessageToPage) => void) => Promise<void> };
}

/** Opens a tab with a page of this extension. */
export function openPage<MessageFromPage, MessageToPage>(
  extension: vscode.Uri,
  { title, script, data, body, showsMarkdown, onMessage, updates }: PageOptions<MessageFromPage, MessageToPage>,
): void {
  const styles = vscode.Uri.joinPath(extension, 'webview');
  const scripts = vscode.Uri.joinPath(extension, 'dist', 'webview');
  const site = vscode.Uri.joinPath(extension, 'dist', 'site');
  const panel = vscode.window.createWebviewPanel(`copilotPrReview.${script}`, title, vscode.ViewColumn.Active, {
    enableScripts: true,
    enableFindWidget: true,
    localResourceRoots: [styles, scripts, ...(showsMarkdown ? [site] : [])],
    // People go back and forth between this tab and others. That must not cost them what they wrote.
    retainContextWhenHidden: true,
  });
  let isClosed = false;
  const tellPage = (message: MessageToPage) => {
    if (!isClosed) {
      void panel.webview.postMessage(message);
    }
  };
  panel.webview.onDidReceiveMessage(message => onMessage(message, tellPage));
  const listener = updates?.event(() => updates.onEvent(tellPage));
  panel.onDidDispose(() => {
    isClosed = true;
    listener?.dispose();
  });

  const { cspSource } = panel.webview;
  // Charts bring their own styles along.
  const styleSource = showsMarkdown ? `${cspSource} 'unsafe-inline'` : cspSource;
  // Inside a script element, only "<" could end the data early.
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  const addressOf = (folder: vscode.Uri, file: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(folder, file));
  panel.webview.html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${styleSource}; script-src ${cspSource};">
    <link rel="stylesheet" href="${addressOf(styles, 'page.css')}">
    <script type="application/json" id="data">${json}</script>
    <script type="module" src="${addressOf(scripts, `${script}.js`)}"></script>
  </head>
  <body>${body}</body>
</html>`;
}
