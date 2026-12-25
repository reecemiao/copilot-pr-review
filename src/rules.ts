// What a team doesn't want to hear about in reviews. The rules are a file in the repository, so they count for everybody,
// and the team can discuss and change them like its code.
import { GitHubError, query, readFile, type RepositoryLocation } from './gitHub.ts';
import { commitFiles, createBranch, deleteBranch } from './gitHubFiles.ts';
import { openPullRequest } from './pullRequest.ts';

export const rulesPath = '.github/review-rules.md';

/** Branches with new rules have this name, and a number if there have been others before. */
const branchName = 'review-rules';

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
  const { main, branches } = await findBranches(location, accessToken);
  const open = branches.find(({ pullRequest }) => pullRequest);
  const names = [branchName, ...branches.map((_, index) => `${branchName}-${index + 2}`)];
  const branch = open?.name ?? names.find(name => !branches.some(branch => branch.name === name))!;
  const parent = open?.commit ?? main.commit;
  const files = [{ path: rulesPath, content: addRule(await readRules(location, accessToken, parent), rule) }];
  if (open) {
    await commitFiles(location, accessToken, { branch, parent, message: 'Add a review rule', details: reason, files });
    return open.pullRequest!;
  }

  await createBranch(location, accessToken, branch, parent);
  try {
    await commitFiles(location, accessToken, { branch, parent, message: 'Add a review rule', details: reason, files });
    const { number, html_url } = await openPullRequest(location, accessToken, {
      title: 'Add review rules',
      body: 'Somebody has clicked **Don’t flag this again** in Copilot PR Review. Every commit says on which finding.\n\nAs soon as this is merged, the rules count in everybody’s reviews of this repository.',
      head: branch,
      base: main.name,
      draft: false,
    });
    return { number, url: html_url };
  } catch (error) {
    // Without a pull request, nobody would ever look at the branch.
    await deleteBranch(location, accessToken, branch).catch(() => {});
    throw error;
  }
}

/** Puts a rule at the end of the others. */
export function addRule(rules: string, rule: string): string {
  const start = '# Review rules\n\nCopilot PR Review follows these rules in everybody’s reviews. You can change them like any other file.';
  const text = rules.trimEnd() || start;
  const isList = /^([-*+] |\s)/.test(text.split('\n').at(-1)!);
  return `${text}\n${isList ? '' : '\n'}- ${rule.replace(/\s+/g, ' ').trim()}\n`;
}

interface Branch {
  name: string;
  commit: string;
  /** The open pull request for this branch, if there is one. */
  pullRequest?: { number: number; url: string };
}

/** Finds the default branch, and the ones that were made for rules. */
async function findBranches(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
): Promise<{ main: Branch; branches: Branch[] }> {
  interface Ref {
    name: string;
    target: { oid: string };
    associatedPullRequests: { nodes: { number: number; url: string }[] };
  }
  const text = `query ($owner: String!, $repo: String!, $name: String!) {
    repository(owner: $owner, name: $repo) {
      defaultBranchRef { ...branch }
      refs(refPrefix: "refs/heads/", query: $name, first: 100) { nodes { ...branch } }
    }
  }
  fragment branch on Ref {
    name target { oid } associatedPullRequests(states: OPEN, first: 1) { nodes { number url } }
  }`;
  const { repository } = await query<{ repository: { defaultBranchRef: Ref; refs: { nodes: Ref[] } } }>(
    origin,
    accessToken,
    text,
    { owner, repo, name: branchName },
  );
  const convert = ({ name, target, associatedPullRequests }: Ref) => ({
    name,
    commit: target.oid,
    pullRequest: associatedPullRequests.nodes[0],
  });
  return {
    main: convert(repository.defaultBranchRef),
    // GitHub also finds branches that only contain the name.
    branches: repository.refs.nodes.map(convert).filter(({ name }) => /^review-rules(-\d+)?$/.test(name)),
  };
}
