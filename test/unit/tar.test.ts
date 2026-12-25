import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTar } from '../../src/tar.ts';

/** Makes an entry the way Git does: a header, then the content, both filled up to whole blocks. */
function entry(name: string, content = '', { type = '0', prefix = '' } = {}): Buffer {
  const text = Buffer.from(content);
  const blocks = Buffer.alloc(512 + Math.ceil(text.length / 512) * 512);
  blocks.write(name, 0);
  blocks.write(text.length.toString(8).padStart(11, '0'), 124);
  blocks.write(type, 156);
  blocks.write(prefix, 345);
  text.copy(blocks, 512);
  return blocks;
}

async function read(archive: Buffer, chunkSize: number): Promise<[string, string][]> {
  const chunks = (async function* () {
    for (let start = 0; start < archive.length; start += chunkSize) {
      yield archive.subarray(start, start + chunkSize);
    }
  })();
  const files: [string, string][] = [];
  for await (const { path, content } of readTar(chunks)) {
    files.push([path, content.toString()]);
  }
  return files;
}

const end = Buffer.alloc(1024);

test('reads files, however the archive arrives', async () => {
  const long = `shop-1a2b3c4/${'deep/'.repeat(40)}größe.ts`;
  const archive = Buffer.concat([
    entry('pax_global_header', '52 comment=1a2b3c4\n', { type: 'g' }),
    entry('shop-1a2b3c4/', '', { type: '5' }),
    entry('shop-1a2b3c4/README.md', '# Shop\n'),
    entry('shop-1a2b3c4/empty.txt'),
    entry('shop-1a2b3c4/block.txt', 'x'.repeat(512)),
    entry('shop-1a2b3c4/link', '', { type: '2' }),
    entry('1a2b3c4.paxheader', `${Buffer.byteLength(long) + 11} path=${long}\n`, { type: 'x' }),
    entry('1a2b3c4.data', 'size();\n'),
    entry('orders.ts', 'export {};\n', { prefix: 'shop-1a2b3c4/src' }),
    end,
  ]);
  const files = [
    ['shop-1a2b3c4/README.md', '# Shop\n'],
    ['shop-1a2b3c4/empty.txt', ''],
    ['shop-1a2b3c4/block.txt', 'x'.repeat(512)],
    [long, 'size();\n'],
    ['shop-1a2b3c4/src/orders.ts', 'export {};\n'],
  ];
  for (const chunkSize of [1, 500, 512, 1_000_000]) {
    assert.deepEqual(await read(archive, chunkSize), files, `in chunks of ${chunkSize}`);
  }
});

test('notices when an archive breaks off', async () => {
  const archive = Buffer.concat([entry('a.ts', 'a();'), entry('b.ts', 'b();')]);
  await assert.rejects(read(archive, 100), { message: 'The archive broke off.' });
  await assert.rejects(read(archive.subarray(0, 700), 100), { message: 'The archive broke off.' });
});
