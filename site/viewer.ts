// Turns the Markdown files of this website into pages, in the reader's browser. So there is nothing to build: what gets
// published is what people see. The address of a page is the website's own, then "?" and the path of the file.
import { marked } from './marked.js';

declare const mermaid: {
  initialize: (settings: object) => void;
  render: (id: string, source: string) => Promise<{ svg: string }>;
};

/** A part of a page, from one heading to the next. */
interface Section {
  address: string;
  /** Empty for what comes before the first heading. */
  title: string;
  page: string;
  text: string;
}

const root = document.documentElement;
const siteName = document.title;
const home = new URL('.', location.href).href;
/** The folder on GitHub that the pages come from. */
const source = root.dataset.source!;
/** Whether only the pages in the menu are here, and all others only on GitHub. */
const isPartial = root.dataset.partial !== undefined;

const search = element('input', { type: 'search', placeholder: 'Search', ariaLabel: 'Search' });
const themeButton = element('button', {});
const nav = element('nav', { ariaLabel: 'Pages' });
const menu = element('details', { className: 'menu' }, element('summary', {}, 'Menu'), nav);
const article = element('article', {});
const results = element('section', { ariaLabel: 'Search results', hidden: true });
/** The pages in the menu. Like everywhere here, their paths look the way they do in an address. */
let pages: string[] = [];
let charts: { figure: HTMLElement; code: string }[] = [];
let sections: Promise<Section[]> | undefined;
let mermaidLoaded: Promise<unknown> | undefined;

