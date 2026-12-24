// What the extension and the page in the review tab tell each other. The page runs outside of VS Code's extension
// host, so nothing in here may depend on that.
import type { Finding } from './findings.ts';
import type { Decision } from './pullRequest.ts';

/** Everything that the page shows. */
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

export type MessageFromPage = { type: 'openDiff'; finding: number } | { type: 'post'; choice: Choice };

export type MessageToPage = { type: 'posted'; url: string } | { type: 'notPosted'; reason: string };
