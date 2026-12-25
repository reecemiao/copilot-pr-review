// What the extension and the pages in its tabs tell each other. The pages run outside of VS Code's extension host, so
// nothing in here may depend on that.
import type { Finding } from './findings.ts';
import type { Decision } from './pullRequest.ts';

/** Everything that the review tab shows. */
export interface Review {
  /** Such as octo/shop#7. */
  name: string;
  url: string;
  title: string;
  author: string;
  /** Whether the person looks at their own pull request. GitHub then takes only comments. */
  isOwn: boolean;
  /** What to know about how complete the findings are. */
  notes: string[];
  findings: Finding[];
  summary: string;
}

/** What the person wants to post. */
export interface Choice {
  decision: Decision;
  body: string;
  /** The picked findings, by their position in the review, with the text as the person left it. */
  comments: { finding: number; body: string }[];
}

export type MessageFromReview = { type: 'openDiff'; finding: number } | { type: 'post'; choice: Choice };

export type MessageToReview = { type: 'posted'; url: string } | { type: 'notPosted'; reason: string };

/** A change that Copilot proposes for a page of the docs. */
export interface DocsEdit {
  path: string;
  /** Why the page needs it. */
  reason: string;
  /** The passage that changes, just as it is on the page. It is empty for a new page. */
  before: string;
  after: string;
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
  | { type: 'addFiles' }
  | { type: 'addToMenu' }
  | { type: 'publish'; pages: string[] };

export type MessageToDocsWebsite =
  | { type: 'done'; result: string; website: DocsWebsite }
  | { type: 'notDone'; reason: string };

/** The first docs of a repository, the way Copilot wrote them. */
export interface FirstDocs {
  repository: string;
  notes: string[];
  pages: { path: string; text: string }[];
  /** The description of the pull request. */
  body: string;
  /** Whether the files for a docs website should be part of it. It is missing when there is another website already. */
  hasWebsite?: boolean;
}

/** The pages are the picked ones, with the text as the person left it. */
export interface MessageFromFirstDocs {
  type: 'open';
  title: string;
  body: string;
  branch: string;
  pages: { path: string; text: string }[];
  hasWebsite: boolean;
}

export type MessageToFirstDocs = { type: 'opened'; name: string; url: string } | { type: 'notOpened'; reason: string };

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
