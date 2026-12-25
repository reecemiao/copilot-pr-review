import { compareLines } from './compareLines.ts';
import { element } from './dom.ts';

export interface EditableChange {
  comparison: HTMLElement;
  editor: HTMLTextAreaElement;
  toggle: HTMLButtonElement;
  /** Leads back to the comparison for good. */
  finish: () => void;
}

/** Shows what changes in a text. A click on the button leads to the new text, so that the person can edit it, and back. */
export function editableChange(before: string, after: string, label: string, className: string): EditableChange {
  const editor = element('textarea', { value: after, ariaLabel: label, className, hidden: true });
  const comparison = element('div', { className: `snippet ${className}` }, showChange(before, after));
  const toggle = element('button', { className: 'link' }, 'Edit text');
  let isEditing = false;
  const show = () => {
    editor.hidden = !isEditing;
    comparison.hidden = isEditing;
    comparison.replaceChildren(showChange(before, editor.value));
    toggle.textContent = isEditing ? 'Done' : 'Edit text';
  };
  toggle.onclick = () => {
    isEditing = !isEditing;
    show();
    editor.focus();
  };
  const finish = () => {
    isEditing = false;
    show();
    toggle.hidden = true;
  };
  return { comparison, editor, toggle, finish };
}

function showChange(before: string, after: string): HTMLElement {
  const rows = compareLines(before, after).map(({ kind, text }) =>
    element(
      'tr',
      { className: kind },
      element('td', {}, { added: '+', removed: '-', unchanged: ' ' }[kind]),
      element('td', {}, text),
    ),
  );
  return element('table', {}, element('tbody', {}, ...rows));
}
