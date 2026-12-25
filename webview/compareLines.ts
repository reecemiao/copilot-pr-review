// The extension uses this as well: for the comments that it posts, and to find out what is new in a file.

export interface Line {
  kind: 'added' | 'removed' | 'unchanged';
  text: string;
}

/** Compares two versions of a passage. Of what is the same at its start and end, only one line stays. */
export function compareLines(before: string, after: string): Line[] {
  const [old, now] = [before, after].map(text => (text ? text.trimEnd().split(/\r?\n/) : []));
  const lines = alignLines(old, now);
  const first = lines.findIndex(({ kind }) => kind !== 'unchanged');
  const last = lines.findLastIndex(({ kind }) => kind !== 'unchanged');
  return lines.slice(Math.max(0, first - 1), last + 2);
}

/** Finds out which lines two versions have in common, and which ones only one of them has. */
export function alignLines(old: string[], now: string[]): Line[] {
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
    ...mark('unchanged', old.slice(0, start)),
    ...alignRest(old.slice(start, old.length - end), now.slice(start, now.length - end)),
    ...mark('unchanged', old.slice(old.length - end)),
  ];
}

/**
 * Finds the shortest way from one version to the other, with the algorithm that Git uses, too: E. W. Myers, "An O(ND)
 * Difference Algorithm and Its Variations". The two versions are the sides of a grid. A step to the right removes an old
 * line, a step down adds a new one, and a diagonal step, which costs nothing, keeps a line that both have.
 */
function alignRest(old: string[], now: string[]): Line[] {
  // With more changes than this, the versions have so little in common that it isn't worth the time and the memory.
  const maxChanges = Math.min(3_000, old.length + now.length);
  const center = maxChanges + 1;
  /** How far to the right one gets on each diagonal of the grid. */
  const reached = new Int32Array(2 * center + 1);
  const history: Int32Array[] = [];
  for (let changes = 0; changes <= maxChanges; changes++) {
    history.push(reached.slice(center - changes - 1, center + changes + 2));
    for (let diagonal = -changes; diagonal <= changes; diagonal += 2) {
      let x = comesFromAbove(reached, center, diagonal, changes)
        ? reached[center + diagonal + 1]
        : reached[center + diagonal - 1] + 1;
      while (x < old.length && x - diagonal < now.length && old[x] === now[x - diagonal]) {
        x++;
      }
      reached[center + diagonal] = x;
      if (x >= old.length && x - diagonal >= now.length) {
        return walkBack(old, now, history);
      }
    }
  }
  return [...old.map(text => ({ kind: 'removed' as const, text })), ...now.map(text => ({ kind: 'added' as const, text }))];
}

function comesFromAbove(reached: Int32Array, center: number, diagonal: number, changes: number): boolean {
  const [left, right] = [reached[center + diagonal - 1], reached[center + diagonal + 1]];
  return diagonal === -changes || (diagonal !== changes && left < right);
}

/** Collects the lines on the way that led to the end of both versions. */
function walkBack(old: string[], now: string[], history: Int32Array[]): Line[] {
  const lines: Line[] = [];
  let x = old.length;
  let y = now.length;
  for (let changes = history.length - 1; changes >= 0; changes--) {
    const center = changes + 1;
    const isAdded = comesFromAbove(history[changes], center, x - y, changes);
    const previous = x - y + (isAdded ? 1 : -1);
    const startX = changes ? history[changes][center + previous] : 0;
    const startY = changes ? startX - previous : 0;
    while (x > startX && y > startY) {
      lines.push({ kind: 'unchanged', text: old[--x] });
      y--;
    }
    if (changes) {
      lines.push(isAdded ? { kind: 'added', text: now[--y] } : { kind: 'removed', text: old[--x] });
    }
  }
  return lines.reverse();
}
