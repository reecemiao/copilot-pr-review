import { findCode, parsePatch, type Place } from './diff.ts';
import type { ChangedFile } from './pullRequest.ts';

const severities = ['critical', 'major', 'minor', 'note'] as const;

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
}

/** Whether Copilot thinks that the changes solve an earlier comment, and why. */
export interface Verdict {
  isSolved: boolean;
  reason: string;
}

export interface Answer {
  findings: Finding[];
  /** By the numbers of the comments in the prompt. */
  verdicts: Map<number, Verdict>;
  summary: string;
  /** False when a part can't be read, or when the answer broke off before the summary at its end. */
  isComplete: boolean;
}

/** Reads the answer that the prompt asks for, and checks every finding against the changes. */
export function readAnswer(answer: string, files: ChangedFile[]): Answer {
  const findings: Finding[] = [];
  const verdicts = new Map<number, Verdict>();
  let summary = '';
  let isComplete = true;
  for (const object of readObjects(answer)) {
    const finding = object && readFinding(object, files);
    if (finding) {
      findings.push(finding);
    } else if (typeof object?.isSolved === 'boolean' && typeof object.reason === 'string') {
      verdicts.set(Number(object.about), { isSolved: object.isSolved, reason: object.reason });
    } else if (typeof object?.summary === 'string') {
      summary = object.summary;
    } else {
      isComplete = false;
    }
  }

  const names = files.map(file => file.filename);
  const fileOrder = ({ path }: Finding) => (names.includes(path) ? names.indexOf(path) : names.length);
  const lineOrder = ({ place }: Finding) => place?.line ?? Number.MAX_SAFE_INTEGER;
  findings.sort((a, b) => fileOrder(a) - fileOrder(b) || lineOrder(a) - lineOrder(b));
  return { findings, verdicts, summary, isComplete: isComplete && summary !== '' };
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

function readFinding(object: Record<string, unknown>, files: ChangedFile[]): Finding | undefined {
  const text = (key: string) => (typeof object[key] === 'string' ? object[key] : '');
  const path = text('file');
  const title = text('title');
  const comment = text('comment');
  if (!path || !title || !comment) {
    return undefined;
  }
  const patch = files.find(file => file.filename === path)?.patch ?? '';
  const place = findCode(parsePatch(patch), text('code'), Number(object.line));
  return {
    path,
    severity: severities.find(severity => severity === text('severity').toLowerCase()) ?? 'note',
    category: text('category'),
    title,
    comment: comment + showSuggestion(text('suggestion'), place),
    place,
  };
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
