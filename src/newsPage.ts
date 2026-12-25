// The page of the docs that tells what is new. This only looks at texts, and knows nothing about GitHub.
import { withoutLinks } from '../webview/mentions.ts';

const covered = /<!-- Covers everything that was merged until (\d{4}-\d\d-\d\dT[\d:.]+Z)\. [^]*?-->/;

/** Finds the page that tells what is new. The paths start at the top of the repository. */
export function findNewsPage(paths: string[]): string {
  return paths.find(path => /^docs\/(what'?s-?new|change-?log|release-?notes)\.md$/i.test(path)) ?? 'docs/whats-new.md';
}

/** Finds out until when a page covers everything. Returns undefined when it doesn't say so. */
export function readCovered(page: string): string | undefined {
  return covered.exec(page)?.[1];
}

/** Returns the newest sections of a page, as an example for the next one. */
export function readNewestSections(page: string): string {
  const start = page.search(/^## /m);
  return start < 0 ? '' : withoutLinks(page.slice(start)).slice(0, 3_000);
}

/** Takes the new section out of Copilot's answer. */
export function readSection(answer: string, today: string): string {
  const text = answer.trim().replace(/^```\w*\n([^]*)\n```$/, '$1').trim();
  const start = text.search(/^## /m);
  return start < 0 ? `## ${today}\n\n${text}` : text.slice(start);
}

/** Puts a section on top of the older ones, and notes until when the page covers everything now. */
export function addSection(page: string, section: string, until: string): string {
  const lineBreak = /\r?\n/.exec(page)?.[0] ?? '\n';
  const text = page.replaceAll('\r', '').trim() || '# What’s new';
  const start = text.search(/^## /m);
  const parts = [
    (start < 0 ? text : text.slice(0, start)).replace(covered, '').trim(),
    `<!-- Covers everything that was merged until ${until}. Copilot PR Review starts there the next time. -->`,
    section.trim(),
    start < 0 ? '' : text.slice(start),
  ];
  return `${parts.filter(Boolean).join('\n\n')}\n`.replaceAll('\n', lineBreak);
}
