import { alignLines } from '../webview/compareLines.ts';

/** One line of a file's changes. An unchanged line has both numbers. */
export interface DiffLine {
  /** Its number before the change. Added lines have none. */
  oldLine?: number;
  /** Its number after the change. Removed lines have none. */
  newLine?: number;
  text: string;
}

/** A block of changes with a few unchanged lines around it. */
export interface Hunk {
  header: string;
  lines: DiffLine[];
}

/** Where a comment goes. */
export interface Place {
  /** GitHub's names for a file before (LEFT) and after (RIGHT) the change. */
  side: 'LEFT' | 'RIGHT';
  startLine: number;
  line: number;
  /** The lines of the comment, with a few around them. */
  snippet: DiffLine[];
}

/** Reads the changes of one file, in the form in which GitHub's API sends them. */
export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const line of patch.split('\n')) {
    const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (start) {
      oldLine = Number(start[1]);
      newLine = Number(start[2]);
      hunks.push({ header: line, lines: [] });
      continue;
    }
    const text = line.slice(1);
    const lines = hunks.at(-1)?.lines;
    if (line.startsWith('+')) {
      lines?.push({ newLine: newLine++, text });
    } else if (line.startsWith('-')) {
      lines?.push({ oldLine: oldLine++, text });
    } else if (line.startsWith(' ')) {
      lines?.push({ oldLine: oldLine++, newLine: newLine++, text });
    }
    // What is left is git's remark that a file doesn't end with a line break.
  }
  return hunks;
}

/**
 * Finds the code that Copilot quotes. Its line numbers can be wrong, so they only decide between several places
 * with the same code. Returns undefined when the code isn't in the changes.
 */
export function findCode(hunks: Hunk[], code: string, line: number): Place | undefined {
  // Copilot may have copied the number and the sign in front of the code as well.
  return findExactly(hunks, code, line) ?? findExactly(hunks, code.replace(/^\d*\|?[-+ ]/gm, ''), line);
}

function findExactly(hunks: Hunk[], code: string, line: number): Place | undefined {
  if (!code.trim()) {
    return undefined;
  }
  const wanted = code.trim().split('\n').map(withoutSpacing);
  let best: Place | undefined;
  for (const { lines } of hunks) {
    for (const [side, number] of [['RIGHT', 'newLine'], ['LEFT', 'oldLine']] as const) {
      const version = lines.filter(diffLine => diffLine[number]);
      for (let index = 0; index + wanted.length <= version.length; index++) {
        const found = version.slice(index, index + wanted.length);
        const isMatch = found.every(({ text }, offset) => withoutSpacing(text) === wanted[offset]);
        // GitHub wants comments on the new version, unless they are about lines that are gone.
        if (!isMatch || (side === 'LEFT' && found.every(({ newLine }) => newLine))) {
          continue;
        }
        const startLine = found[0][number]!;
        if (!best || Math.abs(startLine - line) < Math.abs(best.startLine - line)) {
          const last = found.at(-1)!;
          const snippet = lines.slice(Math.max(0, lines.indexOf(found[0]) - 3), lines.indexOf(last) + 4);
          best = { side, startLine, line: last[number]!, snippet };
        }
      }
    }
  }
  return best;
}

function withoutSpacing(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Turns the new version of a file back into the old one. */
export function undoPatch(content: string, hunks: Hunk[]): string {
  const lines = content.split('\n');
  for (const hunk of hunks.toReversed()) {
    const added = hunk.lines.filter(({ newLine }) => newLine);
    const removed = hunk.lines.filter(({ oldLine }) => oldLine);
    lines.splice((added[0]?.newLine ?? 1) - 1, added.length, ...removed.map(({ text }) => text));
  }
  return lines.join('\n');
}

/** A file at a commit, and what the pull request has changed in it until then. */
export interface Version {
  text: string;
  patch: string;
}

/**
 * Finds what is new in a file since an earlier version. What came from the main branch in the meantime, by a merge or a
 * rebase, doesn't count, because it isn't part of the pull request.
 */
export function findNewHunks(earlier: Version, now: Version): Hunk[] {
  const [changedBefore, changedNow] = [earlier, now].map(({ patch }) => parsePatch(patch).flatMap(({ lines }) => lines));
  const addedBefore = new Set(changedBefore.filter(({ oldLine }) => !oldLine).map(({ newLine }) => newLine));
  const addedNow = new Set(changedNow.filter(({ oldLine }) => !oldLine).map(({ newLine }) => newLine));
  // The same line can be removed in several places.
  const newlyRemoved = new Map<string, number>();
  const count = (lines: DiffLine[], step: number) =>
    lines
      .filter(({ newLine }) => !newLine)
      .forEach(({ text }) => newlyRemoved.set(text, (newlyRemoved.get(text) ?? 0) + step));
  count(changedNow, 1);
  count(changedBefore, -1);

  let oldLine = 0;
  let newLine = 0;
  const lines = alignLines(earlier.text.split('\n'), now.text.split('\n')).flatMap(({ kind, text }): DiffLine[] => {
    oldLine += kind === 'added' ? 0 : 1;
    newLine += kind === 'removed' ? 0 : 1;
    if (kind !== 'removed') {
      const isNew = kind === 'added' && addedNow.has(newLine);
      return [{ ...(!isNew && { oldLine: newLine }), newLine, text }];
    }
    if (addedBefore.has(oldLine)) {
      return [{ oldLine, text }];
    }
    const left = newlyRemoved.get(text) ?? 0;
    newlyRemoved.set(text, left - 1);
    return left > 0 ? [{ oldLine, text }] : [];
  });
  return cutOut(lines);
}

/** Leaves only the changed lines, with a few around them. */
function cutOut(lines: DiffLine[]): Hunk[] {
  const around = 10;
  const hunks: Hunk[] = [];
  let end = 0;
  for (const [index, { oldLine, newLine }] of lines.entries()) {
    if (oldLine && newLine) {
      continue;
    }
    const start = Math.max(end, index - around);
    if (start > end || hunks.length === 0) {
      hunks.push({ header: '@@ … @@', lines: [] });
    }
    end = index + around + 1;
    hunks.at(-1)!.lines.push(...lines.slice(start, end));
  }
  return hunks;
}
