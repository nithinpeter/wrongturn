/**
 * Keeps the docs true: every page compiles as MDX, is in the navigation and
 * links to pages that exist, and the quickstart's files typecheck against the
 * built library.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { compile } from '@mdx-js/mdx';

const docs = resolve(import.meta.dirname, '../docs');
const problems = [];

const pages = readdirSync(docs, { recursive: true })
  .filter((name) => name.endsWith('.mdx'))
  .map((name) => name.slice(0, -'.mdx'.length));
const listed = JSON.parse(readFileSync(join(docs, 'nav.json'), 'utf8')).flatMap(({ pages }) => pages);

for (const page of pages) if (!listed.includes(page)) problems.push(`${page}: not in nav.json`);
for (const page of listed) if (!pages.includes(page)) problems.push(`nav.json: no page ${page}`);

// The skills that ship with the package: agents find them by name and description.
const skills = resolve(docs, '../packages/core/skills');
for (const file of readdirSync(skills, { recursive: true }).filter((name) => name.endsWith('.md'))) {
  const text = readFileSync(join(skills, file), 'utf8');
  if (file.endsWith('SKILL.md')) {
    const name = text.match(/^---\nname: (\S+)\ndescription: \S.{0,1000}\n---\n/)?.[1];
    if (name !== dirname(file)) problems.push(`${file}: needs its directory as name, and a description`);
  }
  for (const [, target] of text.matchAll(/\]\(([^)#:]+)\)/g)) {
    if (!existsSync(join(skills, dirname(file), target))) problems.push(`${file}: broken link ${target}`);
  }
}

for (const page of pages) {
  const file = join(docs, `${page}.mdx`);
  const [, frontmatter = '', body = ''] =
    readFileSync(file, 'utf8').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];

  for (const field of ['title', 'description']) {
    if (!new RegExp(`^${field}: \\S`, 'm').test(frontmatter)) problems.push(`${page}: no ${field}`);
  }
  for (const [, target] of body.matchAll(/\]\((\.[^)#]+)/g)) {
    if (!existsSync(join(dirname(file), target))) problems.push(`${page}: broken link ${target}`);
  }
  await compile(body).catch((error) => problems.push(`${page}: ${error.message}`));
}

// Inside an example, so that imports resolve to the workspace's packages.
const scratch = resolve(docs, '../examples/support-agent/.quickstart');
const quickstart = readFileSync(join(docs, 'quickstart.mdx'), 'utf8');
rmSync(scratch, { recursive: true, force: true });

for (const [, path, code] of quickstart.matchAll(/```ts title="([^"]+)"\n([\s\S]*?)```/g)) {
  mkdirSync(dirname(join(scratch, path)), { recursive: true });
  writeFileSync(join(scratch, path), code);
}
writeFileSync(
  join(scratch, 'tsconfig.json'),
  JSON.stringify({ extends: '../../../tsconfig.base.json', include: ['src/**/*', 'evals/**/*'] })
);
const { status, stdout } = spawnSync('pnpm', ['exec', 'tsc', '-p', scratch], { encoding: 'utf8' });
if (status !== 0) problems.push(`quickstart does not typecheck:\n${stdout}`);
rmSync(scratch, { recursive: true, force: true });

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${pages.length} pages in ${relative(process.cwd(), docs)} are fine.`);
