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
