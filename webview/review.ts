// The page in the review tab.
import type { Place } from '../src/diff.ts';
import type { Finding } from '../src/findings.ts';
import type { Choice, EarlierComment, MessageFromReview, MessageToReview, Review } from '../src/messages.ts';
import { describePlace, linkTo, showCode, showComment, showOpenComment } from './comments.ts';
import { byId, element, onMessage, readData, tellExtension } from './dom.ts';

const review = readData<Review>();
const overall = byId<HTMLTextAreaElement>('overall');
const postButton = byId<HTMLButtonElement>('post');
const problems = byId('problems');
const result = byId('result');

/** For each finding, whether it gets posted, and the text as the person left it. */
const controls = review.findings.map(({ title, comment }) => ({
  checkbox: element('input', { type: 'checkbox', ariaLabel: `Post: ${title}`, onchange: showSelected }),
  editor: element('textarea', { value: comment, ariaLabel: `Comment: ${title}`, hidden: true }),
}));

/** For each earlier comment, whether it is still open, and the button that changes that. */
const earlierControls = review.earlier.map(({ verdict, canResolve }, comment) => {
  const state = element('strong', {}, verdict?.isSolved ? 'Looks fixed' : 'Still open');
  const resolve = button('Resolve', () => {
    resolve.disabled = true;
    tellExtension<MessageFromReview>({ type: 'resolve', comment });
  });
  resolve.classList.add('resolve');
  resolve.hidden = !canResolve;
  return { state, resolve };
});

document.querySelector('main')!.append(
  element('h1', {}, element('a', { href: review.url }, review.title)),
  element('p', { className: 'hint' }, `${review.name} by ${review.author}`),
  ...(review.scope ? [element('p', { id: 'scope', className: 'hint' }, review.scope)] : []),
  ...review.notes.map(note => element('p', { className: 'warning' }, note)),
  ...review.findings.flatMap((finding, index) => {
    const isFirstInFile = finding.path !== review.findings[index - 1]?.path;
    return [...(isFirstInFile ? [element('h2', {}, finding.path)] : []), showFinding(finding, index)];
  }),
  ...(review.findings.length
    ? []
    : [element('p', { id: 'nothing' }, review.hasHistory ? 'Copilot found nothing new.' : 'Copilot found no problems.')]),
  ...(review.earlier.length
    ? [element('section', {}, element('h2', {}, 'Still open from before'), ...review.earlier.map(showEarlier))]
    : []),
);
byId('own').hidden = !review.isOwn;
byId('insert-summary').hidden = !review.summary;
byId('insert-summary').onclick = () => addToOverallComment(review.summary);
postButton.onclick = post;
byId('merge').onclick = () => tellExtension<MessageFromReview>({ type: 'merge' });
for (const option of document.querySelectorAll<HTMLInputElement>('[name=decision]')) {
  option.onchange = () => {
    // Nobody should approve before they have seen what speaks against it.
    postButton.disabled = isApproval();
    problems.replaceChildren();
    if (isApproval()) {
      problems.append(element('p', { className: 'hint' }, 'Looking for open problems…'));
      tellExtension<MessageFromReview>({ type: 'findProblems' });
    }
  };
}
setLocked(false);
showSelected();

onMessage<MessageToReview>(message => {
  if (message.type === 'posted') {
    postButton.hidden = true;
    result.replaceChildren('Review posted. ', element('a', { href: message.url }, 'Open it on GitHub'));
  } else if (message.type === 'notPosted') {
    result.textContent = message.reason;
    postButton.textContent = 'Post review';
    setLocked(false);
  } else if (message.type === 'resolved') {
    const { state, resolve } = earlierControls[message.comment];
    state.textContent = 'Resolved';
    resolve.hidden = true;
  } else if (message.type === 'notResolved') {
    earlierControls[message.comment].resolve.disabled = false;
  } else if (message.type === 'problems' && isApproval()) {
    const found = message.problems.map(problem => element('p', { className: 'warning' }, problem));
    const nothing = element('p', { className: 'hint' }, 'No check has failed, and no comment is open.');
    problems.replaceChildren(...(found.length ? found : [nothing]));
    postButton.disabled = false;
  }
});

/** Shows a comment from before, and whether Copilot thinks that it is fixed. */
function showEarlier(comment: EarlierComment, index: number): HTMLElement {
  const { verdict } = comment;
  const { state, resolve } = earlierControls[index];
  return element(
    'article',
    { id: `earlier-${index}`, className: verdict?.isSolved ? 'solved' : 'major' },
    element('header', {}, state, element('span', {}, describePlace(comment)), resolve, linkTo(comment)),
    ...(verdict ? [element('div', { className: 'reason' }, ...showComment(`Copilot: ${verdict.reason}`))] : []),
    ...showOpenComment(comment),
  );
}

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
  const open = button('Open diff', () =>
    tellExtension<MessageFromReview>({ type: 'openDiff', finding: index }),
  );
  open.classList.add('open-diff');
  return element(
    'article',
    article,
    checkbox,
    element('header', {}, ...facts, edit, open),
    element('h3', {}, title),
    showCode(place.snippet, ({ oldLine, newLine }) => {
      const number = (place.side === 'RIGHT' ? newLine : oldLine) ?? 0;
      return number >= place.startLine && number <= place.line;
    }),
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
    decision: decision(),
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
    tellExtension<MessageFromReview>({ type: 'post', choice });
  }
}

function decision(): Choice['decision'] {
  return document.querySelector<HTMLInputElement>('[name=decision]:checked')!.value as Choice['decision'];
}

function isApproval(): boolean {
  return decision() === 'APPROVE';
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
  const controls = 'input, textarea, button:not(.open-diff, .resolve, #merge)';
  for (const control of document.querySelectorAll<HTMLInputElement>(controls)) {
    const isUnavailable = review.isOwn && control.type === 'radio' && control.value !== 'COMMENT';
    control.disabled = isLocked || isUnavailable;
  }
}

function button(label: string, onclick: () => void): HTMLButtonElement {
  return element('button', { className: 'link', onclick }, label);
}
