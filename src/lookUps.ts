// Lets Copilot look things up in the whole repository, the way it is with a pull request.
import { basename, extname } from 'node:path/posix';
import type { LanguageModelChatTool } from 'vscode';
import { byImportance, isSearchable } from './codeDigest.ts';
import { repositoryUrl, send, type RepositoryLocation } from './gitHub.ts';
import { leaveOutLongest, shorten } from './prompt.ts';
import type { ChangedFile } from './pullRequest.ts';
import { readTar } from './tar.ts';

/** The text files of a repository at a commit, by their paths. */
export type Code = Map<string, Buffer>;

/** Something that Copilot can use before it answers. */
export interface Tool extends LanguageModelChatTool {
  run: (input: Record<string, unknown>) => Promise<string>;
}

export interface LookUps {
  tools: Tool[];
  /** Empty until Copilot looks something up for the first time. */
  code: Code;
  /** Why it couldn't look anything up. */
  problem: string;
}

/** Much more than this could use up the memory that VS Code has for all extensions together. */
const maxSize = 1_000_000_000;

/** Reads the whole repository at a commit. Even for a very large one, that takes less than a minute. */
export async function readCode(
  location: RepositoryLocation,
  accessToken: string,
  commit: string,
  signal: AbortSignal,
): Promise<Code> {
  const { body } = await send(`${repositoryUrl(location)}/tarball/${commit}`, accessToken, { signal });
  const code: Code = new Map();
  let size = 0;
  for await (const { path, content } of readTar(body!.pipeThrough(new DecompressionStream('gzip')))) {
    // Everything is in one folder, which has the name of the repository.
    const name = path.slice(path.indexOf('/') + 1);
    const isText = !content.subarray(0, 8_000).includes(0);
    if (isText && content.length < 1_000_000 && isSearchable(name)) {
      code.set(name, content);
      size += content.length;
    }
    if (size > maxSize) {
      throw new Error('The repository is too large.');
    }
  }
  return code;
}

/**
 * Offers Copilot what it can look up, with room for a number of characters in all. The code is read only when Copilot
 * wants to see something.
 */
export function offerLookUps(read: () => Promise<Code>, room: number, onUse: (what: string) => void): LookUps {
  const limit = limitTo(room);
  let reading: Promise<void> | undefined;
  const look = async (what: string, show: () => string) => {
    onUse(what);
    reading ??= read().then(
      code => void (lookUps.code = code),
      error => void (lookUps.problem = error.message),
    );
    await reading;
    if (lookUps.problem) {
      return "The code can't be read right now. Answer without it, and leave out what you would have to look up.";
    }
    return limit(show());
  };
  const lookUps: LookUps = {
    code: new Map(),
    problem: '',
    tools: [
      {
        name: 'find_text',
        description:
          'Finds a text in all files of the repository, as they are with the pull request, and shows every place with the lines around it. Upper and lower case matter, and a name is found only as a whole word.',
        inputSchema: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: 'The name of a function, a class, a setting or the like, or another text within one line.',
            },
          },
          required: ['text'],
        },
        run: ({ text = '' }) => look(`“${text}”`, () => findText(lookUps.code, String(text))),
      },
      {
        name: 'read_file',
        description: 'Shows a part of a file, as it is with the pull request. It can have up to 200 lines.',
        inputSchema: {
          type: 'object',
          properties: {
            file: { type: 'string', description: 'The path, from the top of the repository.' },
            from: { type: 'integer', description: 'The number of the first line.' },
            to: { type: 'integer', description: 'The number of the last line.' },
          },
          required: ['file', 'from', 'to'],
        },
        run: ({ file, from, to }) => look(`${file}`, () => showPart(lookUps.code, String(file), Number(from), Number(to))),
      },
    ],
  };
  return lookUps;
}

/** Offers Copilot the code of pull requests whose text says too little. There is room for a number of characters in all. */
export function offerChanges(
  read: (number: number) => Promise<ChangedFile[]>,
  room: number,
  onUse: (what: string) => void,
): Tool[] {
  const limit = limitTo(room);
  return [
    {
      name: 'read_changes',
      description: 'Shows what a pull request has changed in the code.',
      inputSchema: {
        type: 'object',
        properties: { number: { type: 'integer', description: 'The number of the pull request.' } },
        required: ['number'],
      },
      run: async ({ number }) => {
        onUse(`#${number}`);
        const files = await read(Number(number)).catch(() => undefined);
        return files ? limit(showChanges(files)) : `The changes of #${number} can't be read. Go by its title and description.`;
      },
    },
  ];
}

