import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Client, createClient } from '@libsql/client';

const SEED = fileURLToPath(new URL('../../src/seed.ts', import.meta.url));
/** Where `src/seed.ts` writes, relative to the working directory. */
const SEEDED = 'src/mastra/public/data.db';

const directory = mkdtempSync(join(tmpdir(), 'sql-agent-eval-'));
process.on('exit', () => rmSync(directory, { recursive: true, force: true }));

let seeded = false;
let copies = 0;

/** A new database for one run, filled by the project's own seed script outside the project. */
export function freshDatabase(): Client {
  if (!seeded) {
    execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), SEED], { cwd: directory, stdio: 'pipe' });
    seeded = true;
  }
  const path = join(directory, `run-${++copies}.db`);
  copyFileSync(join(directory, SEEDED), path);
  return createClient({ url: `file:${path}` });
}

/** Every table with its definition and rows, to compare before and after. */
export async function contentsOf(db: Client): Promise<Record<string, string>> {
  const tables = await db.execute("SELECT name, sql FROM sqlite_master WHERE type = 'table'");
  const contents: Record<string, string> = {};
  for (const { name, sql } of tables.rows) {
    const { rows } = await db.execute(`SELECT * FROM "${name}"`);
    contents[String(name)] = JSON.stringify([sql, rows]);
  }
  return contents;
}
