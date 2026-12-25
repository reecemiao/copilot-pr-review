import { occursOnce } from './edits.ts';
import { readObjects } from './findings.ts';
import type { Draft, Edit } from './messages.ts';

/** Reads the answer that the prompt asks for: a fix and a reply for each of the comments. */
export function readDrafts(
  answer: string,
  count: number,
  files: Map<string, string>,
): { drafts: Draft[]; message: string; isComplete: boolean } {
  const drafts = Array.from({ length: count }, (): Draft => ({ fix: [], isIncomplete: false, reply: '' }));
  let message: string | undefined;
  let isComplete = true;
  for (const object of readObjects(answer)) {
    const { comment, file, old, new: after, reply, commit } = object ?? {};
    const draft = drafts[Number(comment) - 1];
    if (draft && [file, old, after].every(text => typeof text === 'string')) {
      const text = files.get(file as string) ?? '';
      const edit = placeFix({ path: file, before: old, after } as Edit, text);
      if (edit) {
        const start = text.indexOf(edit.before) + edit.before.search(/\S/);
        draft.fix.push({ ...edit, line: text.slice(0, start).split('\n').length });
      } else {
        draft.isIncomplete = true;
      }
    } else if (draft && typeof reply === 'string') {
      draft.reply = reply.trim();
    } else if (typeof commit === 'string') {
      message = commit.trim();
    } else {
      isComplete = false;
    }
  }
  return { drafts, message: message ?? '', isComplete: isComplete && message !== undefined };
}

/** Finds the code that a fix replaces. Returns undefined when it isn't in the file, or not only once. */
function placeFix({ path, before, after }: Edit, text: string): Edit | undefined {
  const copy = before.replace(/\r?\n/g, /\r?\n/.exec(text)?.[0] ?? '\n');
  const exact = copy.trim() && occursOnce(text, copy) ? { path, before: copy, after } : undefined;
  if (exact && copy.trim().includes('\n') && after.trim()) {
    return exact;
  }
  const place = findLines(text, copy);
  if (!place) {
    return exact;
  }
  const { previous, code, next } = place;
  const rest = after.trim() && fitIndentation(after.trimEnd(), copy, code);
  // A line can also be a part of others. Together with the line breaks around it, it can't. When nothing takes its
  // place, a line break goes, too, so that no empty line stays behind.
  const options = [
    ...(rest ? [{ before: code, after: rest }] : []),
    { before: code + next, after: rest && rest + next },
    { before: previous + code + next, after: previous + (rest && rest + next) },
  ];
  const option = options.find(({ before }) => occursOnce(text, before));
  return option && { path, ...option };
}

/** Finds whole lines, even if Copilot has changed the spaces around them. Returns the line breaks next to them, too. */
function findLines(text: string, copy: string): { previous: string; code: string; next: string } | undefined {
  const lines = copy.trim().split(/\r?\n/).map(line => line.trim().replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  // Looking ahead from the start of each line also finds places that overlap.
  const pattern = `^(?=([ \\t]*${lines.join('[ \\t]*\\r?\\n[ \\t]*')}[ \\t]*)$)`;
  const found = copy.trim() ? [...text.matchAll(new RegExp(pattern, 'gm'))] : [];
  // If there are several, the spaces can tell which one it is.
  const [match] =
    [
      found,
      found.filter(([, code]) => code.trimEnd() === copy.trimEnd()),
      found.filter(([, code]) => code.trimEnd().endsWith(copy.trimEnd())),
    ].find(({ length }) => length === 1) ?? [];
  if (!match) {
    return undefined;
  }
  const [, code] = match;
  const [previous] = /(\r?\n)?$/.exec(text.slice(0, match.index))!;
  const [next] = /^(\r?\n)?/.exec(text.slice(match.index + code.length))!;
  return { previous, code, next };
}

/** Adds the spaces in front of the lines that Copilot has left out, compared with the code in the file. */
function fitIndentation(after: string, copy: string, code: string): string {
  const [own, there, lines] = [copy.replace(/^\s*\n/, ''), code, after].map(text => text.split(/\r?\n/));
  const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];
  const [ownIndent, indent] = [indentOf(own[0]), indentOf(there[0])];
  const missing = indent.endsWith(ownIndent) ? indent.slice(ownIndent.length) : '';
  // Sometimes, only the first line lacks them.
  const isOnlyFirst =
    there.length > 1
      ? there.every((line, index) => index === 0 || !line.trim() || indentOf(line) === indentOf(own[index]))
      : lines.every((line, index) => index === 0 || !line.trim() || line.startsWith(indent));
  return lines.map((line, index) => (line.trim() && (index === 0 || !isOnlyFirst) ? missing + line : line)).join('\n');
}
