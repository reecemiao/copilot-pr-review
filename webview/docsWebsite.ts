// The page in the tab for the docs website.
import type { DocsWebsite, MessageFromDocsWebsite, MessageToDocsWebsite, WebsitePlace } from '../src/messages.ts';
import { byId, element, onMessage, readData, showLinks, tellExtension } from './dom.ts';

const result = byId('result');
const places = document.querySelectorAll<HTMLInputElement>('[name=place]');
let website = readData<DocsWebsite>();
let place = website.place;
/** The pages that go to a branch of their own. */
const picked = new Set(website.pages.filter(({ isPublished }) => isPublished).map(({ path }) => path));

for (const choice of places) {
  choice.checked = choice.value === place;
  choice.onchange = () => {
    place = choice.value as WebsitePlace;
    show();
  };
}
byId('write').onclick = () => tellExtension<MessageFromDocsWebsite>({ type: 'writeFirstDocs' });
byId('write-news').onclick = () => tellExtension<MessageFromDocsWebsite>({ type: 'writeNews' });
byId('add').onclick = () => start({ type: 'addFiles' }, 'Adding…');
byId('add-to-menu').onclick = () => start({ type: 'addToMenu' }, 'Adding…');
byId('publish').onclick = () => {
  const pages = website.pages.map(({ path }) => path).filter(path => picked.has(path));
  if (pages.length) {
    start({ type: 'publish', pages }, 'Publishing…');
  } else {
    result.textContent = 'Choose a page first.';
  }
};
show();

onMessage<MessageToDocsWebsite>(message => {
  if (message.type === 'done') {
    website = message.website;
    place = website.place ?? place;
    show();
    result.textContent = message.result;
    setLocked(false);
  } else if (message.type === 'notDone') {
    result.textContent = message.reason;
    setLocked(false);
  }
});

function show(): void {
  const { repository, finding, isUndecided, audience, files, missing, notInMenu, pages, settings, settingsUrl } = website;
  byId('repository').textContent = repository;
  byId('finding').textContent = finding;
  byId('question').hidden = !isUndecided;
  byId('audience').textContent = `GitHub Pages publishes every file in it, and not only the pages in the menu. ${audience}`;
  byId('files').replaceChildren(...files.map(path => element('li', {}, path)));

  const canAdd = place === 'folder' && missing.length > 0;
  byId('in-folder').hidden = !canAdd;
  byId('missing').replaceChildren(
    ...missing.flatMap(({ path, purpose }) => [element('dt', {}, path), element('dd', { className: 'hint' }, purpose)]),
  );
  byId('first-docs').hidden = !canAdd || files.some(path => /\.(md|mdx|rst|adoc)$/i.test(path));
  byId('unlisted').hidden = place !== 'folder' || notInMenu.length === 0;
  byId('not-in-menu').replaceChildren(...notInMenu.map(path => element('li', {}, path)));

  byId('on-branch').hidden = place !== 'branch';
  byId('pages').replaceChildren(
    ...pages.map(({ path }) => {
      const checkbox = element('input', { type: 'checkbox', checked: picked.has(path) });
      checkbox.onchange = () => (checkbox.checked ? picked.add(path) : picked.delete(path));
      return element('label', {}, checkbox, path);
    }),
    ...(pages.length ? [] : [element('p', {}, 'There are no pages in the docs folder on GitHub yet.')]),
  );

  // News need a website that is there already, or at least some pages for one.
  byId('news').hidden = pages.length === 0;

  byId('settings').replaceChildren(...(place ? showLinks(settings[place]) : ['Answer the question first.']));
  byId<HTMLAnchorElement>('settings-url').href = settingsUrl;
  byId('add').hidden = !canAdd;
  byId('publish').hidden = place !== 'branch' || pages.length === 0;
  byId('action-hint').textContent = canAdd
    ? 'Only adds them to the folder on this computer. You commit them yourself.'
    : place === 'branch' && pages.length
      ? 'Commits the pages to the branch gh-pages on GitHub, under your name.'
      : '';
}

function start(message: MessageFromDocsWebsite, progress: string): void {
  result.textContent = progress;
  setLocked(true);
  tellExtension(message);
}

/** While something is being added or published, nothing on the page may change. */
function setLocked(isLocked: boolean): void {
  for (const control of document.querySelectorAll<HTMLInputElement>('input, button')) {
    control.disabled = isLocked;
  }
}
