/**
 * Copies ../docs into the site, with links between files turned into links
 * between pages. The copies are not committed: edit docs/, never these.
 * The home page has the root, so docs/index.mdx becomes /introduction/.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';

const source = resolve(import.meta.dirname, '../../docs');
const target = resolve(import.meta.dirname, '../src/content/docs');

const files = readdirSync(source, { recursive: true })
  .map((name) => name.replaceAll('\\', '/'))
  .filter((name) => name.endsWith('.mdx'));

rmSync(target, { recursive: true, force: true });
for (const file of files) {
  const text = readFileSync(join(source, file), 'utf8').replace(
    /\]\((\.[^)#]+)\.mdx(#[^)]*)?\)/g,
    (_, link, hash = '') => {
      const page = posix.join(posix.dirname(file), link);
      return `](/${page === 'index' ? 'introduction' : page}/${hash})`;
    }
  );
  const copy = join(target, file === 'index.mdx' ? 'introduction.mdx' : file);
  mkdirSync(dirname(copy), { recursive: true });
  writeFileSync(copy, text);
}
console.log(`Copied ${files.length} pages.`);
