// Puts everything that the docs website needs into one folder, dist/site. The compiler has already put the viewer there.
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const target = join(root, 'dist', 'site');
const library = (...path: string[]) => join(root, 'node_modules', ...path);
const read = (path: string) => readFileSync(path, 'utf8');

for (const file of ['index.html', 'viewer.css']) {
  copyFileSync(join(import.meta.dirname, file), join(target, file));
}
// The extension's tabs use a part of the website as well, and compiling them leaves this behind.
rmSync(join(target, 'markdown.js.map'), { force: true });
// The comment at the end would make browsers look for a file that isn't there.
writeFileSync(join(target, 'marked.js'), read(library('marked', 'lib', 'marked.esm.js')).replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n'));
copyFileSync(library('mermaid', 'dist', 'mermaid.min.js'), join(target, 'mermaid.js'));

const licenses = ['marked', 'mermaid'].map(name => `${name}.js is ${name}.\n\n${read(library(name, 'LICENSE'))}`);
writeFileSync(join(target, 'licenses.txt'), licenses.join(`\n${'-'.repeat(80)}\n\n`));
const { version } = JSON.parse(read(join(root, 'package.json')));
writeFileSync(join(target, 'version.txt'), `${version}\n`);
