// What the extension and the pages in its tabs tell each other. The pages run outside of VS Code's extension host, so
// nothing in here may depend on that.
import type { DiffLine } from './diff.ts';
import type { Finding, Guide, Verdict } from './findings.ts';
import type { Decision } from './pullRequest.ts';

/** A comment on GitHub. */
export interface Comment {
  author: string;
  /** Whether it is by the person who looks at it here. */
  isMine: boolean;
  text: string;
  url: string;
}

/** A comment that is still open, with the answers to it. */
export interface OpenComment {
  /** Missing for a comment on the whole pull request. */
  place?: { path: string; line?: number; snippet: DiffLine[] };
  talk: Comment[];
}

/** Everything that the review tab shows. */
export interface Review {
  /** Such as octo/shop#7. */
  name: string;
  url: string;
  title: string;
  author: string;
  /** Whether the person looks at their own pull request. GitHub then takes only comments. */
  isOwn: boolean;
  /** Says which part of the changes this covers, if it isn't everything. */
  scope: string;
  /** Whether people have said something about the pull request before, so that this is only about what is new. */
  hasHistory: boolean;
  /** What to know about how complete the findings are. */
  notes: string[];
  /** The page with the rules of the team, if there are any. */
  rulesUrl?: string;
  /** Only for a large pull request. */
  guide?: ShownGuide;
  findings: Finding[];
  /** The comments that are still open from before. */
  earlier: EarlierComment[];
  summary: string;
}

export interface ShownGuide extends Guide {
  /** The changed files that are in none of its steps. */
  rest: string;
}

export interface EarlierComment extends OpenComment {
  /** Missing when Copilot said nothing about it. */
  verdict?: Verdict;
  canResolve: boolean;
}

/** What the person wants to post. */
export interface Choice {
  decision: Decision;
  body: string;
  /** The picked findings, by their position in the review, with the text as the person left it. */
  comments: { finding: number; body: string }[];
}

export type MessageFromReview =
  | { type: 'openDiff'; finding: number }
  | { type: 'openFile'; path: string }
  /** The person never wants to see such findings again. The rule is as they left it. */
  | { type: 'saveRule'; finding: number; rule: string }
  | { type: 'post'; choice: Choice }
  /** The comment is one of the earlier ones, by its position. */
  | { type: 'resolve'; comment: number }
  /** The person is about to approve, and should know what speaks against it. */
  | { type: 'findProblems' }
  | { type: 'merge' };

export type MessageToReview =
  | { type: 'posted'; url: string }
  | { type: 'notPosted'; reason: string }
  /** Tells in which pull request the rule is. */
  | { type: 'ruleSaved'; finding: number; name: string; url: string }
  | { type: 'ruleNotSaved'; finding: number; reason: string }
  | { type: 'resolved' | 'notResolved'; comment: number }
  | { type: 'problems'; problems: string[] };

/** The comments that wait for an answer from the author of a pull request. */
export interface OpenComments {
  /** Such as octo/shop#7. */
  name: string;
  url: string;
  title: string;
  notes: string[];
  comments: OpenComment[];
}

/** What Copilot drafts for one of them. */
export interface Draft {
  /** The changes that belong together, with the lines that they start at. There are none if the code can stay as it is. */
  fix: (Edit & { line: number })[];
  /** Whether there were more changes, which don't fit the code. */
  isIncomplete: boolean;
  /** Empty if only the author can answer. */
  reply: string;
}

/** A change in a file. */
export interface Edit {
  path: string;
  /** The passage that changes, just as it is in the file. It is empty for a new file. */
  before: string;
  after: string;
}

export type MessageFromOpenComments =
  | { type: 'draft' }
  /** The comments are given by their positions, and the texts are as the person left them. */
  | { type: 'send'; message: string; fixes: { comment: number; after: string[] }[]; replies: { comment: number; text: string }[] }
  | { type: 'merge' };

export type MessageToOpenComments =
  | { type: 'drafted'; drafts: Draft[]; message: string; notes: string[] }
  | { type: 'notDrafted' }
  | { type: 'committed'; url: string; comments: number[] }
  | { type: 'replied'; url: string; comment: number }
  | { type: 'sent' }
  | { type: 'notSent'; reason: string };

/** A change that Copilot proposes for a page of the docs. */
export interface DocsEdit extends Edit {
  /** Why the page needs it. */
  reason: string;
}

