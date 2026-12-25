// Finds out what is new in a pull request since somebody has reviewed it.
import { findNewHunks, parsePatch, type Version } from './diff.ts';
import { get, GitHubError, repositoryUrl, type RepositoryLocation } from './gitHub.ts';
import { readTexts } from './gitHubFiles.ts';
import type { Change } from './prompt.ts';
import type { ChangedFile } from './pullRequest.ts';

/** Returns undefined when GitHub doesn't have the reviewed commit anymore. */
export async function readNewChanges(
  location: RepositoryLocation,
  accessToken: string,
  { base, reviewed, files }: { base: string; reviewed: string; files: ChangedFile[] },
  signal: AbortSignal,
): Promise<Change[] | undefined> {
  const earlierFiles = await readFilesAt(location, accessToken, base, reviewed, signal);
  if (!earlierFiles) {
    return undefined;
  }
  const changed = files.flatMap(file => {
    const earlier = earlierFiles.find(({ filename }) => filename === file.filename);
    return earlier?.sha === file.sha ? [] : { file, earlier };
  });
  const versions = changed.flatMap(({ file, earlier }) => (file.patch && earlier?.patch ? [file, earlier] : []));
  const texts = await readTexts(location, accessToken, versions, signal);
  const versionOf = (file: ChangedFile): Version => ({
    // For a file that is gone, GitHub gives the last version that there was.
    text: file.status === 'removed' ? '' : texts[versions.indexOf(file)],
    patch: file.patch!,
  });
  return changed
    .map(({ file, earlier }) => ({
      file,
      hunks: file.patch && earlier?.patch ? findNewHunks(versionOf(earlier), versionOf(file)) : parsePatch(file.patch ?? ''),
    }))
    // Without a patch, all that is known is that the file has changed.
    .filter(({ file, hunks }) => hunks.length || !file.patch);
}

/** Reads what a pull request has changed until a commit. */
async function readFilesAt(
  location: RepositoryLocation,
  accessToken: string,
  base: string,
  commit: string,
  signal: AbortSignal,
): Promise<ChangedFile[] | undefined> {
  const url = `${repositoryUrl(location)}/compare/${encodeURIComponent(base)}...${commit}`;
  try {
    return (await get<{ files?: ChangedFile[] }>(url, accessToken, signal)).files ?? [];
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
}
