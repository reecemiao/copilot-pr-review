// The extension uses this as well, for the comments that it posts.

export interface Line {
  kind: 'added' | 'removed' | 'unchanged';
  text: string;
}

/** Compares two versions of a passage. What is the same at its start and end is left out, except for one line. */
export function compareLines(before: string, after: string): Line[] {
  const [old, now] = [before, after].map(text => (text ? text.trimEnd().split(/\r?\n/) : []));
  const shorter = Math.min(old.length, now.length);
  let start = 0;
  while (start < shorter && old[start] === now[start]) {
    start++;
  }
  let end = 0;
  while (end < shorter - start && old.at(-1 - end) === now.at(-1 - end)) {
    end++;
  }
  const mark = (kind: Line['kind'], lines: string[]) => lines.map(text => ({ kind, text }));
  return [
    ...mark('unchanged', old.slice(Math.max(0, start - 1), start)),
    ...mark('removed', old.slice(start, old.length - end)),
    ...mark('added', now.slice(start, now.length - end)),
    ...mark('unchanged', old.slice(old.length - end).slice(0, 1)),
  ];
}
