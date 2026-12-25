// The page in the tab where authors answer the comments on their pull request.
import type { Draft, MessageFromOpenComments, MessageToOpenComments, OpenComment, OpenComments } from '../src/messages.ts';
import { describePlace, linkTo, showComment, showOpenComment } from './comments.ts';
import { byId, element, onMessage, readData, tellExtension } from './dom.ts';
import { editableChange, type EditableChange } from './editableChange.ts';

const { name, url, title, notes, comments } = readData<OpenComments>();
const draftButton = byId<HTMLButtonElement>('write');
const sendButton = byId<HTMLButtonElement>('send');
const message = byId<HTMLInputElement>('message');
const result = byId('result');
const draftNotes = element('div', { id: 'draft-notes' });

/** For each comment, what the person can commit and send. Without a draft, there is only a reply that they write. */
const controls = comments.map((_, index) => ({
  fix: element('input', { type: 'checkbox', ariaLabel: `Commit the fix for comment ${index + 1}`, hidden: true, onchange: showSelected }),
  fixTitle: element('h3', {}, 'Fix'),
  changes: element('div', { hidden: true }),
  edits: [] as EditableChange[],
  reply: element('input', { type: 'checkbox', ariaLabel: `Send the reply to comment ${index + 1}`, onchange: showSelected }),
  text: element('textarea', { ariaLabel: `Reply to comment ${index + 1}`, placeholder: 'Your reply' }),
  replyTitle: element('h3', {}, 'Reply'),
  warning: element('p', { className: 'warning', hidden: true }),
  draft: undefined as Draft | undefined,
}));

document.querySelector('main')!.append(
  element('h1', {}, element('a', { href: url }, title)),
  element('p', { className: 'hint' }, name),
  ...notes.map(note => element('p', { className: 'warning' }, note)),
  draftNotes,
  ...(comments.length ? comments.map(showWaiting) : [element('p', { id: 'nothing' }, 'No comment is waiting for your answer.')]),
);
byId('answers').hidden = comments.length === 0;
byId('merge').onclick = () => tellExtension<MessageFromOpenComments>({ type: 'merge' });
draftButton.onclick = () => {
  draftButton.textContent = 'Drafting…';
  setLocked(true);
  tellExtension<MessageFromOpenComments>({ type: 'draft' });
};
sendButton.onclick = send;
showSelected();

onMessage<MessageToOpenComments>(answer => {
  if (answer.type === 'drafted') {
    draftNotes.replaceChildren(...answer.notes.map(note => element('p', { className: 'warning' }, note)));
    message.value = answer.message;
    answer.drafts.forEach(showDraft);
    showSelected();
    endDrafting();
  } else if (answer.type === 'notDrafted') {
    endDrafting();
  } else if (answer.type === 'committed') {
    for (const comment of answer.comments) {
      const { fix, fixTitle, edits } = controls[comment];
      fix.checked = false;
      fix.hidden = true;
      fixTitle.textContent = 'Fix committed';
      edits.forEach(({ finish }) => finish());
    }
    result.replaceChildren('Committed. ', element('a', { href: answer.url }, 'Look at it on GitHub'));
  } else if (answer.type === 'replied') {
    const { reply, text, replyTitle } = controls[answer.comment];
    reply.checked = false;
    reply.hidden = true;
    text.replaceWith(element('div', { className: 'comment' }, ...showComment(text.value)));
    replyTitle.replaceChildren('Reply sent. ', element('a', { href: answer.url }, 'Look at it on GitHub'));
  } else if (answer.type === 'sent') {
    setLocked(false);
    showSelected();
  } else if (answer.type === 'notSent') {
    result.textContent = answer.reason;
    setLocked(false);
    showSelected();
  }
});

function showWaiting(comment: OpenComment, index: number): HTMLElement {
  const { fix, changes, reply, text, replyTitle, warning } = controls[index];
  const quoteHint = element('p', { className: 'hint' }, 'This goes below the description, with the start of the comment as a quote.');
  text.oninput = () => {
    // Whoever writes a reply wants to send it.
    reply.checked = text.value.trim() !== '';
    showSelected();
  };
  return element(
    'article',
    { id: `comment-${index}`, className: 'edit' },
    element('header', {}, element('h3', {}, describePlace(comment)), linkTo(comment)),
    ...showOpenComment(comment),
    fix,
    changes,
    reply,
    element('div', {}, replyTitle, text, ...(comment.place ? [] : [quoteHint]), warning),
  );
}

