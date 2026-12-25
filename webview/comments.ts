// Shows comments, and the code that they are about.
import type { DiffLine } from '../src/diff.ts';
import type { OpenComment } from '../src/messages.ts';
import { element } from './dom.ts';

/** Shows a comment much like GitHub will. Only code looks different from plain text. */
export function showComment(markdown: string): HTMLElement[] {
  // Splitting at code blocks gives a text, then the fence, the word after it and the code, then the next text.
  const parts = markdown.split(/^(`{3,})(.*)\n([^]*?)\n?^\1 *$/m);
  return parts.flatMap((part, index) => {
    if (index % 4 === 0 && part.trim()) {
      const pieces = part.trim().split(/`([^`\n]+)`/);
      return element('p', {}, ...pieces.map((piece, odd) => (odd % 2 ? element('code', {}, piece) : piece)));
    }
    if (index % 4 === 3) {
      const isSuggestion = parts[index - 1].trim() === 'suggestion';
      const caption = isSuggestion ? [element('figcaption', {}, 'Suggested change')] : [];
      return element('figure', { className: isSuggestion ? 'suggestion' : '' }, ...caption, element('pre', {}, part));
    }
    return [];
  });
}

/** Shows changed code, with the line numbers before and after the change. */
export function showCode(lines: DiffLine[], isCommented: (line: DiffLine) => boolean): HTMLElement {
  const rows = lines.map(line => {
    const { oldLine, newLine, text } = line;
    const kind = !oldLine ? 'added' : !newLine ? 'removed' : 'unchanged';
    return element(
      'tr',
      { className: isCommented(line) ? `${kind} commented` : kind },
      element('td', {}, `${oldLine ?? ''}`),
      element('td', {}, `${newLine ?? ''}`),
      element('td', {}, { added: '+', removed: '-', unchanged: ' ' }[kind]),
      element('td', {}, text),
    );
  });
  return element('div', { className: 'snippet' }, element('table', {}, element('tbody', {}, ...rows)));
}

export function describePlace({ place }: OpenComment): string {
  return place ? `${place.path}${place.line ? `, line ${place.line}` : ''}` : 'On the whole pull request';
}

/** Shows an open comment, with the code in front of it and the answers after it. */
export function showOpenComment({ place, talk }: OpenComment): HTMLElement[] {
  const last = place?.snippet.at(-1);
  return [
    ...(place?.snippet.length ? [showCode(place.snippet, line => line === last)] : []),
    ...talk.flatMap(({ author, text }) => [
      element('h3', {}, author),
      element('div', { className: 'comment' }, ...showComment(text)),
    ]),
  ];
}

export function linkTo({ talk }: OpenComment): HTMLElement {
  return element('a', { href: talk[0].url }, 'Open on GitHub');
}
