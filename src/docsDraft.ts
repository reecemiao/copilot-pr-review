import { messageOf, type App } from './app.ts';
import type { DocsDraft, MessageFromDocsDraft, MessageToDocsDraft } from './messages.ts';
import { openPage } from './page.ts';

const body = `
    <main></main>
    <aside>
      <h2>Your pull request</h2>
      <h3 id="count"></h3>
      <label for="title">Title</label>
      <input type="text" id="title">
      <label for="description">Description</label>
      <textarea id="description"></textarea>
      <label for="branch">New branch</label>
      <input type="text" id="branch">
      <label id="website">
        <input type="checkbox" id="has-website">
        Add the files for a docs website
        <span class="hint">With them, GitHub Pages can publish the docs folder</span>
      </label>
      <div id="action">
        <button id="open">Open pull request</button>
        <p class="hint">Commits the pages to the new branch on GitHub, and opens the pull request under your name.</p>
      </div>
      <p id="result" role="status"></p>
    </aside>
`;

/** Shows pages that Copilot has written. The person can change them, and make a pull request out of them. */
export function openDocsDraft(
  app: App,
  tabTitle: string,
  draft: DocsDraft,
  open: (message: MessageFromDocsDraft) => Promise<{ number: number; html_url: string }>,
): void {
  openPage<MessageFromDocsDraft, MessageToDocsDraft>(app.extensionUri, {
    title: tabTitle,
    script: 'docsDraft',
    data: draft,
    body,
    showsMarkdown: true,
    onMessage: async (message, tellPage) => {
      if (message.type !== 'open') {
        return;
      }
      try {
        const { number, html_url } = await open(message);
        app.log.info(`Opened ${html_url}`);
        app.refreshList();
        tellPage({ type: 'opened', name: `${draft.repository}#${number}`, url: html_url });
      } catch (error) {
        tellPage({ type: 'notOpened', reason: messageOf(error) });
        app.showError(error);
      }
    },
  });
}