/** What Copilot thinks a pull request changes for the docs. */
export interface DocsCheck {
  /** Such as octo/shop#7. */
  name: string;
  url: string;
  title: string;
  author: string;
  notes: string[];
  edits: DocsEdit[];
  summary: string;
  /** Whether there is a docs website with a menu, which gets a link to every new page. */
  hasMenu: boolean;
  /** The branch of the pull request, if somebody can still commit to it. */
  branch?: string;
}

/** The picked edits, by their positions, with the text as the person left it. */
export type PickedEdits = { edit: number; after: string }[];

export type MessageFromDocsCheck =
  | { type: 'commit'; message: string; edits: PickedEdits }
  | { type: 'comment'; edits: PickedEdits };

export type MessageToDocsCheck =
  | { type: 'committed' | 'commented'; url: string; edits: PickedEdits }
  | { type: 'notDone'; reason: string };

/** What the setup check found out about a repository's docs. */
export interface DocsWebsite {
  repository: string;
  /** What the docs folder is for. */
  finding: string;
  /** Whether only the person can tell if the whole folder may be published. */
  isUndecided: boolean;
  /** Where the website goes, if that is clear. */
  place?: WebsitePlace;
  /** Who can read the files once they are published. */
  audience: string;
  /** Everything in the docs folder. */
  files: string[];
  /** What a website in the docs folder still needs. */
  missing: { path: string; purpose: string }[];
  /** The pages that the menu doesn't lead to. */
  notInMenu: string[];
  /** The pages that can go to a branch of their own, and whether they are there already. */
  pages: { path: string; isPublished: boolean }[];
  /** What GitHub Pages does now, and what to choose there. */
  settings: Record<WebsitePlace, string>;
  settingsUrl: string;
}

/** A website can be in the docs folder, or on a branch of its own that has only some of the pages. */
export type WebsitePlace = 'folder' | 'branch';

export type MessageFromDocsWebsite =
  | { type: 'writeFirstDocs' }
  | { type: 'writeNews' }
  | { type: 'addFiles' }
  | { type: 'addToMenu' }
  | { type: 'publish'; pages: string[] };

export type MessageToDocsWebsite =
  | { type: 'done'; result: string; website: DocsWebsite }
  | { type: 'notDone'; reason: string };

/** A pull request that a page mentions by its number, such as #41. */
export interface Source {
  number: number;
  title: string;
  url: string;
}

/** Pages for the docs, the way Copilot wrote them. They can become a pull request. */
export interface DocsDraft {
  repository: string;
  heading: string;
  /** Stands below the heading. */
  subtitle: string;
  notes: string[];
  /** What to know before reading them. */
  intro: string;
  pages: { path: string; text: string }[];
  /** The pull requests that the pages are about, if they are about any. */
  sources: Source[];
  /** What the person finds in the fields for the pull request. */
  title: string;
  body: string;
  branch: string;
  /** Whether the files for a docs website should be part of it. It is missing when that isn't the question. */
  hasWebsite?: boolean;
}

/** The pages are the picked ones, with the text as the person left it. */
export interface MessageFromDocsDraft {
  type: 'open';
  title: string;
  body: string;
  branch: string;
  pages: { path: string; text: string }[];
  hasWebsite: boolean;
}

export type MessageToDocsDraft = { type: 'opened'; name: string; url: string } | { type: 'notOpened'; reason: string };

/** What a person prepares before a pull request is opened. */
export interface NewPullRequest {
  /** The branch with the changes. */
  from: string;
  title: string;
  body: string;
  state: BranchState;
}

/** The part of it that VS Code and Git know better than the page. */
export interface BranchState {
  /** The branch that the changes go into. */
  into: string;
  reviewers: string[];
  /** The first lines of the commit messages. */
  commits: string[];
  notes: string[];
}

export type MessageFromNew =
  | { type: 'chooseBase' }
  | { type: 'chooseReviewers' }
  | { type: 'draft' }
  | { type: 'open'; title: string; body: string; isDraft: boolean };

export type MessageToNew =
  | { type: 'state'; state: BranchState }
  | { type: 'drafted'; title: string; body: string }
  | { type: 'notDrafted' }
  /** The problem is something that went wrong after the pull request was already open. */
  | { type: 'opened'; name: string; url: string; problem?: string }
  | { type: 'notOpened'; reason: string };
