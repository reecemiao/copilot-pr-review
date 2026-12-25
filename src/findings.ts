import { findCode, parsePatch, type DiffLine, type Place } from './diff.ts';
import type { ChangedFile } from './pullRequest.ts';

const severities = ['critical', 'major', 'minor', 'note'] as const;

/** A line that isn't part of the changes. */
export interface OtherPlace {
  path: string;
  line: number;
  /** The line, with a few around it. */
  snippet: DiffLine[];
}

/** Returns the text of a file, the way it is with the pull request. It is missing if nobody has looked at the code. */
type ReadText = (path: string) => string | undefined;

/** A problem that Copilot found. */
export interface Finding {
  path: string;
  severity: (typeof severities)[number];
  category: string;
  title: string;
  /** What gets posted: Markdown, with the suggested change at the end. */
  comment: string;
  /** Missing when the code that Copilot quotes isn't in the changes. */
  place?: Place;
  /** Code elsewhere that shows the problem, such as a call that doesn't fit anymore. */
  otherPlaces: OtherPlace[];
  /** What would keep Copilot from reporting such problems. */
  rule: string;
}

/** Helps to read a large pull request. */
export interface Guide {
  /** What changes, and why. */
  overview: string;
  /** What to read, in this order. */
  steps: { title: string; files: string[]; risk: string }[];
}

/** Whether Copilot thinks that the changes solve an earlier comment, and why. */
export interface Verdict {
  isSolved: boolean;
  reason: string;
}

export interface Answer {
  guide: Guide;
  findings: Finding[];
  /** By the numbers of the comments in the prompt. */
  verdicts: Map<number, Verdict>;
  summary: string;
  /** False when a part can't be read, or when the answer broke off before the summary at its end. */
  isComplete: boolean;
}

/** Reads the answer that the prompt asks for, and checks every finding against the changes and the rest of the code. */
export function readAnswer(answer: string, files: ChangedFile[], readText: ReadText = () => undefined): Answer {
  const guide: Guide = { overview: '', steps: [] };
  const findings: Finding[] = [];
  const verdicts = new Map<number, Verdict>();
  let summary = '';
  let isComplete = true;
  for (const object of readObjects(answer)) {
    const finding = object && readFinding(object, files, readText);
    if (finding) {
      findings.push(finding);
    } else if (typeof object?.guide === 'string') {
      guide.overview = object.guide;
    } else if (typeof object?.step === 'string' && Array.isArray(object.files)) {
      const { step: title, files: names, risk } = object;
      // Copilot can name a file twice, or make one up.
      const isNew = (name: string) => !guide.steps.some(step => step.files.includes(name));
      const known = new Set(names.filter(name => isNew(name) && files.some(({ filename, patch }) => patch && filename === name)));
      if (known.size) {
        guide.steps.push({ title, files: [...known], risk: typeof risk === 'string' ? risk : '' });
      }
    } else if (typeof object?.isSolved === 'boolean' && typeof object.reason === 'string') {
      verdicts.set(Number(object.about), { isSolved: object.isSolved, reason: object.reason });
    } else if (typeof object?.summary === 'string') {
      summary = object.summary;
    } else {
      isComplete = false;
    }
  }

  // With a guide, the findings are in the order in which people read the files.
  const names = [...guide.steps.flatMap(step => step.files), ...files.map(file => file.filename)];
  const fileOrder = ({ path }: Finding) => (names.includes(path) ? names.indexOf(path) : names.length);
  const lineOrder = ({ place }: Finding) => place?.line ?? Number.MAX_SAFE_INTEGER;
  findings.sort((a, b) => fileOrder(a) - fileOrder(b) || lineOrder(a) - lineOrder(b));
  return { guide, findings, verdicts, summary, isComplete: isComplete && summary !== '' };
}

/** Finds the JSON objects in a text, also when a model spreads them over several lines. A broken one is undefined. */
export function* readObjects(text: string): Generator<Record<string, unknown> | undefined> {
  let start = text.indexOf('{');
  while (start !== -1) {
    const end = findEnd(text, start);
    const object = parse(text.slice(start, end));
    yield object;
    start = text.indexOf('{', object ? end : start + 1);
  }
}

/** Finds the end of an object. Braces inside of strings don't count, because they are part of the code it quotes. */
function findEnd(text: string, start: number): number {
  const stringsAndBraces = /"(?:[^"\\\n]|\\.)*"|[{}]/g;
  stringsAndBraces.lastIndex = start;
  let depth = 0;
  do {
    const [part] = stringsAndBraces.exec(text) ?? [];
    if (!part) {
      return text.length;
    }
    depth += part === '{' ? 1 : part === '}' ? -1 : 0;
  } while (depth > 0);
  return stringsAndBraces.lastIndex;
}

function parse(json: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

function readFinding(object: Record<string, unknown>, files: ChangedFile[], readText: ReadText): Finding | undefined {
  const text = (key: string) => (typeof object[key] === 'string' ? object[key] : '');
  const path = text('file');
  const title = text('title');
  const comment = text('comment');
  if (!path || !title || !comment) {
    return undefined;
  }
  const patch = files.find(file => file.filename === path)?.patch ?? '';
  const line = Number(object.line);
  const place = findCode(parsePatch(patch), text('code'), line);
  // Copilot can also quote code that the pull request doesn't touch.
  const untouched = place ? undefined : findCode([{ header: '', lines: linesOf(readText(path)) }], text('code'), line);
  const otherPlaces: OtherPlace[] = [];
  for (const other of [{ file: path, line: untouched?.startLine }, ...(Array.isArray(object.places) ? object.places : [])]) {
    const found = showPlace(String(other?.file), Number(other?.line), readText);
    const isShown = [{ path, snippet: place?.snippet ?? [] }, ...otherPlaces].some(
      ({ path, snippet }) => path === found?.path && snippet.some(({ newLine }) => newLine === found.line),
    );
    if (found && !isShown && otherPlaces.length < 3) {
      otherPlaces.push(found);
    }
  }
  return {
    path,
    severity: severities.find(severity => severity === text('severity').toLowerCase()) ?? 'note',
    category: text('category'),
    title,
    comment: comment + showSuggestion(text('suggestion'), place),
    place,
    otherPlaces,
    rule: text('rule') || `Don’t report problems like “${title}”.`,
  };
}

/** Returns undefined for a place that Copilot has made up. */
function showPlace(path: string, line: number, readText: ReadText): OtherPlace | undefined {
  const lines = linesOf(readText(path));
  return lines[line - 1]?.text.trim() ? { path, line, snippet: lines.slice(Math.max(0, line - 4), line + 3) } : undefined;
}

function linesOf(text = ''): DiffLine[] {
  return text.split(/\r?\n/).map((text, index) => ({ oldLine: index + 1, newLine: index + 1, text }));
}

/** Returns the line that starts and ends a code block. It has to be longer than any such line in the code itself. */
export function fenceFor(code: string): string {
  return '`'.repeat(Math.max(2, ...Array.from(code.matchAll(/`+/g), ([ticks]) => ticks.length)) + 1);
}

function showSuggestion(suggestion: string, place: Place | undefined): string {
  if (!suggestion.trim()) {
    return '';
  }
  const fence = fenceFor(suggestion);
  // With this word, GitHub offers to apply the change. It can't do that for lines that are gone.
  const language = place?.side === 'RIGHT' ? 'suggestion' : '';
  return `\n\n${fence}${language}\n${suggestion.replace(/\n$/, '')}\n${fence}`;
}
