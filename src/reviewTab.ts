import type * as vscode from 'vscode';
import { messageOf } from './app.ts';
import type { Finding } from './findings.ts';
import type { Choice, MessageFromReview, MessageToReview, Review } from './messages.ts';
import { openPage } from './page.ts';

interface Actions {
  openDiff: (finding: Finding) => Promise<void>;
  openFile: (path: string) => Promise<void>;
  /** Returns the pull request that has the rule now. */
  saveRule: (finding: Finding, rule: string) => Promise<{ name: string; url: string }>;
  /** Returns the page where GitHub shows the posted review. */
  post: (choice: Choice) => Promise<string>;
  /** Takes one of the earlier comments, by its position. */
  resolve: (comment: number) => Promise<void>;
  /** Lists what speaks against approving right now. */
  findProblems: () => Promise<string[]>;
  merge: () => Promise<void>;
  showError: (error: unknown) => void;
}

const body = `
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
        <div id="problems" role="status"></div>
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
      <button id="merge" class="secondary">Merge…</button>
      <p class="hint">You see open problems first, and then confirm.</p>
    </aside>
`;

/** Opens a tab with Copilot's findings, where the person decides what gets posted. */
export function openReviewTab(extension: vscode.Uri, review: Review, actions: Actions): void {
  openPage<MessageFromReview, MessageToReview>(extension, {
    title: `Review ${review.name}`,
    script: 'review',
    data: review,
    body,
    onMessage: async (message, tellPage) => {
      try {
        if (message.type === 'openDiff') {
          await actions.openDiff(review.findings[message.finding]);
        } else if (message.type === 'openFile') {
          await actions.openFile(message.path);
        } else if (message.type === 'saveRule') {
          const { finding, rule } = message;
          tellPage({ type: 'ruleSaved', finding, ...(await actions.saveRule(review.findings[finding], rule)) });
        } else if (message.type === 'post') {
          tellPage({ type: 'posted', url: await actions.post(message.choice) });
        } else if (message.type === 'resolve') {
          await actions.resolve(message.comment);
          tellPage({ type: 'resolved', comment: message.comment });
        } else if (message.type === 'findProblems') {
          tellPage({ type: 'problems', problems: await actions.findProblems() });
        } else if (message.type === 'merge') {
          await actions.merge();
        }
      } catch (error) {
        if (message.type === 'post') {
          tellPage({ type: 'notPosted', reason: messageOf(error) });
        } else if (message.type === 'saveRule') {
          tellPage({ type: 'ruleNotSaved', finding: message.finding, reason: messageOf(error) });
        } else if (message.type === 'resolve') {
          tellPage({ type: 'notResolved', comment: message.comment });
        } else if (message.type === 'findProblems') {
          tellPage({ type: 'problems', problems: ['The checks and comments can’t be read right now.'] });
        }
        actions.showError(error);
      }
    },
  });
}
