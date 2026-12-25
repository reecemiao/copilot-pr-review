import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEdits } from '../../src/edits.ts';

const files = new Map([
  ['docs/orders.md', '# Orders\n\nThe export holds all orders.\nIt is a CSV file.\n\n## Limits\n\nOne export a day.\n'],
  ['README.md', '# Shop\r\n\r\nRun it.\r\nRun it.\r\n'],
]);

test('makes the new versions of files', () => {
  const edit = (path: string, before: string, after: string) => ({ path, before, after });
  const changed = applyEdits(
    [
      edit('docs/orders.md', 'One export a day.', 'Two exports\na day.'),
      edit('docs/new.md', '', '# New\n'),
      edit('docs/orders.md', 'The export holds all orders.\n', ''),
      edit('README.md', '# Shop', '# Shop\n\nIt sells $& and $1.'),
    ],
    files,
  );
  assert.deepEqual(changed, [
    { path: 'docs/orders.md', content: '# Orders\n\nIt is a CSV file.\n\n## Limits\n\nTwo exports\na day.\n' },
    { path: 'docs/new.md', content: '# New\n' },
    { path: 'README.md', content: '# Shop\r\n\r\nIt sells $& and $1.\r\n\r\nRun it.\r\nRun it.\r\n' },
  ]);
  const overlap = [edit('docs/orders.md', 'holds all orders.\nIt is', ''), edit('docs/orders.md', 'It is a CSV file.', '')];
  assert.throws(() => applyEdits(overlap, files), /change the same passage in docs\/orders\.md/);
  assert.throws(() => applyEdits([edit('docs/orders.md', 'Gone.', '')], files), /docs\/orders\.md has changed/);
  assert.throws(() => applyEdits([edit('README.md', 'Run it.', '')], files), /README\.md has changed/, 'it is there twice by now');
});
