// What a team doesn't want to hear about in reviews. The rules are a file in the repository, so they count for everybody,
// and the team can discuss and change them like its code.
import { GitHubError, readFile, type RepositoryLocation } from './gitHub.ts';
import { commitFiles } from './gitHubFiles.ts';
import { findBranches, findFreeName, propose } from './proposal.ts';

export const rulesPath = '.github/review-rules.md';

/** Returns an empty text when there are no rules. */
export async function readRules(location: RepositoryLocation, accessToken: string, commit = 'HEAD'): Promise<string> {
  // HEAD is the default branch. The rules never come from the pull request itself, because then its author could decide
  // what a reviewer gets to see.
  return readFile(location, accessToken, rulesPath, commit).catch(error => {
    if (error instanceof GitHubError && error.status === 404) {
      return '';
    }
    throw error;
  });
}

/** The rule before. The next one has to wait for it, because both can go to the same branch. */
let last: Promise<unknown> = Promise.resolve();

/** Adds a rule in a pull request. While one with rules is open, further rules go there, too. */
export function saveRule(...rule: Parameters<typeof proposeRule>): ReturnType<typeof proposeRule> {
  const next = last.then(() => proposeRule(...rule));
  last = next.catch(() => {});
  return next;
}

async function proposeRule(
  location: RepositoryLocation,
  accessToken: string,
  rule: string,
  reason: string,
): Promise<{ number: number; url: string }> {
  const { main, branches } = await findBranches(location, accessToken, 'review-rules');
  const open = branches.find(({ pullRequest }) => pullRequest);
  const parent = (open ?? main).commit;
  const files = [{ path: rulesPath, content: addRule(await readRules(location, accessToken, parent), rule) }];
  const commit = { parent, message: 'Add a review rule', details: reason, files };
  if (open) {
    await commitFiles(location, accessToken, { branch: open.name, ...commit });
    return open.pullRequest!;
  }
  const { number, html_url } = await propose(location, location, accessToken, {
    branch: findFreeName('review-rules', branches),
    base: main.name,
    title: 'Add review rules',
    body: 'Somebody has clicked **Don’t flag this again** in Copilot PR Review. Every commit says on which finding.\n\nAs soon as this is merged, the rules count in everybody’s reviews of this repository.',
    ...commit,
  });
  return { number, url: html_url };
}

/** Puts a rule at the end of the others. */
export function addRule(rules: string, rule: string): string {
  const start = '# Review rules\n\nCopilot PR Review follows these rules in everybody’s reviews. You can change them like any other file.';
  const text = rules.trimEnd() || start;
  const isList = /^([-*+] |\s)/.test(text.split('\n').at(-1)!);
  return `${text}\n${isList ? '' : '\n'}- ${rule.replace(/\s+/g, ' ').trim()}\n`;
}
