import type { NewFile } from './gitHubFiles.ts';
import type { Edit } from './messages.ts';

/** Whether a passage has one clear place in a text. */
export function occursOnce(text: string, passage: string): boolean {
  const start = text.indexOf(passage);
  // Two places can overlap, such as two closing braces in a row of three.
  return start >= 0 && !text.includes(passage, start + 1);
}

/** Makes the new versions of files. */
export function applyEdits(edits: Edit[], files: Map<string, string>): NewFile[] {
  return [...new Set(edits.map(({ path }) => path))].map(path => {
    const text = files.get(path) ?? '';
    const lineBreak = /\r?\n/.exec(text)?.[0] ?? '\n';
    const changes = edits
      .filter(edit => edit.path === path)
      .map(({ before, after }) => {
        const start = !before || occursOnce(text, before) ? text.indexOf(before) : -1;
        return { start, end: start + before.length, after };
      })
      .sort((a, b) => a.start - b.start);
    let content = '';
    let position = 0;
    for (const { start, end, after } of changes) {
      if (start < 0) {
        throw new Error(`${path} has changed, so this edit doesn’t fit anymore. Ask Copilot again.`);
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
