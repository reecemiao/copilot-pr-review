// The files of the docs website that aren't pages. The extension brings them along, and "npm run compile" makes them.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repository } from './gitHub.ts';
import type { NewFile } from './gitHubFiles.ts';

/** Reads these files for the website of a repository. If it is partial, only the pages in its menu get published. */
export async function readSite(
  extensionPath: string,
  { origin, owner, repo, defaultBranch }: Repository,
  isPartial: boolean,
): Promise<NewFile[]> {
  const folder = join(extensionPath, 'dist', 'site');
  // The website leads people here for everything that it doesn't have itself.
  const source = `${origin}/${owner}/${repo}/blob/${defaultBranch.split('/').map(encodeURIComponent).join('/')}/docs/`;
  const read = async (name: string) => {
    const content = await readFile(join(folder, name), 'utf8');
    return name === 'index.html'
      ? { path: name, content: fill(content, { source, name: repo, partial: isPartial ? ' data-partial' : '' }) }
      : { path: `site/${name}`, content };
  };
  // It only matters that this file is there. Without it, GitHub Pages would build the website with Jekyll.
  const noJekyll = { path: '.nojekyll', content: 'This file tells GitHub Pages to publish the files here as they are.\n' };
  return [noJekyll, ...(await Promise.all((await readdir(folder)).map(read)))];
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name]);
}