function showDraft(draft: Draft, index: number): void {
  const control = controls[index];
  const { fix, text, reply } = control;
  // What is on GitHub already stays on the page.
  const isCommitted = fix.hidden && control.edits.length > 0;
  if (!isCommitted || draft.fix.length) {
    showFix(draft, index);
  }
  // What the person has written themselves stays, too.
  if (!reply.hidden && (!text.value.trim() || text.value === control.draft?.reply)) {
    text.value = draft.reply;
    reply.checked = false;
  }
  control.draft = draft;
}

function showFix(draft: Draft, index: number): void {
  const control = controls[index];
  const { fix, fixTitle, changes } = control;
  const edits = draft.fix.map(({ path, before, after }) => editableChange(before, after, `New code for ${path}`, 'code'));
  for (const { editor } of edits) {
    editor.oninput = () => {
      fix.checked = true;
      showSelected();
    };
  }
  fix.checked = false;
  fix.hidden = changes.hidden = edits.length === 0;
  fixTitle.textContent = 'Fix';
  changes.replaceChildren(
    fixTitle,
    ...edits.flatMap(({ toggle, comparison, editor }, edit) => [
      element('header', {}, element('span', {}, `${draft.fix[edit].path}, line ${draft.fix[edit].line}`), toggle),
      comparison,
      editor,
    ]),
  );
  control.edits = edits;
}

function endDrafting(): void {
  draftButton.textContent = 'Draft fixes and replies';
  setLocked(false);
}

function showSelected(): void {
  const fixes = controls.filter(({ fix }) => fix.checked).length;
  const replies = controls.filter(({ reply }) => reply.checked).length;
  const selected = [
    ...(fixes ? [`${fixes} ${fixes === 1 ? 'fix' : 'fixes'}`] : []),
    ...(replies ? [`${replies} ${replies === 1 ? 'reply' : 'replies'}`] : []),
  ];
  byId('count').textContent = `${selected.join(' and ') || 'Nothing'} selected`;
  byId('selected').replaceChildren(
    ...comments.flatMap((comment, index) => {
      const { fix, reply } = controls[index];
      const link = element('a', { href: `#comment-${index}` }, describePlace(comment));
      return fix.checked || reply.checked ? [element('li', { className: 'edit' }, link)] : [];
    }),
  );
  byId('with-fix').hidden = fixes === 0;
  draftButton.hidden = controls.every(({ reply }) => reply.hidden);
  sendButton.textContent = fixes ? (replies ? 'Commit and reply' : 'Commit') : 'Reply';
  for (const { fix, reply, text, warning, draft } of controls) {
    // Copilot has written the fix and the reply for each other.
    const isAsDrafted = reply.checked && text.value === draft?.reply;
    const isFixLeftOut = !fix.hidden && !fix.checked;
    warning.hidden = !isAsDrafted || !(draft?.isIncomplete || isFixLeftOut);
    warning.textContent = draft?.isIncomplete
      ? 'Copilot wrote a change for this that doesn’t fit the code, so the reply may promise too much.'
      : 'The reply may speak about the fix, but the fix isn’t selected.';
  }
}

function send(): void {
  const fixes = controls.flatMap(({ fix, edits }, comment) =>
    fix.checked ? { comment, after: edits.map(({ editor }) => editor.value) } : [],
  );
  const replies = controls.flatMap(({ reply, text }, comment) => (reply.checked ? { comment, text: text.value.trim() } : []));
  const problem = findProblem(fixes.length, replies);
  result.textContent = problem;
  if (!problem) {
    sendButton.textContent = 'Sending…';
    setLocked(true);
    tellExtension<MessageFromOpenComments>({ type: 'send', message: message.value.trim(), fixes, replies });
  }
}

function findProblem(fixes: number, replies: { text: string }[]): string {
  if (!fixes && !replies.length) {
    return 'Select a fix or a reply first.';
  }
  if (fixes && !message.value.trim()) {
    return 'The commit needs a message.';
  }
  return replies.some(({ text }) => !text) ? 'A selected reply is empty.' : '';
}

/** While something is on its way, nothing on the page may change. */
function setLocked(isLocked: boolean): void {
  for (const control of document.querySelectorAll<HTMLInputElement>('input, textarea, button:not(#merge)')) {
    control.disabled = isLocked;
  }
}
