/** Finds and imports the project's own files: evals, replays and the config. */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Config } from './define.js';
import { UsageError } from './usage-error.js';

/** `path` is a directory of files ending in `suffix`, or one of them with or without the suffix. */
export function findFiles(root: string, path: string | undefined, suffix: string): string[] {
  const target = resolve(root, path ?? '.');
  const files = [target, `${target}${suffix}`].filter(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile()
  );
  if (!existsSync(target) || !statSync(target).isDirectory()) return files;

  const inside = readdirSync(target, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((found) => !relative(target, found).split(/[\\/]/).includes('node_modules'));

  return [...files, ...inside].sort();
}

function hasDefault(value: unknown): value is { default: unknown } {
  return typeof value === 'object' && value !== null && 'default' in value;
}

async function loadDefault(file: string): Promise<unknown> {
  const loaded: unknown = await import(pathToFileURL(file).href);
  const exported = hasDefault(loaded) ? loaded.default : undefined;
  // In a CommonJS package the import gives module.exports, with the default export inside.
  return hasDefault(exported) ? exported.default : exported;
}

export async function loadDefinition<T extends { type: string }>(
  file: string,
  type: T['type'],
  factory: string
): Promise<T> {
  const loaded = await loadDefault(file);
  if (typeof loaded !== 'object' || loaded === null || !('type' in loaded) || loaded.type !== type) {
    throw new UsageError(`${relative(process.cwd(), file)} must default-export ${factory}(...)`);
  }
  return loaded as T;
}

export async function loadConfig(): Promise<Config> {
  const file = resolve('wrongturn.config.ts');
  if (!existsSync(file)) return {};

  const loaded = await loadDefault(file);
  if (typeof loaded !== 'object' || loaded === null) {
    throw new UsageError('wrongturn.config.ts must default-export defineConfig(...)');
  }
  return loaded;
}
