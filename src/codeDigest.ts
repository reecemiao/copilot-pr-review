// Decides what Copilot gets to read of a whole repository. Most are too large to be read completely.
import { basename } from 'node:path/posix';
import type { RemoteFile } from './gitHubFiles.ts';

export interface SourceFile {
  path: string;
  text: string;
}

/** Files that say what a project is, and how to install, run and test it. */
const aboutProject =
  /^(readme(\.\w+)?|(contributing|install|development|architecture)\b.*|package\.json|pyproject\.toml|setup\.py|requirements([-_](dev|test))?\.txt|pipfile|go\.mod|cargo\.toml|pom\.xml|(build|settings)\.gradle(\.kts)?|.*\.(csproj|sln|slnx|gemspec)|gemfile|composer\.json|mix\.exs|package\.swift|pubspec\.yaml|deno\.jsonc?|makefile|justfile|dockerfile|(docker-)?compose.*\.ya?ml|\.env\.(example|sample|template)|\.nvmrc|\.tool-versions)$/i;

const code =
  /\.([cm]?[jt]sx?|vue|svelte|astro|py|rb|php|go|rs|java|kts?|scala|cs|fs|vb|swift|mm?|cc?|cpp|cxx|hh?|hpp|dart|exs?|erl|clj|hs|ml|lua|r|jl|pl|sh|ps1|sql|proto|graphql|tf|zig)$/i;

/** Files that say little about how the project works. */
const lessImportant =
  /(^|\/)(\..*|tests?|__tests__|specs?|e2e|examples?|samples?|demos?|benchmarks?|fixtures?|mocks?|migrations?|scripts?|tools?)\/|[._-](test|spec|stories|d|config)\.|(^|\/)test_/i;

/** Code that nobody on the project has written by hand. */
const notWrittenHere =
  /(^|\/)(node_modules|vendor|third_party|dist|build|out|target|coverage|generated|__snapshots__)\/|\.min\.|\.(g|pb|generated|designer)\.\w+$/i;

/** Files that can hold passwords or keys. */
const secret =
  /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|key|pfx|p12|jks|keystore|kdbx))$/i;

/** Whether Copilot may look something up in a file. */
export function isSearchable(path: string): boolean {
  return !secret.test(path);
}

/** Puts the code of the project itself before its tests, docs and settings, and before what nobody has written here. */
export function byImportance(a: { path: string }, b: { path: string }): number {
  const rankOf = ({ path }: { path: string }) =>
    notWrittenHere.test(path) ? 2 : !code.test(path) || lessImportant.test(path) ? 1 : 0;
  return rankOf(a) - rankOf(b);
}

/** Picks the files that say the most about a repository, and puts the most important ones first. */
export function pickFiles(files: RemoteFile[], max: number): RemoteFile[] {
  const isAbout = ({ path }: RemoteFile) => aboutProject.test(basename(path)) && depthOf(path) <= 3;
  return files
    .filter(file => !notWrittenHere.test(file.path) && file.size < 1_000_000 && (isAbout(file) || code.test(file.path)))
    .sort(
      (a, b) =>
        weightOf(b.path) - weightOf(a.path) ||
        Number(isAbout(b)) - Number(isAbout(a)) ||
        depthOf(a.path) - depthOf(b.path) ||
        b.size - a.size,
    )
    .slice(0, max);
}

/** How much room a file gets, compared with the others. */
function weightOf(path: string): number {
  if (depthOf(path) === 1 && aboutProject.test(path)) {
    return 15;
  }
  return lessImportant.test(path) ? 1 : 3;
}

function depthOf(path: string): number {
  return path.split('/').length;
}

/** Stands at the end of a file that is only shown in part. */
export const cutMark = '[The rest is left out.]';

/** Makes files fit into a number of characters. Of long ones, only the start stays. */
export function shortenFiles(files: SourceFile[], room: number): SourceFile[] {
  const shown: SourceFile[] = [];
  let needed = 0;
  for (const file of files) {
    // With less room than this, the start of a file wouldn't say much.
    needed += Math.min(file.text.length, 500 * weightOf(file.path));
    if (needed > room) {
      break;
    }
    shown.push(file);
  }
  const lengthWith = (unit: number) =>
    shown.reduce((sum, { path, text }) => sum + Math.min(text.length, unit * weightOf(path)), 0);
  let unit = room;
  while (lengthWith(unit) > room) {
    unit *= 0.95;
  }
  return shown.map(({ path, text }) => {
    const end = unit * weightOf(path);
    return { path, text: text.length <= end ? text : `${text.slice(0, end)}\n${cutMark}` };
  });
}

/** Lists all files. If there isn't enough room, it only counts what is in the fullest folders. */
export function listPaths(paths: string[], room: number): string {
  const own = paths.filter(path => !notWrittenHere.test(path));
  const entries = new Map<string, Set<string>>();
  for (const path of own) {
    const folders = foldersOf(path);
    for (const [index, folder] of folders.entries()) {
      entries.set(folder, (entries.get(folder) ?? new Set()).add(folders[index + 1] ?? path));
    }
  }
  for (let max = 1_000; ; max = Math.floor(max / 2)) {
    const counts = new Map<string, number>();
    for (const path of own) {
      const full = foldersOf(path).find(folder => entries.get(folder)!.size > max);
      counts.set(full ?? path, (counts.get(full ?? path) ?? 0) + 1);
    }
    const list = [...counts].map(([path, count]) => (path.endsWith('/') ? `${path} (${count} files)` : path)).join('\n');
    if (list.length <= room || max === 0) {
      return list.slice(0, room);
    }
  }
}

/** Returns the folders that a file is in, from the top down: "src/" and "src/orders/" for src/orders/export.ts. */
function foldersOf(path: string): string[] {
  return [...path.matchAll(/\//g)].map(({ index }) => path.slice(0, index + 1));
}
