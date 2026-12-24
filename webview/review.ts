// The page in the review tab. It has no access to VS Code or GitHub, and only exchanges messages with the extension.
import type { Place } from '../src/diff.ts';
import type { Finding } from '../src/findings.ts';
import type { Choice, MessageFromPage, MessageToPage, Review } from '../src/messages.ts';

declare function acquireVsCodeApi(): { postMessage: (message: MessageFromPage) => void };

const extension = acquireVsCodeApi();
const review = JSON.parse(byId('review').textContent!) as Review;
const overall = byId<HTMLTextAreaElement>('overall');
const postButton = byId<HTMLButtonElement>('post');
const result = byId('result');

/** For each finding, whether it gets posted, and the text as the person left it. */
const controls = review.findings.map(({ title, comment }) => ({
  checkbox: element('input', { type: 'checkbox', ariaLabel: `Post: ${title}`, onchange: showSelected }),
  editor: element('textarea', { value: comment, ariaLabel: `Comment: ${title}`, hidden: true }),
}));

document.querySelector('main')!.append(
  element('h1', {}, element('a', { href: review.url }, review.title)),
  element('p', { className: 'hint' }, `${review.name} by ${review.author}`),
  ...review.notes.map(note => element('p', { className: 'warning' }, note)),
  ...review.findings.flatMap((finding, index) => {
    const isFirstInFile = finding.path !== review.findings[index - 1]?.path;
    return [...(isFirstInFile ? [element('h2', {}, finding.path)] : []), showFinding(finding, index)];
  }),
  ...(review.findings.length ? [] : [element('p', {}, 'Copilot found no problems.')]),
);
byId('own').hidden = !review.isOwn;
byId('insert-summary').hidden = !review.summary;
byId('insert-summary').onclick = () => addToOverallComment(review.summary);
postButton.onclick = post;
setLocked(false);
showSelected();

window.addEventListener('message', ({ data }: MessageEvent<MessageToPage>) => {
  if (data.type === 'posted') {
    postButton.hidden = true;
    result.replaceChildren('Review posted. ', element('a', { href: data.url }, 'Open it on GitHub'));
  } else if (data.type === 'notPosted') {
    result.textContent = data.reason;
    postButton.textContent = 'Post review';
    setLocked(false);
  }
});

function showFinding(finding: Finding, index: number): HTMLElement {
  const { severity, category, title, place } = finding;
  const { checkbox, editor } = controls[index];
  const comment = element('div', { className: 'comment' }, ...showComment(finding.comment));
  const facts = [
    element('strong', {}, capitalize(severity)),
    element('span', {}, category),
    element('span', {}, describe(place)),
  ];
  const article = { id: `finding-${index}`, className: severity };

  // GitHub takes comments only on lines of the changes. This one has none, so all it can become is part of the
  // overall comment.
  if (!place) {
    const add = button('Add to overall comment', () => addToOverallComment(`\`${finding.path}\`: ${finding.comment}`));
    return element('article', article, element('header', {}, ...facts, add), element('h3', {}, title), comment);
  }

  const edit = button('Edit comment', () => {
    const isDone = !editor.hidden;
    editor.hidden = isDone;
    comment.hidden = !isDone;
    comment.replaceChildren(...showComment(editor.value));
    edit.textContent = isDone ? 'Edit comment' : 'Done';
    editor.focus();
  });
  editor.oninput = () => {
    // Whoever rewrites a comment wants to post it.
    checkbox.checked = true;
    showSelected();
  };
  const open = button('Open diff', () => extension.postMessage({ type: 'openDiff', finding: index }));
  open.classList.add('open-diff');
  return element(
    'article',
    article,
    checkbox,
    element('header', {}, ...facts, edit, open),
    element('h3', {}, title),
    showSnippet(place),
    comment,
    editor,
  );
}

function describe(place: Place | undefined): string {
  if (!place) {
    return 'Not in the changes';
  }
  const { side, startLine, line } = place;
  const lines = startLine === line ? `line ${line}` : `lines ${startLine}–${line}`;
  return capitalize(side === 'LEFT' ? `removed ${lines}` : lines);
}

function capitalize(text: string): string {
  return text[0].toUpperCase() + text.slice(1);
}

/** Shows the code around a finding, with the line numbers before and after the change. */
function showSnippet({ side, startLine, line, snippet }: Place): HTMLElement {
  const rows = snippet.map(({ oldLine, newLine, text }) => {
    const kind = !oldLine ? 'added' : !newLine ? 'removed' : 'unchanged';
    const number = (side === 'RIGHT' ? newLine : oldLine) ?? 0;
    const isCommented = number >= startLine && number <= line;
    return element(
      'tr',
      { className: isCommented ? `${kind} commented` : kind },
      element('td', {}, `${oldLine ?? ''}`),
      element('td', {}, `${newLine ?? ''}`),
      element('td', {}, { added: '+', removed: '-', unchanged: ' ' }[kind]),
      element('td', {}, text),
    );
  });
  return element('div', { className: 'snippet' }, element('table', {}, element('tbody', {}, ...rows)));
}

/** Shows a comment much like GitHub will. Only code looks different from plain text. */
function showComment(markdown: string): HTMLElement[] {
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

function showSelected(): void {
  const selected = review.findings.flatMap(({ title, severity }, index) =>
    controls[index].checkbox.checked
      ? element('li', { className: severity }, element('a', { href: `#finding-${index}` }, title))
      : [],
  );
  byId('count').textContent = `${selected.length || 'No'} ${selected.length === 1 ? 'finding' : 'findings'} selected`;
  byId('selected').replaceChildren(...selected);
}

function addToOverallComment(text: string): void {
  overall.value = [overall.value.trimEnd(), text].filter(Boolean).join('\n\n');
  overall.focus();
}

function post(): void {
  const choice: Choice = {
    decision: document.querySelector<HTMLInputElement>('[name=decision]:checked')!.value as Choice['decision'],
    body: overall.value.trim(),
    comments: controls.flatMap(({ checkbox, editor }, finding) =>
      checkbox.checked ? { finding, body: editor.value.trim() } : [],
    ),
  };
  const problem = findProblem(choice);
  result.textContent = problem;
  if (!problem) {
    postButton.textContent = 'Posting…';
    setLocked(true);
    extension.postMessage({ type: 'post', choice });
  }
}

/** Says what GitHub would turn down. */
function findProblem({ decision, body, comments }: Choice): string {
  if (comments.some(comment => !comment.body)) {
    return 'A selected comment is empty.';
  }
  return decision === 'APPROVE' || body || comments.length ? '' : 'Select a finding or write an overall comment first.';
}

/** From the moment of posting, the page keeps showing exactly what was posted. */
function setLocked(isLocked: boolean): void {
  for (const control of document.querySelectorAll<HTMLInputElement>('input, textarea, button:not(.open-diff)')) {
    const isUnavailable = review.isOwn && control.type === 'radio' && control.value !== 'COMMENT';
    control.disabled = isLocked || isUnavailable;
  }
}

function button(label: string, onclick: () => void): HTMLButtonElement {
  return element('button', { className: 'link', onclick }, label);
}

function byId<Kind extends HTMLElement>(id: string): Kind {
  return document.getElementById(id) as Kind;
}

/** Makes an element. Strings always become plain text, so nothing from GitHub or Copilot can act as HTML. */
function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  properties: Partial<HTMLElementTagNameMap[Tag]>,
  ...content: (Node | string)[]
): HTMLElementTagNameMap[Tag] {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...content);
  return node;
}