/** Lets texts through until there is no room left. Then Copilot has to answer. */
function limitTo(room: number): (text: string) => string {
  return text => {
    if (text.length > room) {
      return 'There is no room left for this. Write your answer now.';
    }
    room -= text.length;
    // Otherwise, Copilot could go on in the middle of an answer that nobody has read.
    return `${text}\n\nLook up more, or write your whole answer now, as described at the top.`;
  };
}

function showChanges(files: ChangedFile[]): string {
  const all = files.map(({ filename, status, patch = '' }) => ({ filename, text: `## ${filename} (${status})\n${patch}` }));
  const shown = leaveOutLongest(all, 6_000);
  const others = all.filter(file => !shown.includes(file)).map(({ filename }) => filename);
  const rest = others.length ? [`Also changed, but too long to show: ${shorten(others, 20)}`] : [];
  return [...shown.map(({ text }) => text), ...rest].join('\n\n');
}

/** Shows where a text is. When there are too many places, it shows the ones in the code of the project first. */
export function findText(code: Code, text: string): string {
  const wanted = text.trim();
  if (!wanted || wanted.includes('\n')) {
    return 'Look for a name, or for another text within one line.';
  }
  const pattern = wanted.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const isWanted = new RegExp(`${/^\w/.test(wanted) ? '(?<!\\w)' : ''}${pattern}${/\w$/.test(wanted) ? '(?!\\w)' : ''}`);
  const files = [...code]
    .filter(([, content]) => content.includes(wanted))
    .map(([path, content]) => {
      const lines = linesOf(content);
      return { path, lines, found: lines.flatMap((line, index) => (isWanted.test(line) ? index + 1 : [])) };
    })
    .filter(({ found }) => found.length)
    .sort(byImportance);
  if (files.length === 0) {
    return `“${wanted}” is in no file, apart from very long ones and those that can hold secrets, which are not searched.`;
  }

  const maxCharacters = 6_000;
  const total = files.reduce((sum, { found }) => sum + found.length, 0);
  let answer = `“${wanted}” is in ${total} lines of ${files.length} files. These lines have ">" after their number.`;
  while (files.length && answer.length < maxCharacters) {
    const { path, lines, found } = files.shift()!;
    const first = found.slice(0, 8);
    const isNear = (line: number) => first.some(place => Math.abs(place - line) <= 3);
    const shown: string[] = [];
    for (const [index, line] of lines.entries()) {
      if (isNear(index + 1)) {
        shown.push(...(shown.length && !isNear(index) ? ['…'] : []), showLine(line, index + 1, found.includes(index + 1)));
      }
    }
    const others = found.slice(first.length);
    answer += `\n\n${path}\n${shown.join('\n')}${others.length ? `\nAlso in the lines ${shorten(others.map(String), 20)}` : ''}`;
  }
  const others = files.map(({ path, found }) => `${path} (${found.length})`);
  return answer + (others.length ? `\n\nAlso in ${shorten(others, 50)}. Look for a longer text to see fewer places.` : '');
}

/** Shows some lines of a file. */
export function showPart(code: Code, path: string, from: number, to: number): string {
  const content = code.get(path);
  if (!content) {
    const nameOf = (path: string) => basename(path, extname(path));
    const similar = [...code.keys()].filter(other => nameOf(other) === nameOf(path));
    return `${path} can't be read, or there is no such file.${similar.length ? ` These have a similar name: ${shorten(similar, 10)}` : ''}`;
  }
  const lines = linesOf(content);
  const start = Math.max(1, from || 1);
  const shown = lines.slice(start - 1, Math.min(to || start + 99, start + 199));
  return `${path} has ${lines.length} lines.\n${shown.map((line, index) => showLine(line, start + index)).join('\n')}`;
}

function linesOf(content: Buffer): string[] {
  return content.toString().split(/\r?\n/);
}

/** Very long lines are usually data, and Copilot needs only their start. */
function showLine(line: string, number: number, isFound = false): string {
  const max = 300;
  return `${number}${isFound ? '>' : '|'}${line.length > max ? `${line.slice(0, max)}…` : line.trimEnd()}`;
}
