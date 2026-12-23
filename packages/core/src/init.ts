/**
 * Lets a coding agent find the skills in this package. Agents look for skills in
 * the project, not in `node_modules`, so this writes short pointers that send
 * them to the installed files. An upgrade then changes the skills and not the project.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { UsageError } from './usage-error.js';

/** Claude Code reads the first. Codex, Cursor, Copilot, Gemini CLI and most others read the second. */
export const SKILL_DIRECTORIES = ['.claude/skills', '.agents/skills'];

/** Marks a file as ours, so a later `init` may update it. */
const MARKER = '<!-- Written by `wrongturn init`. -->';

export interface WrittenSkill {
  /** Relative to the project's root. */
  path: string;
  outcome: 'written' | 'unchanged' | 'kept';
}

/** `start` and every directory above it. */
function ancestors(start: string): string[] {
  const parent = dirname(start);
  return parent === start ? [start] : [start, ...ancestors(parent)];
}

function pointerTo(skill: string, frontmatter: string): string {
  return `---
${frontmatter}
---

${MARKER}

Read \`${skill}\` and follow it. The path starts at the root of this repository. Paths inside that file start at its own directory.

If it is not there, install the project's dependencies first.
`;
}

/** Writes a pointer to each skill at the root of the repository, or in `cwd` when there is none. */
export function writeSkillPointers(cwd: string, directories = SKILL_DIRECTORIES): WrittenSkill[] {
  const above = ancestors(resolve(cwd));
  const holder = above.find((directory) => existsSync(join(directory, 'node_modules/wrongturn/skills')));
  if (!holder) {
    throw new UsageError('wrongturn is not installed here. Run: npm install --save-dev wrongturn');
  }

  const root = above.find((directory) => existsSync(join(directory, '.git'))) ?? resolve(cwd);
  const skills = join(holder, 'node_modules/wrongturn/skills');

  return directories.flatMap((directory) =>
    readdirSync(skills).map((name): WrittenSkill => {
      const source = join(skills, name, 'SKILL.md');
      const frontmatter = readFileSync(source, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
      const pointer = pointerTo(relative(root, source).replaceAll('\\', '/'), frontmatter);

      const path = join(directory, name, 'SKILL.md');
      const target = join(root, path);
      const existing = existsSync(target) ? readFileSync(target, 'utf8') : undefined;
      if (existing === pointer) return { path, outcome: 'unchanged' };
      if (existing !== undefined && !existing.includes(MARKER)) return { path, outcome: 'kept' };

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, pointer);
      return { path, outcome: 'written' };
    })
  );
}
