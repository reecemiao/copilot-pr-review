// The page in the tab where a pull request is prepared.
import type { BranchState, MessageFromNew, MessageToNew, NewPullRequest } from '../src/messages.ts';
import { byId, element, onMessage, readData, tellExtension } from './dom.ts';

const title = byId<HTMLInputElement>('title');
const body = byId<HTMLTextAreaElement>('body');
const draftButton = byId<HTMLButtonElement>('draft');
const openButton = byId<HTMLButtonElement>('open');
const result = byId('result');
const data = readData<NewPullRequest>();
let textBeforeDraft = { title: '', body: '' };

byId('from').textContent = data.from;
title.value = data.title;
body.value = data.body;
showState(data.state);

byId('choose-base').onclick = () => tellExtension<MessageFromNew>({ type: 'chooseBase' });
byId('choose-reviewers').onclick = () => tellExtension<MessageFromNew>({ type: 'chooseReviewers' });
draftButton.onclick = () => {
  setLocked(true);
  draftButton.textContent = 'Writing…';
  tellExtension<MessageFromNew>({ type: 'draft' });
};
byId('undo').onclick = () => {
  title.value = textBeforeDraft.title;
  body.value = textBeforeDraft.body;
  byId('drafted').hidden = true;
};
openButton.onclick = open;

onMessage<MessageToNew>(message => {
  switch (message.type) {
    case 'state':
      showState(message.state);
      break;
    case 'drafted':
      textBeforeDraft = { title: title.value, body: body.value };
      title.value = message.title;
      body.value = message.body;
      byId('drafted').hidden = false;
      stopWaiting();
      break;
    case 'notDrafted':
      stopWaiting();
      break;
    case 'opened':
      byId('action').hidden = true;
      byId('drafted').hidden = true;
      result.replaceChildren(
        `${message.name} is open. `,
        element('a', { href: message.url }, 'Look at it on GitHub'),
        message.problem ? `\n${message.problem}` : '',
      );
      break;
    case 'notOpened':
      result.textContent = message.reason;
      stopWaiting();
  }
});

function showState({ into, reviewers, commits, notes }: BranchState): void {
  byId('into').textContent = into;
  byId('reviewers').textContent = reviewers.join(', ') || 'Nobody yet';
  byId('notes').replaceChildren(...notes.map(note => element('p', { className: 'warning' }, ...showLinks(note))));

  byId('count').textContent = `${commits.length || 'No'} ${commits.length === 1 ? 'commit' : 'commits'}`;
  const shown = commits.slice(-10).map(subject => element('li', {}, subject));
  const rest = commits.length - shown.length;
  byId('commits').replaceChildren(...(rest ? [element('li', { className: 'hint' }, `${rest} older ones`)] : []), ...shown);
}

function showLinks(text: string): (Node | string)[] {
  // Every second part is an address.
  return text.split(/(https?:\/\/\S+)/).map((part, index) => (index % 2 ? element('a', { href: part }, part) : part));
}

function open(): void {
  if (!title.value.trim()) {
    result.textContent = 'The pull request needs a title.';
    title.focus();
    return;
  }
  result.textContent = '';
  setLocked(true);
  openButton.textContent = 'Opening…';
  tellExtension<MessageFromNew>({
    type: 'open',
    title: title.value.trim(),
    body: body.value.trim(),
    isDraft: byId<HTMLInputElement>('is-draft').checked,
  });
}

/** While Copilot writes or GitHub works, nothing on the page may change. */
function setLocked(isLocked: boolean): void {
  for (const control of document.querySelectorAll<HTMLInputElement>('input, textarea, button')) {
    control.disabled = isLocked;
  }
}

function stopWaiting(): void {
  setLocked(false);
  draftButton.textContent = 'Write with Copilot';
  openButton.textContent = 'Open pull request';
}
