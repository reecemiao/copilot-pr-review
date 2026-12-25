import { readActivity, replyToThread, showOpenComment } from './activity.ts';
import { messageOf, withProgress, type App } from './app.ts';
import { askCopilot, pickModel, roomIn } from './copilot.ts';
import { readDrafts } from './drafts.ts';
import { applyEdits } from './edits.ts';
import type { RepositoryLocation } from './gitHub.ts';
import { commitFiles, readTexts } from './gitHubFiles.ts';
import { mergePullRequest } from './merge.ts';
import type { Draft, MessageFromOpenComments, MessageToOpenComments, OpenComment, OpenComments } from './messages.ts';
import { openPage } from './page.ts';
import { buildAnswerPrompt, fitPrompt, shorten } from './prompt.ts';
import { postComment, readPullRequest, type ChangedFile, type PullRequestLocation } from './pullRequest.ts';
import { signIn } from './signIn.ts';

/** Room for all comments and most of the changed files. More would use a lot of anyone's Copilot allowance. */
const maxPromptTokens = 100_000;

const body = `
    <main></main>
    <aside>
      <div id="answers">
        <h2>Your answers</h2>
        <button id="write" class="secondary">Draft fixes and replies</button>
        <p class="hint">Copilot reads the comments and the changed files.</p>
        <h3 id="count"></h3>
        <ul id="selected"></ul>
        <div id="with-fix">
          <label for="message">Commit message</label>
          <input type="text" id="message">
          <p class="hint">The fixes become one commit on GitHub, under your name. Nobody has run the code yet, so pull and test it.</p>
        </div>
        <button id="send"></button>
        <p id="result" role="status"></p>
      </div>
      <button id="merge" class="secondary">Merge…</button>
      <p class="hint">You see open problems first, and then confirm.</p>
    </aside>
`;

/** The code that the drafts belong to. */
interface Code {
  home: RepositoryLocation;
  branch: string;
  commit: string;
  files: Map<string, string>;
}

