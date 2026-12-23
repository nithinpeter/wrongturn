import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, it } from 'vitest';

import { writeSkillPointers } from '../src/init.js';

const CORE = resolve(import.meta.dirname, '..');

/** A repository with this library installed in `packageDirectory`. */
function repository(packageDirectory = '.'): string {
  const root = mkdtempSync(join(tmpdir(), 'init-'));
  mkdirSync(join(root, '.git'));
  mkdirSync(join(root, packageDirectory, 'node_modules'), { recursive: true });
  symlinkSync(CORE, join(root, packageDirectory, 'node_modules/wrongturn'));
  return root;
}

const target = (pointer: string) => pointer.match(/Read `([^`]+)`/)?.[1] ?? '';

it('points both skill directories at installed files, with their frontmatter', () => {
  const root = repository();
  const written = writeSkillPointers(root);

  expect(written.map(({ path }) => path)).toContain('.claude/skills/setup-evals/SKILL.md');
  expect(written.map(({ path }) => path)).toContain('.agents/skills/setup-evals/SKILL.md');
  for (const { path } of written) {
    const pointer = readFileSync(join(root, path), 'utf8');
    expect(pointer).toContain(`name: ${path.split('/').at(-2)}\ndescription: `);
    expect(existsSync(join(root, target(pointer)))).toBe(true);
  }
});

it('writes to the root of the repository from a package inside it', () => {
  const root = repository('packages/agent');
  const [first] = writeSkillPointers(join(root, 'packages/agent'));
  const pointer = readFileSync(join(root, first!.path), 'utf8');
  expect(target(pointer)).toMatch(/^packages\/agent\/node_modules\/wrongturn\/skills\//);
  expect(existsSync(join(root, target(pointer)))).toBe(true);
});

it('changes nothing the second time, updates its own files and keeps other people’s', () => {
  const root = repository();
  const [ours, theirs] = writeSkillPointers(root, ['skills']);
  const file = join(root, ours!.path);
  const pointer = readFileSync(file, 'utf8');
  expect(writeSkillPointers(root, ['skills']).every(({ outcome }) => outcome === 'unchanged')).toBe(true);

  writeFileSync(file, `${pointer}\nold`);
  writeFileSync(join(root, theirs!.path), 'mine');
  expect(writeSkillPointers(root, ['skills']).slice(0, 2)).toMatchObject([
    { outcome: 'written' },
    { outcome: 'kept' },
  ]);
  expect(readFileSync(file, 'utf8')).toBe(pointer);
  expect(readFileSync(join(root, theirs!.path), 'utf8')).toBe('mine');
});

it('says to install it when it is not', () => {
  const root = mkdtempSync(join(tmpdir(), 'init-'));
  expect(() => writeSkillPointers(root)).toThrow('wrongturn is not installed here');
});
