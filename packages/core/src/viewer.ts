/** What the viewer's page asks for. Shared by `wrongturn view` and the self-hosted server. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { type Comparison, compareResults } from './compare.js';
import type { RunInfo, SavedRun } from './saved-run.js';
import { modelOf, summarise, type Summary } from './summary.js';

export { covers, isSavedRun, type RunInfo, type SavedRun } from './saved-run.js';

/** A run without its cases: all that the list needs. */
export interface ListedRun extends RunInfo {
  evals: { name: string; model: string; cases: number; runs: number; failedCases: number; summary: Summary }[];
}

/** Judges do not count: their scores move between runs of unchanged code. */
function failedCases({ cases }: SavedRun['results'][number]): number {
  return cases.filter(({ runs }) =>
    runs.some((run) => run.error !== undefined || run.scores.some(({ kind, score }) => kind === 'check' && score < 1))
  ).length;
}

export function listed({ results, ...info }: SavedRun): ListedRun {
  return {
    ...info,
    evals: results.map((result) => ({
      name: result.name,
      model: modelOf(result),
      cases: result.cases.length,
      runs: result.cases.reduce((sum, { runs }) => sum + runs.length, 0),
      failedCases: failedCases(result),
      summary: summarise(result.cases),
    })),
  };
}

/** `api/run`: a run with its summaries. */
export function runView(run: SavedRun): SavedRun & ListedRun {
  return { ...run, ...listed(run) };
}

export interface ComparisonView {
  before: ListedRun;
  after: ListedRun;
  evals: ({ name: string } & Comparison)[];
}

/** `api/compare`: what moved in the evals both runs have. */
export function compareView(before: SavedRun, after: SavedRun): ComparisonView {
  return {
    before: listed(before),
    after: listed(after),
    evals: after.results.flatMap((result) => {
      const earlier = before.results.find(({ name }) => name === result.name);
      return earlier ? [{ name: result.name, ...compareResults(earlier, result) }] : [];
    }),
  };
}

const view = (file: string) => readFileSync(new URL(`../view/${file}`, import.meta.url), 'utf8');
/** The name as painted by website/scripts/make-logo.mjs. It takes the colors of the page around it. */
export const LOGO = view('logo.svg').trim();
const PAGE = view('index.html').replace('<!-- logo -->', LOGO);
/** The page's own script, by its content. Any other is refused. */
const SCRIPT = createHash('sha256').update(PAGE.match(/<script>([\s\S]*)<\/script>/)![1]!).digest('base64');

/** The page. It asks for `api/...` next to its own address. `project` is set on a server with several. */
export function viewerPage(project?: string): string {
  if (project === undefined) return PAGE;
  if (!/^[a-z0-9-]+$/.test(project)) throw new Error(`Not a project name: ${project}`);
  return PAGE.replace('<html lang="en">', `<html lang="en" data-project="${project}">`);
}

/**
 * The page shows text from customers and models. It may run its own script and
 * talk to its own server, and nothing else.
 */
export const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy':
    `default-src 'none'; script-src 'sha256-${SCRIPT}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