/** Shows an author which comments wait for an answer, and lets Copilot draft fixes and replies. */
export async function answerComments(app: App, location: PullRequestLocation): Promise<void> {
  const { origin, owner, repo, number } = location;
  const name = `${owner}/${repo}#${number}`;
  const url = `${origin}/${owner}/${repo}/pull/${number}`;
  const accessToken = await signIn(origin);
  const activity = await withProgress((report, _token, signal) => {
    report('Reading the comments…');
    return readActivity(location, accessToken, signal);
  });
  if (!activity) {
    return;
  }
  const open = activity.threads.filter(({ isResolved }) => !isResolved);
  const waiting = open.filter(({ comments }) => !comments.at(-1)?.isMine);
  const comments: OpenComment[] = [...waiting.map(showOpenComment), ...activity.remarks.map(remark => ({ talk: [remark] }))];
  const answered = open.length - waiting.length;
  const isAnswered = new Set<number>();
  let drafts: Draft[] = [];
  let code: Code | undefined;

  openPage<MessageFromOpenComments, MessageToOpenComments>(app.extensionUri, {
    title: `Comments on ${name}`,
    script: 'answerComments',
    data: {
      name,
      url,
      title: activity.title,
      notes: answered
        ? [`You have answered ${answered === 1 ? 'one comment' : `${answered} comments`} already that ${answered === 1 ? 'is' : 'are'} still open.`]
        : [],
      comments,
    } satisfies OpenComments,
    body,
    onMessage: async (message, tellPage) => {
      try {
        if (message.type === 'draft') {
          tellPage((await draft()) ?? { type: 'notDrafted' });
        } else if (message.type === 'send') {
          await send(message, tellPage);
        } else if (message.type === 'merge') {
          await mergePullRequest(app, location);
        }
      } catch (error) {
        if (message.type === 'draft') {
          tellPage({ type: 'notDrafted' });
        } else if (message.type === 'send') {
          tellPage({ type: 'notSent', reason: messageOf(error) });
        }
        app.showError(error);
      }
    },
  });

  /** Returns undefined when the person cancels. */
  async function draft(): Promise<MessageToOpenComments | undefined> {
    const model = await pickModel('Which Copilot model should draft the answers?');
    if (!model) {
      return undefined;
    }
    return withProgress(async (report, token, signal) => {
      report('Reading the code…');
      const { pullRequest, files } = await readPullRequest(location, accessToken, signal);
      const { ref, sha, repo: home } = pullRequest.head;
      if (!home) {
        throw new Error('Nobody can change this pull request anymore, because its repository has been deleted.');
      }
      const texts = await readChangedFiles(files, signal);
      const wanted = comments.map((comment, index) => ({ comment, index })).filter(({ index }) => !isAnswered.has(index));
      const { prompt, unseen, tokens } = await fitPrompt(
        maxCharacters => buildAnswerPrompt(pullRequest, wanted, texts, maxCharacters),
        roomIn(model, maxPromptTokens),
        text => model.countTokens(text, token),
      );

      report(`Waiting for Copilot (${model.name})…`);
      app.log.info(`${url}: sending ${tokens} tokens to ${model.name} (${model.id}) to answer ${wanted.length} comments`);
      const justification = 'It sends the comments on your pull request and the changed files to Copilot, to draft fixes and replies.';
      const answer = await askCopilot(model, prompt, justification, token);
      if (token.isCancellationRequested) {
        return undefined;
      }
      const result = readDrafts(answer, comments.length, texts);
      const isFitting = !result.drafts.some(({ isIncomplete }) => isIncomplete);
      app.log[result.isComplete && isFitting ? 'debug' : 'warn'](`Copilot’s answers to the comments:\n${answer}`);
      if (!result.isComplete && result.drafts.every(({ fix, reply }) => !fix.length && !reply)) {
        throw new Error('Copilot’s answer can’t be read. You can find it in the Output panel.');
      }

      drafts = result.drafts;
      code = { home: { origin, owner: home.owner.login, repo: home.name }, branch: ref, commit: sha, files: texts };
      const notes = [];
      if (!result.isComplete) {
        notes.push('Copilot’s answer broke off or can’t be read in full, so fixes or replies may be missing.');
      }
      const unread = files.filter(({ filename, status }) => status !== 'removed' && !texts.has(filename));
      const missing = [...unseen, ...unread.map(({ filename }) => filename)];
      if (missing.length) {
        notes.push(`Copilot didn’t see some of the changed files, because they are binary or there was no room: ${shorten(missing, 10)}.`);
      }
      return { type: 'drafted', drafts, message: result.message || 'Address the review comments', notes };
    });
  }

  /** Reads the changed files as they are now. Those with comments come first, because there can be too many. */
  async function readChangedFiles(files: ChangedFile[], signal: AbortSignal): Promise<Map<string, string>> {
    const hasComment = ({ filename }: ChangedFile) => comments.some(({ place }) => place?.path === filename);
    const readable = files
      .filter(({ patch, status }) => patch && status !== 'removed')
      .sort((a, b) => Number(hasComment(b)) - Number(hasComment(a)))
      .slice(0, 100);
    const texts = await readTexts(location, accessToken, readable, signal);
    return new Map(readable.map(({ filename }, index) => [filename, texts[index]]));
  }

  /** The fixes go first, so that no reply speaks about a change that isn't there. */
  async function send(
    { message, fixes, replies }: MessageFromOpenComments & { type: 'send' },
    tellPage: (message: MessageToOpenComments) => void,
  ): Promise<void> {
    const accessToken = await signIn(origin);
    if (code && fixes.length) {
      const { home, branch, commit } = code;
      const edits = fixes.flatMap(({ comment, after }) =>
        drafts[comment].fix.map((edit, index) => ({ ...edit, after: after[index] })),
      );
      const files = applyEdits(edits, code.files);
      const { sha, url: page } = await commitFiles(home, accessToken, { branch, parent: commit, message, files });
      code.commit = sha;
      for (const { path, content } of files) {
        code.files.set(path, content);
      }
      app.log.info(`${url}: committed the fixes for ${fixes.length} comments`);
      tellPage({ type: 'committed', url: page, comments: fixes.map(({ comment }) => comment) });
    }
    for (const { comment, text } of replies) {
      const page = waiting[comment]
        ? await replyToThread(location, accessToken, waiting[comment], text)
        : await postComment(location, accessToken, `${quote(comments[comment])}\n\n${text}`);
      isAnswered.add(comment);
      tellPage({ type: 'replied', url: page, comment });
    }
    app.log.info(`${url}: sent ${replies.length} replies`);
    tellPage({ type: 'sent' });
  }
}

/** Repeats the start of a comment that belongs to no line. Otherwise nobody would know what the reply is about. */
function quote({ talk }: OpenComment): string {
  const [start] = talk[0].text.split(/\r?\n\s*\n/);
  return start.replace(/^/gm, '> ');
}
