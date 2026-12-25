// Turns Markdown into elements, and the charts in it into pictures. Besides the website, the extension uses this to show
// what pages will look like.
import { marked } from './marked.js';

declare const mermaid: {
  initialize: (settings: object) => void;
  render: (id: string, code: string) => Promise<{ svg: string }>;
};

/** A chart, and the place for its picture. */
export interface Chart {
  figure: HTMLElement;
  code: string;
}

let mermaidLoaded: Promise<unknown> | undefined;
let counter = 0;

/** Turns Markdown into elements. They aren't part of the page yet, so nothing in them loads or runs. */
export function parse(markdown: string): { title: string; body: HTMLElement } {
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

/** Makes room for the pictures of charts, where their code is now. */
export function takeOutCharts(body: HTMLElement): Chart[] {
  return [...body.querySelectorAll('pre > code.language-mermaid')].map(code => {
    const figure = element('figure', {});
    code.parentElement!.replaceWith(figure);
    return { figure, code: code.textContent };
  });
}

export async function showCharts(charts: Chart[], theme: 'light' | 'dark'): Promise<void> {
  if (charts.length === 0) {
    return;
  }
  // Most pages have no chart, and this file is by far the largest one.
  mermaidLoaded ??= new Promise((resolve, reject) => {
    const src = new URL('mermaid.js', import.meta.url).href;
    const onerror = () => reject(new Error('mermaid.js can’t be loaded.'));
    document.head.append(element('script', { src, onload: resolve, onerror }));
  });
  for (const { figure, code } of charts) {
    try {
      await mermaidLoaded;
      const settings = { startOnLoad: false, suppressErrorRendering: true, theme: theme === 'dark' ? 'dark' : 'default' };
      mermaid.initialize(settings);
      figure.innerHTML = (await mermaid.render(`chart-${counter++}`, code)).svg;
    } catch (error) {
      // After the first line, Mermaid repeats the code.
      const [reason] = messageOf(error).split('\n');
      const caption = element('figcaption', {}, `This chart can’t be shown. ${reason}`);
      figure.replaceChildren(element('pre', {}, element('code', {}, code)), caption);
    }
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  properties: Partial<HTMLElementTagNameMap[Tag]>,
  ...content: (Node | string)[]
): HTMLElementTagNameMap[Tag] {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...content);
  return node;
}
