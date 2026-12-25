// Finds out what a docs folder is for, and what a docs website still needs. This only looks at the names and contents of
// files, so it works for a folder on this computer and for one on GitHub.
import { basename, dirname } from 'node:path/posix';
import type { NewFile } from './gitHubFiles.ts';

/** What a docs folder is for. */
export type DocsFolder =
  | { kind: 'missing' }
  /** This extension has set it up. */
  | { kind: 'ours' }
  /** It has a website that this extension didn't make, as the sign shows. The tool is empty for a hand-made one. */
  | { kind: 'other'; tool: string; sign: string }
  /** Nothing uses it, so only a person can tell whether it may be published. */
  | { kind: 'undecided' };

/** A page of the docs. The path starts in the docs folder. */
export interface Page {
  path: string;
  title: string;
}

/** A file that a website in the docs folder still needs. */
export interface MissingFile extends NewFile {
  /** What it is for. */
  purpose: string;
}

type Read = (path: string) => Promise<string>;

const mark = 'name="generator" content="Copilot PR Review"';

const docsTools: [name: string, sign: RegExp][] = [
  ['MkDocs', /^(docs\/(.+\/)?)?mkdocs\.ya?ml$/],
  ['Docusaurus', /^([^/]+\/)?docusaurus\.config\.[cm]?[jt]s$/],
  ['Sphinx', /^docs\/(.+\/)?conf\.py$/],
  ['Jekyll', /^(docs\/)?_config\.ya?ml$/],
  ['VitePress', /^docs\/\.vitepress\//],
  ['VuePress', /^docs\/\.vuepress\//],
  ['Hugo', /^docs\/(.+\/)?hugo\.(toml|ya?ml|json)$/],
  ['Astro', /^docs\/(.+\/)?astro\.config\.[cm]?[jt]s$/],
  ['Eleventy', /^docs\/(\.eleventy\.js|eleventy\.config\.[cm]?js)$/],
  ['Mintlify', /^docs\/(docs|mint)\.json$/],
  ['mdBook', /^(docs\/)?book\.toml$/],
  ['GitBook', /^(docs\/)?\.gitbook\.yaml$/],
  ['Antora', /^docs\/(.+\/)?antora\.yml$/],
  // Somebody made a website by hand.
  ['', /^docs\/(index\.html?|CNAME)$/],
];

/** Answers the first questions of the setup check. The paths start at the top of the repository. */
export async function inspectDocs(paths: string[], read: Read): Promise<DocsFolder> {
  if (!paths.some(path => path.startsWith('docs/'))) {
    return { kind: 'missing' };
  }
  const isOurs = paths.includes('docs/index.html')
    ? isOwnWebsite(await read('docs/index.html'))
    : paths.includes('docs/site/viewer.js');
  if (isOurs) {
    return { kind: 'ours' };
  }
  for (const [tool, pattern] of docsTools) {
    const sign = paths.find(path => pattern.test(path));
    if (sign) {
      return { kind: 'other', tool, sign };
    }
  }
  return { kind: 'undecided' };
}

/** Whether a website is one that this extension made. It is recognized by its index.html. */
export function isOwnWebsite(html: string): boolean {
  return html.includes(mark);
}

/**
 * Finds out which files a website in the docs folder still needs. All paths start at the top of the repository. The
 * site is what the extension brings along, and the name is for the start page.
 */
export async function findMissing(paths: string[], read: Read, site: NewFile[], name: string): Promise<MissingFile[]> {
  const missing: MissingFile[] = [];
  const isThere = ({ path }: { path: string }) => paths.includes(`docs/${path}`);
  const add = ({ path, content }: NewFile, purpose: string) =>
    missing.push({ path: `docs/${path}`, content, purpose });

  const pages = await readPages(paths, read);
  if (pages.length === 0) {
    const start = { path: 'README.md', title: `${name} docs` };
    const content = `# ${start.title}\n\nWrite here what ${name} is, and who these pages are for.\n`;
    add({ ...start, content }, 'The start page, which you can edit');
    pages.push(start);
  }
  const menu = { path: 'SUMMARY.md', content: makeMenu(pages) };
  if (!isThere(menu)) {
    add(menu, 'The menu, made from your folders and page titles');
  }

  const version = paths.includes('docs/site/version.txt') ? await read('docs/site/version.txt') : '';
  const needsScripts = !hasCurrentScripts(file => isThere({ path: file }), version, site);
  for (const file of site) {
    if (isScript(file) ? needsScripts : !isThere(file)) {
      add(file, purposes[file.path] ?? 'Scripts and styles that turn Markdown into pages and charts');
    }
  }
  return missing;
}

const purposes: Record<string, string> = {
  'index.html': 'The page that GitHub Pages opens first',
  '.nojekyll': 'Tells GitHub Pages to serve the files as they are',
};

/** Whether a file of the website is always the same, so that a newer version of it can simply take its place. */
export function isScript({ path }: { path: string }): boolean {
  return path.startsWith('site/');
}

/** Whether a website has all scripts, and none that are older than the ones that the extension brings along. */
export function hasCurrentScripts(isThere: (path: string) => boolean, version: string, site: NewFile[]): boolean {
  const own = site.find(({ path }) => path === 'site/version.txt')!.content;
  const age = version.trim().localeCompare(own.trim(), 'en', { numeric: true });
  // Somebody else can have a newer version of this extension. What that has added stays.
  return age > 0 || (age === 0 && site.filter(isScript).every(({ path }) => isThere(path)));
}

/** Finds the pages that the menu doesn't lead to. */
export async function findUnlisted(paths: string[], read: Read): Promise<Page[]> {
  if (!paths.includes('docs/SUMMARY.md')) {
    return [];
  }
  const listed = readMenu(await read('docs/SUMMARY.md'));
  return (await readPages(paths, read)).filter(({ path }) => !listed.includes(path));
}

/** Reads the titles of all pages in the docs folder. */
export async function readPages(paths: string[], read: Read): Promise<Page[]> {
  const pages = paths.filter(path => path.startsWith('docs/')).map(path => path.slice('docs/'.length)).filter(isPage);
  return Promise.all(pages.map(async path => ({ path, title: titleOf(await read(`docs/${path}`), path) })));
}

/** Whether a path in the docs folder is a page. The menu is a Markdown file too, but not a page of its own. */
export function isPage(path: string): boolean {
  return /\.md$/i.test(path) && path !== 'SUMMARY.md';
}

/** Finds the title of a page: in the settings at its top, in its first heading, or else in the name of its file. */
export function titleOf(markdown: string, path: string): string {
  // Some editors put an invisible character at the start of a file.
  const settings = /^\uFEFF?(?:---\r?\n[^]*?\n---\s*\n)?/.exec(markdown)![0];
  const setting = /^title: *(["']?)(.+?)\1 *\r?$/m.exec(settings)?.[2] ?? '';
  const headings = withoutCode(markdown.slice(settings.length)).matchAll(
    /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*\r?$|^(\S.*)\r?\n(?:=+|--+)[ \t]*\r?$|<h1[^>]*>([^]*?)<\/h1>/gm,
  );
  const titles = [setting, ...[...headings].map(([, usual, underlined, html]) => usual ?? underlined ?? html)];
  return titles.map(asLinkText).find(Boolean) ?? basename(path, '.md');
}

/** Takes out what can't be in the text of a link: pictures, other links and HTML. */
function asLinkText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)|<[^>]*>/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[[\]]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Finds the pictures and videos that a page shows. Their paths start in the docs folder, like the one of the page. */
export function findPictures(markdown: string, path: string): string[] {
  const addresses = withoutCode(markdown).matchAll(
    /!\[[^\]]*\]\(\s*<?([^)\s>]+)|<(?:img|video|source)\s[^>]*?src=["']([^"']+)|^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)/gim,
  );
  return [...addresses]
    .flatMap(([, inline, html, reference]) => resolveLink(inline ?? html ?? reference, path) ?? [])
    // A reference can also lead to other files. Those stay on GitHub.
    .filter(picture => /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico|mp4|webm|mov)$/i.test(picture));
}

/** Makes a menu from the folders and titles of pages. */
export function makeMenu(pages: Page[]): string {
  const lines = ['# Contents', '', '<!-- This is the menu of the website. You can change the order, the names and the groups. -->', ''];
  let open: string[] = [];
  for (const { path, title } of pages.toSorted((a, b) => inMenuOrder(a.path, b.path))) {
    const folders = path.split('/').slice(0, -1);
    const isNew = folders.map((_, depth) => folders.slice(0, depth + 1).join('/') !== open.slice(0, depth + 1).join('/'));
    for (const [depth, folder] of folders.entries()) {
      if (isNew[depth]) {
        lines.push(`${'  '.repeat(depth)}- ${folder}`);
      }
    }
    open = folders;
    lines.push(`${'  '.repeat(folders.length)}- ${linkTo({ path, title })}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Lists the pages that a menu leads to. */
export function readMenu(menu: string): string[] {
  return [...menu.matchAll(/\]\(\s*<?([^)\s>]+)/g)].flatMap(([, address]) => resolveLink(address, '') ?? []).filter(isPage);
}

/** Adds pages to a menu that somebody may have changed by hand. Each one goes after the last page of its folder. */
export function addToMenu(menu: string, pages: Page[]): string {
  const lineBreak = /\r?\n/.exec(menu)?.[0] ?? '\n';
  const lines = menu.trimEnd().split(lineBreak);
  const indentOf = (line: string) => /^\s*/.exec(line)![0].length;
  for (const page of pages) {
    const folder = dirname(page.path);
    const last = lines.findLastIndex(line => readMenu(line).some(path => dirname(path) === folder));
    if (last >= 0) {
      const [start] = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(lines[last]) ?? ['- '];
      const next = lines.findIndex((line, index) => index > last && indentOf(line) <= indentOf(lines[last]));
      lines.splice(next < 0 ? lines.length : next, 0, start + linkTo(page));
    } else if (folder === '.') {
      lines.push(`- ${linkTo(page)}`);
    } else {
      lines.push(`- ${folder}`, `  - ${linkTo(page)}`);
    }
  }
  return lines.join(lineBreak) + lineBreak;
}

function linkTo({ path, title }: Page): string {
  return `[${title}](${path.split('/').map(encodeURIComponent).join('/')})`;
}

/** Pages come before folders, and the start page of a folder comes first. */
function inMenuOrder(a: string, b: string): number {
  const [first, second] = [a.split('/'), b.split('/')];
  const depth = first.findIndex((name, index) => name !== second[index]);
  const rank = (path: string[]) => (path.length > depth + 1 ? 2 : /^(readme|index)\.md$/i.test(path[depth]) ? 0 : 1);
  return rank(first) - rank(second) || first[depth].localeCompare(second[depth], 'en', { numeric: true });
}

/** Finds the file that a link on a page leads to. Returns undefined when it isn't in the docs folder. */
function resolveLink(address: string, page: string): string | undefined {
  const base = 'https://docs.invalid/docs/';
  const url = URL.parse(address, base + page);
  try {
    return url?.href.startsWith(base) ? decodeURIComponent(url.pathname.slice('/docs/'.length)) : undefined;
  } catch {
    // It has a percent sign that means nothing.
    return undefined;
  }
}

function withoutCode(markdown: string): string {
  return markdown.replace(/^ {0,3}(`{3,}|~{3,})[^]*?^ {0,3}\1/gm, '');
}
