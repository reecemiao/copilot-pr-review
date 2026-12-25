import { compareLines } from '../webview/compareLines.ts';
import { fenceFor, readObjects } from './findings.ts';
import type { NewFile } from './gitHubFiles.ts';
import type { DocsEdit } from './messages.ts';

/** The pages of the docs, by their paths. */
export type Pages = Map<string, string>;

/** Whether a file belongs to the docs. The menu of the docs website doesn't, because the extension looks after it. */
export function isDocsPage(path: string): boolean {
  return /^(docs\/.+|readme)\.(md|mdx|rst|adoc)$/i.test(path) && path !== 'docs/SUMMARY.md';
}

/** Reads the answer that the prompt asks for, and checks every edit against the pages. */
export function readEdits(
  answer: string,
  pages: Pages,
): { edits: DocsEdit[]; summary: string; unplaced: number; isComplete: boolean } {
  const edits: DocsEdit[] = [];
  let summary = '';
  let unplaced = 0;
  let isComplete = true;
  for (const object of readObjects(answer)) {
    const { file, old = '', new: after, reason } = object ?? {};
    if ([file, old, after, reason].every(text => typeof text === 'string')) {
      const edit = placeEdit({ path: file, before: old, after, reason } as DocsEdit, pages);
      if (edit) {
        edits.push(edit);
      } else {
        unplaced++;
      }
    } else if (typeof object?.summary === 'string') {
      summary = object.summary;
    } else {
      isComplete = false;
    }
  }
  return { edits, summary, unplaced, isComplete: isComplete && summary !== '' };
}

/** Finds the place of an edit. Returns undefined when there is none, or no single one. */
function placeEdit({ path, before, after, reason }: DocsEdit, pages: Pages): DocsEdit | undefined {
  const text = pages.get(path);
  if (!before.trim()) {
    const isNew = text === undefined && isDocsPage(path) && path.startsWith('docs/') && !path.includes('..');
    return isNew && after.trim() ? { path, reason, before: '', after: `${after.trim()}\n` } : undefined;
  }
  // Copilot may have changed the line breaks and the spaces.
  const words = before.trim().split(/\s+/).map(word => word.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  const found = [...(text ?? '').matchAll(new RegExp(words.join('\\s+'), 'g'))];
  return found.length === 1 ? { path, reason, before: found[0][0], after: after.trim() } : undefined;
}

/** Makes the new versions of the pages. */
export function applyEdits(edits: DocsEdit[], pages: Pages): NewFile[] {
  return [...new Set(edits.map(({ path }) => path))].map(path => {
    const text = pages.get(path) ?? '';
    const lineBreak = /\r?\n/.exec(text)?.[0] ?? '\n';
    const changes = edits
      .filter(edit => edit.path === path)
      .map(({ before, after }) => ({ start: text.indexOf(before), end: text.indexOf(before) + before.length, after }))
      .sort((a, b) => a.start - b.start);
    let content = '';
    let position = 0;
    for (const { start, end, after } of changes) {
      if (start < 0) {
        throw new Error(`${path} has changed, so this edit doesn’t fit anymore. Check the docs again.`);
      }
      if (start < position) {
        throw new Error(`Two of the selected edits change the same passage in ${path}. Select only one of them.`);
      }
      content += text.slice(position, start) + after.replace(/\r?\n/g, lineBreak);
      position = end;
    }
    return { path, content: content + text.slice(position) };
  });
}

/** Writes a comment about edits for the author of the pull request. */
export function writeComment(edits: DocsEdit[], addressOf: (path: string) => string): string {
  const parts = edits.map(({ path, reason, before, after }) => {
    if (!before) {
      const fence = fenceFor(after);
      const page = `${fence}md\n${after.trimEnd()}\n${fence}`;
      return `**A new page, ${path}**: ${reason}\n\n<details>\n<summary>Show the page</summary>\n\n${page}\n\n</details>`;
    }
    const lines = compareLines(before, after).map(({ kind, text }) => ({ added: '+ ', removed: '- ', unchanged: '  ' })[kind] + text);
    const fence = fenceFor(lines.join('\n'));
    return `**[${path}](${addressOf(path)})**: ${reason}\n\n${fence}diff\n${lines.join('\n')}\n${fence}`;
  });
  return ['The docs may need an edit because of this pull request:', ...parts].join('\n\n');
}
