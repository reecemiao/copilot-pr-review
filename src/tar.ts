/** Reads the files in a tar archive, one after the other. It knows only what is in the archives that Git makes. */
export async function* readTar(archive: AsyncIterable<Uint8Array>): AsyncGenerator<{ path: string; content: Buffer }> {
  const chunks = archive[Symbol.asyncIterator]();
  let rest: Uint8Array = new Uint8Array();
  const take = async (length: number) => {
    const parts: Uint8Array[] = [];
    while (length > 0) {
      if (rest.length === 0) {
        const { value, done } = await chunks.next();
        if (done) {
          throw new Error('The archive broke off.');
        }
        rest = value;
        continue;
      }
      const part = rest.subarray(0, length);
      parts.push(part);
      length -= part.length;
      rest = rest.subarray(part.length);
    }
    return Buffer.concat(parts);
  };

  let longPath = '';
  for (;;) {
    const header = await take(512);
    const field = (start: number, end: number) => header.toString('utf8', start, end).replace(/\0[^]*/, '');
    const name = field(0, 100);
    if (!name) {
      // Empty blocks mark the end.
      return;
    }
    const size = parseInt(field(124, 136), 8);
    const content = (await take(Math.ceil(size / 512) * 512)).subarray(0, size);
    const type = field(156, 157);
    if (type === 'x') {
      // A path that is too long for the header of its file comes in an entry of its own, right before.
      longPath = /^\d+ path=(.*)$/m.exec(content.toString())?.[1] ?? '';
      continue;
    }
    // Everything else is a folder, a link or a remark.
    if (type === '0') {
      yield { path: longPath || [field(345, 500), name].filter(Boolean).join('/'), content };
    }
    longPath = '';
  }
}