setTheme(readTheme() ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
document.body.replaceChildren(
  element('header', {}, element('a', { href: '.' }, siteName), search, themeButton),
  menu,
  element('main', {}, article, results),
);
// A small screen has no room for the menu next to a page.
const wideScreen = matchMedia('(min-width: 800px)');
menu.open = wideScreen.matches;
wideScreen.onchange = () => (menu.open = wideScreen.matches);

themeButton.onclick = () => {
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(theme);
  rememberTheme(theme);
  void showCharts();
};
search.oninput = () => void showResults();
results.onclick = ({ target }) => {
  // A result on the page that is already open loads nothing. The page only has to be visible again.
  if (target instanceof HTMLAnchorElement && target.search === location.search) {
    search.value = '';
    void showResults();
  }
};

try {
  await showMenu();
  await showPage(/^\?([^&]+\.md)/i.exec(location.search)?.[1] ?? pages[0] ?? 'README.md');
} catch (error) {
  article.replaceChildren(element('p', {}, messageOf(error)));
}

async function showMenu(): Promise<void> {
  const { body } = parse(await read('SUMMARY.md'));
  const links = [...body.querySelectorAll('a')];
  pages = links.map(link => follow(link.getAttribute('href') ?? '', '')?.path ?? '').filter(isPage);
  for (const link of links) {
    adjustLink(link, '');
  }
  nav.append(...body.querySelectorAll(':scope > ul, :scope > ol'));
}

async function showPage(page: string): Promise<void> {
  for (const link of nav.querySelectorAll('a')) {
    if (link.search === `?${page}`) {
      link.ariaCurrent = 'page';
    }
  }
  let markdown;
  try {
    markdown = await read(page);
  } catch (error) {
    const link = element('a', { href: source + page }, 'on GitHub');
    article.append(element('h1', {}, 'This page isn’t here'), element('p', {}, `${messageOf(error)} It may still be `, link, '.'));
    return;
  }

  const { title, body } = parse(markdown);
  document.title = title ? `${title} · ${siteName}` : siteName;
  for (const link of body.querySelectorAll('a')) {
    adjustLink(link, page);
  }
  for (const media of body.querySelectorAll('[src]')) {
    adjustMedia(media, page);
  }
  charts = [...body.querySelectorAll('pre > code.language-mermaid')].map(code => {
    const figure = element('figure', {});
    code.parentElement!.replaceWith(figure);
    return { figure, code: code.textContent };
  });
  article.append(...body.childNodes);
  // The browser has already looked for this place, before the page was there.
  const target = [...article.querySelectorAll('[id]')].find(({ id }) => [`#${id}`, `#${encodeURI(id)}`].includes(location.hash));
  target?.scrollIntoView();
  await showCharts();
  // The charts may have moved it.
  target?.scrollIntoView();
}

async function read(path: string): Promise<string> {
  const url = new URL(path, home).href;
  // The path can come from the address bar, so it could lead anywhere.
  const response = url.startsWith(home) ? await fetch(url, { cache: 'no-cache' }) : undefined;
  if (!response?.ok) {
    throw new Error(`${decodeURI(path)} can’t be loaded.`);
  }
  return response.text();
}

/** Turns Markdown into elements. They aren't part of the page yet, so nothing in them loads or runs. */
function parse(markdown: string): { title: string; body: HTMLElement } {
  // Some docs tools keep settings at the top of a page, between two lines of dashes.
  const settings = /^---\r?\n[^]*?\n---\s*\n/.exec(markdown)?.[0] ?? '';
  const html = marked.parse(markdown.slice(settings.length), { async: false });
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  // GitHub leaves these out as well.
  body.querySelectorAll('script, style, link, meta, iframe, object, embed, form').forEach(node => node.remove());

  // These are the names that GitHub gives to headings, so links to them work here as well.
  const headings = body.querySelectorAll('h1, h2, h3, h4, h5, h6');
  const uses = new Map<string, number>();
  for (const heading of headings) {
    const name = heading.textContent.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replaceAll(' ', '-');
    const use = uses.get(name) ?? 0;
    uses.set(name, use + 1);
    heading.id = use ? `${name}-${use}` : name;
  }
  body.querySelectorAll('blockquote').forEach(showAlert);

  const title = /^title: *(["']?)(.+?)\1 *$/m.exec(settings)?.[2];
  if (title && !body.querySelector('h1')) {
    body.prepend(element('h1', {}, title));
  }
  return { title: title ?? [...headings].map(({ textContent }) => textContent.trim()).find(Boolean) ?? '', body };
}

/** Finds out where a link on a page leads on GitHub, and the path if that is in the folder of this website. */
function follow(href: string, page: string): { url: URL; path?: string } | undefined {
  // When a link starts with a slash, GitHub starts at the top of the repository.
  const url = /^\/(?!\/)/.test(href) ? URL.parse(`..${href}`, source) : URL.parse(href, source + page);
  if (!url?.href.startsWith(source)) {
    return url ? { url } : undefined;
  }
  return { url, path: url.href.slice(source.length).replace(/[?#].*/, '') };
}

/** Makes a link that works on GitHub work here. */
function adjustLink(link: HTMLAnchorElement, page: string): void {
  const href = link.getAttribute('href') ?? '';
  const { url, path } = follow(href, page) ?? {};
  if (!url || href.startsWith('#')) {
    return;
  }
  const isHere = path && !path.endsWith('/') && (!isPartial || pages.includes(path));
  link.setAttribute('href', isHere ? (isPage(path) ? '?' : '') + path + url.hash : url.href);
}

function adjustMedia(media: Element, page: string): void {
  const { url, path } = follow(media.getAttribute('src')!, page) ?? {};
  if (url) {
    // GitHub shows a page around a picture, unless somebody asks for the picture alone.
    const isOnGitHub = url.href.startsWith(new URL('..', source).href);
    media.setAttribute('src', path ?? (isOnGitHub ? `${url.href}?raw=true` : url.href));
  }
}

function isPage(path: string): boolean {
  return /\.md$/i.test(path);
}

/** Shows notes and warnings like GitHub does. In Markdown, they are quotes that start with a word such as [!NOTE]. */
function showAlert(quote: HTMLElement): void {
  const first = quote.querySelector('p')?.firstChild;
  const [marker = '', kind] = /^\[!(note|tip|important|warning|caution)\]\s*/i.exec(first?.textContent ?? '') ?? [];
  if (first && kind) {
    first.textContent = first.textContent!.slice(marker.length);
    quote.className = `alert ${kind.toLowerCase()}`;
    quote.prepend(element('strong', {}, kind[0].toUpperCase() + kind.slice(1).toLowerCase()));
  }
}

async function showCharts(): Promise<void> {
  if (charts.length === 0) {
    return;
  }
  // Most pages have no chart, and this file is by far the largest one.
  mermaidLoaded ??= new Promise((resolve, reject) => {
    const onerror = () => reject(new Error('site/mermaid.js can’t be loaded.'));
    document.head.append(element('script', { src: 'site/mermaid.js', onload: resolve, onerror }));
  });
  const theme = root.dataset.theme === 'dark' ? 'dark' : 'default';
  for (const [index, { figure, code }] of charts.entries()) {
    try {
      await mermaidLoaded;
      mermaid.initialize({ startOnLoad: false, suppressErrorRendering: true, theme });
      figure.innerHTML = (await mermaid.render(`chart-${index}`, code)).svg;
    } catch (error) {
      // After the first line, Mermaid repeats the code.
      const [reason] = messageOf(error).split('\n');
      const caption = element('figcaption', {}, `This chart can’t be shown. ${reason}`);
      figure.replaceChildren(element('pre', {}, element('code', {}, code)), caption);
    }
  }
}

async function showResults(): Promise<void> {
  const query = search.value;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  results.hidden = words.length === 0;
  article.hidden = !results.hidden;
  if (results.hidden) {
    return;
  }
  if (!sections) {
    // The first search loads all pages.
    results.replaceChildren(element('p', { role: 'status' }, 'Searching…'));
    sections = loadSections();
  }
  const found = (await sections).filter(({ title, page, text }) => {
    const content = `${title} ${page} ${text}`.toLowerCase();
    return words.every(word => content.includes(word));
  });
  if (query !== search.value) {
    return;
  }
  // A heading says better than the text what a section is about.
  const inTitle = ({ title, page }: Section) => words.filter(word => (title || page).toLowerCase().includes(word)).length;
  found.sort((a, b) => inTitle(b) - inTitle(a));
  results.replaceChildren(
    element('p', { role: 'status' }, `${found.length || 'No'} ${found.length === 1 ? 'result' : 'results'}`),
    ...found.slice(0, 50).map(({ address, title, page, text }) => {
      const where = title && title !== page ? [element('span', {}, page)] : [];
      return element('div', {}, element('a', { href: address }, title || page), ...where, element('p', {}, ...showExcerpt(text, words)));
    }),
  );
}

async function loadSections(): Promise<Section[]> {
  const load = async (path: string) => {
    const { title, body } = parse(await read(path));
    const page = title || decodeURI(path);
    body.querySelectorAll('br').forEach(lineBreak => lineBreak.replaceWith(' '));
    const sections: Section[] = [{ address: `?${path}`, title: '', page, text: '' }];
    for (const child of body.children) {
      if (/^H\d$/.test(child.tagName)) {
        sections.push({ address: `?${path}#${child.id}`, title: child.textContent, page, text: '' });
      } else {
        sections.at(-1)!.text += ` ${child.textContent}`.replace(/\s+/g, ' ');
      }
    }
    return sections.filter(({ title, text }) => title || text);
  };
  // A page that is gone doesn't keep people from finding the others.
  return (await Promise.all(pages.map(path => load(path).catch(() => [])))).flat();
}

/** Shows the text around the first word that was found, with all of those words marked. */
function showExcerpt(text: string, words: string[]): (Node | string)[] {
  const isWord = new RegExp(`(${words.map(word => word.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|')})`, 'i');
  const start = Math.max(0, text.search(isWord) - 60);
  const end = start + 200;
  const excerpt = `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  // Every second part is one of the words.
  return excerpt.split(isWord).map((part, index) => (index % 2 ? element('mark', {}, part) : part));
}

function setTheme(theme: string): void {
  root.dataset.theme = theme;
  themeButton.textContent = theme === 'dark' ? 'Light theme' : 'Dark theme';
}

// Some browsers are set to store nothing. Then even asking for something is an error.
function readTheme(): string | null {
  try {
    return localStorage.getItem('docs-theme');
  } catch {
    return null;
  }
}

function rememberTheme(theme: string): void {
  try {
    localStorage.setItem('docs-theme', theme);
  } catch {
    // The theme only lasts until the next page then.
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  properties: Partial<HTMLElementTagNameMap[Tag]>,
  ...content: (Node | string)[]
): HTMLElementTagNameMap[Tag] {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...content);
  return node;
}
