// The page in a tab with pages for the docs, the way Copilot wrote them.
import { parse, showCharts, takeOutCharts } from '../site/markdown.ts';
import type { DocsDraft, MessageFromDocsDraft, MessageToDocsDraft } from '../src/messages.ts';
import { byId, element, onMessage, readData, tellExtension } from './dom.ts';
import { findMentions, linkMentions } from './mentions.ts';

const docs = readData<DocsDraft>();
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
  editor: element('textarea', { value: text, ariaLabel: `Text of ${path}`, hidden: true, oninput: showUnused }),
}));

document.querySelector('main')!.append(
  element('h1', {}, docs.heading),
  element('p', { className: 'hint' }, docs.subtitle),
  ...docs.notes.map(note => element('p', { className: 'warning' }, note)),
  element('p', { id: 'summary' }, docs.intro),
  ...controls.map(showPage),
  element(
    'section',
    { id: 'unused' },
    element('h2', {}, 'Not on the page'),
    element('p', { className: 'hint' }, 'Probably, readers won’t notice these pull requests. If one is missing, edit the text.'),
    element('ul', { className: 'files' }),
  ),
);
// With only one page, there is nothing to choose.
for (const node of [byId('count'), ...controls.map(({ checkbox }) => checkbox)]) {
  node.hidden = docs.pages.length === 1;
}
title.value = docs.title;
branch.value = docs.branch;
description.value = docs.body;
byId('website').hidden = docs.hasWebsite === undefined;
hasWebsite.checked = docs.hasWebsite ?? false;
hasWebsite.onchange = describeWebsite;
openButton.onclick = open;
describeWebsite();
showCount();
showUnused();

onMessage<MessageToDocsDraft>(message => {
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
    const { body } = parse(linkMentions(editor.value, docs.sources));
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

/** Lists the pull requests that no page mentions. That changes while the person writes. */
function showUnused(): void {
  const used = controls.flatMap(({ editor }) => findMentions(editor.value));
  const unused = docs.sources.filter(({ number }) => !used.includes(number));
  byId('unused').hidden = unused.length === 0;
  byId('unused')
    .querySelector('ul')!
    .replaceChildren(...unused.map(({ number, title, url }) => element('li', {}, element('a', { href: url }, `#${number}`), ` ${title}`)));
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
  tellExtension<MessageFromDocsDraft>({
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
