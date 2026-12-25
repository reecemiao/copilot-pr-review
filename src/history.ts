// What has been said about a pull request already, so that nobody has to read or decide it twice.
import type * as vscode from 'vscode';

/** Something that somebody has said about a file, or decided against. */
export interface Point {
  path: string;
  text: string;
}

/** Keeps what people have decided against, on this computer. */
export interface Dismissed {
  read: (pullRequest: string) => Point[];
  add: (pullRequest: string, points: Point[]) => void;
}

const maxPullRequests = 100;

export function openDismissed(memory: vscode.Memento): Dismissed {
  const key = 'dismissed';
  const readAll = () => memory.get<Record<string, Point[]>>(key, {});
  return {
    read: pullRequest => readAll()[pullRequest] ?? [],
    add(pullRequest, points) {
      const { [pullRequest]: old = [], ...others } = readAll();
      const isNew = ({ path, text }: Point) => !old.some(point => point.path === path && point.text === text);
      // The newest one goes to the end, and the oldest ones drop out.
      const kept = Object.entries(others).slice(1 - maxPullRequests);
      void memory.update(key, Object.fromEntries([...kept, [pullRequest, [...old, ...points.filter(isNew)]]]));
    },
  };
}

/** Whether a point is one of those that are known already, even if the words are a little different. */
export function isRaised({ path, text }: Point, known: Point[]): boolean {
  return known.some(point => point.path === path && saysTheSame(text, point.text));
}

/** Most words of the shorter text are in the other one, too. Very short texts are alike by chance. */
function saysTheSame(a: string, b: string): boolean {
  const [shorter, longer] = [wordsOf(a), wordsOf(b)].sort((x, y) => x.size - y.size);
  const shared = [...shorter].filter(word => longer.has(word));
  return shorter.size >= 8 && shared.length >= 0.6 * shorter.size;
}

/** The words that say something. Suggested code doesn't, and neither does what tools fold in below their comments. */
function wordsOf(text: string): Set<string> {
  const prose = text
    .replace(/<details>[^]*?<\/details>/g, ' ')
    .replace(/^(`{3,})[^]*?^\1/gm, ' ')
    .replace(/<[^>]+>|https?:\S+/g, ' ');
  return new Set(prose.toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu));
}
