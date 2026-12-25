// The page in the tab with the edits that Copilot drafts for the docs.
import type { DocsCheck, DocsEdit, MessageFromDocsCheck, MessageToDocsCheck, PickedEdits } from '../src/messages.ts';
import { compareLines } from './compareLines.ts';
import { byId, element, onMessage, readData, tellExtension } from './dom.ts';

const check = readData<DocsCheck>();
const result = byId('result');
const message = byId<HTMLInputElement>('message');

/** For each edit, whether it is picked, the text as the person left it, and what has become of it. */
const controls = check.edits.map(({ path, after }) => ({
  checkbox: element('input', { type: 'checkbox', ariaLabel: `Use the edit of ${path}`, onchange: showSelected }),
  editor: element('textarea', { value: after, ariaLabel: `New text for ${path}`, hidden: true }),
  toggle: element('button', { className: 'link' }, 'Edit text'),
  state: element('strong', {}),
}));

document.querySelector('main')!.append(
  element('h1', {}, element('a', { href: check.url }, check.title)),
  element('p', { className: 'hint' }, `${check.name} by ${check.author}`),
  ...check.notes.map(note => element('p', { className: 'warning' }, note)),
  element('p', { id: 'summary' }, check.edits.length ? check.summary : `Copilot sees nothing to change in the docs. ${check.summary}`),
  ...check.edits.map(showEdit),
);
byId('on-branch').hidden = !check.branch;
byId('branch').textContent = `Adds a commit to ${check.branch}, under your name.`;
byId('commit').onclick = () => send(edits => ({ type: 'commit', message: message.value.trim(), edits }));
byId('comment').onclick = () => send(edits => ({ type: 'comment', edits }));
showSelected();

onMessage<MessageToDocsCheck>(answer => {
  if (answer.type === 'committed' || answer.type === 'commented') {
    const isCommit = answer.type === 'committed';
    const news = isCommit ? 'Committed' : 'Sent';
    for (const { edit } of answer.edits) {
      const { checkbox, toggle, state } = controls[edit];
      checkbox.checked = false;
      // A committed edit is part of the page now, so there is nothing left to do with it.
      checkbox.hidden = toggle.hidden = isCommit;
      state.textContent = news;
    }
    showSelected();
    result.replaceChildren(`${news}. `, element('a', { href: answer.url }, 'Look at it on GitHub'));
    setLocked(false);
  } else if (answer.type === 'notDone') {
    result.textContent = answer.reason;
    setLocked(false);
  }
});

function showEdit(edit: DocsEdit, index: number): HTMLElement {
  const { path, reason, before } = edit;
  const { checkbox, editor, toggle, state } = controls[index];
  const change = element('div', { className: 'snippet prose' }, showChange(before, editor.value));
  toggle.onclick = () => {
    const isDone = !editor.hidden;
    editor.hidden = isDone;
    change.hidden = !isDone;
    change.replaceChildren(showChange(before, editor.value));
    toggle.textContent = isDone ? 'Edit text' : 'Done';
    editor.focus();
  };
  editor.oninput = () => {
    // Whoever rewrites an edit wants to use it.
    checkbox.checked = true;
    showSelected();
  };
  const facts = [element('strong', {}, before ? 'Edit' : 'New page'), element('span', {}, path), state, toggle];
  return element(
    'article',
    { id: `edit-${index}`, className: 'edit' },
    checkbox,
    element('header', {}, ...facts),
    element('h3', {}, reason),
    change,
    editor,
    ...(!before && check.hasMenu ? [element('p', { className: 'hint' }, 'The menu of the docs website gets a link to it, too.')] : []),
  );
}

function showChange(before: string, after: string): HTMLElement {
  const rows = compareLines(before, after).map(({ kind, text }) =>
    element(
      'tr',
      { className: kind },
      element('td', {}, { added: '+', removed: '-', unchanged: ' ' }[kind]),
      element('td', {}, text),
    ),
  );
  return element('table', {}, element('tbody', {}, ...rows));
}

function showSelected(): void {
  const selected = check.edits.flatMap(({ path }, index) =>
    controls[index].checkbox.checked ? element('li', { className: 'edit' }, element('a', { href: `#edit-${index}` }, path)) : [],
  );
  byId('count').textContent = `${selected.length || 'No'} ${selected.length === 1 ? 'edit' : 'edits'} selected`;
  byId('selected').replaceChildren(...selected);
}

function send(write: (edits: PickedEdits) => MessageFromDocsCheck): void {
  const edits = controls.flatMap(({ checkbox, editor }, edit) => (checkbox.checked ? { edit, after: editor.value } : []));
  if (edits.length === 0) {
    result.textContent = 'Select an edit first.';
    return;
  }
  const request = write(edits);
  if (request.type === 'commit' && !request.message) {
    result.textContent = 'The commit needs a message.';
    message.focus();
    return;
  }
  result.textContent = request.type === 'commit' ? 'Committing…' : 'Sending…';
  setLocked(true);
  tellExtension(request);
}

/** While something is on its way, nothing on the page may change. */
function setLocked(isLocked: boolean): void {
  for (const control of document.querySelectorAll<HTMLInputElement>('input, textarea, button')) {
    control.disabled = isLocked;
  }
}
