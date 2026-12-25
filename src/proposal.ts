// Changes files of a repository through a pull request, so that the team can look at them like at any other change.
import { query, type RepositoryLocation } from './gitHub.ts';
import { commitFiles, createBranch, deleteBranch, type NewFile } from './gitHubFiles.ts';
import { describeHead, openPullRequest } from './pullRequest.ts';

export interface Branch {
  name: string;
  commit: string;
  /** The open pull request for this branch, if there is one. */
  pullRequest?: { number: number; url: string };
}

/** Finds the default branch, and the ones with this name. Behind it, they can have a number. */
export async function findBranches(
  { origin, owner, repo }: RepositoryLocation,
  accessToken: string,
  name: string,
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
    { owner, repo, name },
  );
  const convert = ({ name, target, associatedPullRequests }: Ref) => ({
    name,
    commit: target.oid,
    pullRequest: associatedPullRequests.nodes[0],
  });
  return {
    main: convert(repository.defaultBranchRef),
    // GitHub also finds branches that only contain the name.
    branches: repository.refs.nodes.map(convert).filter(branch => branch.name.replace(/-\d+$/, '') === name),
  };
}

/** Finds a name for a new branch. Many repositories keep the branches of pull requests that are merged. */
export function findFreeName(name: string, taken: Branch[]): string {
  const names = [name, ...taken.map((_, index) => `${name}-${index + 2}`)];
  return names.find(name => !taken.some(branch => branch.name === name))!;
}

interface Proposal {
  /** The new branch, and the commit that it starts from. */
  branch: string;
  parent: string;
  /** The branch that the changes go into. */
  base: string;
  title: string;
  body: string;
  /** The message of the commit. */
  message: string;
  details?: string;
  files: NewFile[];
}

/** Commits files to a new branch, and opens a pull request. For somebody who works in a fork, the fork is the home. */
export async function propose(
  home: RepositoryLocation,
  target: RepositoryLocation,
  accessToken: string,
  { branch, parent, base, title, body, message, details, files }: Proposal,
): Promise<{ number: number; html_url: string }> {
  await createBranch(home, accessToken, branch, parent);
  try {
    await commitFiles(home, accessToken, { branch, parent, message, details, files });
    const head = describeHead(home, target, branch);
    return await openPullRequest(target, accessToken, { title, body, ...head, base, draft: false });
  } catch (error) {
    // Without a pull request, nobody would look at the branch, and it would be in the way for the next try.
    await deleteBranch(home, accessToken, branch).catch(() => {});
    throw error;
  }
}
