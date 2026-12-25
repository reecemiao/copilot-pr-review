// The page in the tab with the first docs of a repository, the way Copilot wrote them.
import { parse, showCharts, takeOutCharts } from '../site/markdown.ts';
import type { FirstDocs, MessageFromFirstDocs, MessageToFirstDocs } from '../src/messages.ts';
import { byId, element, onMessage, readData, tellExtension } from './dom.ts';

const docs = readData<FirstDocs>();
const title = byId<HTMLInputElement>('title');
const description = byId<HTMLTextAreaElement>('description');
const branch = byId<HTMLInputElement>('branch');
const hasWebsite = byId<HTMLInputElement>('has-website');
const openButton = byId<HTMLButtonElement>('open');
const result = byId('result');
const websiteText =
  'The files docs/index.html, docs/.nojekyll, docs/SUMMARY.md and docs/site are for a website. GitHub Pages can publish it from the docs folder.';

/** For each page, whether it is part of the pull request, and the text as the person left it. */
const controls = docs.pages.map(({ path, text }) => ({
  path,
  checkbox: element('input', { type: 'checkbox', ariaLabel: `Add ${path}`, checked: true, onchange: showCount }),
  editor: element('textarea', { value: text, ariaLabel: `Text of ${path}`, hidden: true }),
}));

const gaps = docs.pages.map(({ text }) => text.match(/^.*\bTODO:/gm)?.length ?? 0).reduce((sum, count) => sum + count, 0);
document.querySelector('main')!.append(
  element('h1', {}, 'The first docs'),
  element('p', { className: 'hint' }, docs.repository),
  ...docs.notes.map(note => element('p', { className: 'warning' }, note)),
  element('p', { id: 'summary' }, `Copilot wrote these pages from the code, and it can be wrong. Read them before you open the pull request.${gaps ? ` It marked ${gaps === 1 ? 'one gap' : `${gaps} gaps`} with TODO.` : ''}`),
  ...controls.map(showPage),
);
description.value = docs.body;
byId('website').hidden = docs.hasWebsite === undefined;
hasWebsite.checked = docs.hasWebsite ?? false;
hasWebsite.onchange = describeWebsite;
openButton.onclick = open;
describeWebsite();
showCount();

onMessage<MessageToFirstDocs>(message => {
  if (message.type === 'opened') {
    byId('action').hidden = true;
    result.replaceChildren(`${message.name} is open. `, element('a', { href: message.url }, 'Look at it on GitHub'));
  } else if (message.type === 'notOpened') {
    result.textContent = message.reason;
    openButton.textContent = 'Open pull request';
    setLocked(false);
  }
});

function showPage({ path, checkbox, editor }: (typeof controls)[number]): HTMLElement {
  const preview = element('div', { className: 'preview' });
  const toggle = element('button', { className: 'link' }, 'Edit text');
  const showPreview = () => {
    const { body } = parse(editor.value);
    const charts = takeOutCharts(body);
    preview.replaceChildren(...body.childNodes);
    const isLight = /vscode-(high-contrast-)?light/.test(document.body.className);
    void showCharts(charts, isLight ? 'light' : 'dark');
  };
  toggle.onclick = () => {
    const isDone = !editor.hidden;
    editor.hidden = isDone;
    preview.hidden = !isDone;
    toggle.textContent = isDone ? 'Edit text' : 'Done';
    if (isDone) {
      showPreview();
    }
    editor.focus();
  };
  showPreview();
  const facts = [element('strong', {}, path), toggle];
  return element('article', { className: 'edit' }, checkbox, element('header', {}, ...facts), preview, editor);
}

/** The description says what the additional files are for, unless the person has changed that sentence. */
function describeWebsite(): void {
  const text = description.value.replace(websiteText, '').trimEnd();
  description.value = hasWebsite.checked ? `${text}\n\n${websiteText}` : text;
}

function showCount(): void {
  const count = controls.filter(({ checkbox }) => checkbox.checked).length;
  byId('count').textContent = `${count || 'No'} ${count === 1 ? 'page' : 'pages'}`;
}

function open(): void {
  const pages = controls.flatMap(({ path, checkbox, editor }) => (checkbox.checked ? { path, text: editor.value } : []));
  const missing = [title, branch].find(({ value }) => !value.trim());
  if (pages.length === 0 || missing) {
    result.textContent = missing ? 'The pull request needs a title and a branch.' : 'Select a page first.';
    missing?.focus();
    return;
  }
  result.textContent = '';
  openButton.textContent = 'Opening…';
  setLocked(true);
  tellExtension<MessageFromFirstDocs>({
    type: 'open',
    title: title.value.trim(),
    body: description.value.trim(),
    branch: branch.value.trim(),
    pages,
    hasWebsite: hasWebsite.checked,
  });
}

/** From the moment of opening, the page keeps showing exactly what is in the pull request. */
function setLocked(isLocked: boolean): void {
  for (const control of document.querySelectorAll<HTMLInputElement>('input, textarea, button')) {
    control.disabled = isLocked;
  }
}
