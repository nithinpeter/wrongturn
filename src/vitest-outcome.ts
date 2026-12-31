/** What Vitest thinks of the test that an agent runs in, for `wrongturn catch`. The test needs no change. */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Outcome {
  test: string;
  passed: boolean;
  /** What the first failed assertion said. */
  reason?: string;
}

interface Task {
  name: string;
  concurrent?: boolean;
  fails?: boolean;
  result?: { state?: string; errors?: { message?: string }[] };
}

/** Its documented API. Vitest and the test have to share the copy, so it is loaded from where the test is. */
interface Vitest {
  expect: { getState(): { currentTestName?: string } };
  onTestFinished(done: (context: { task: Task }) => void): void;
}

/** Internal to Vitest, and the only thing that says at once which test is running. Without it there is no outcome. */
const worker = () => (globalThis as { __vitest_worker__?: { current?: Task; filepath?: string } }).__vitest_worker__;

let vitest: Promise<Vitest> | undefined;

/** Calls `onOutcome` when the test that is running now has ended. Not at all when it is unclear which one that is. */
export async function outcomeOfTest(onOutcome: (outcome: Outcome) => void): Promise<void> {
  const { current: task, filepath } = worker() ?? {};
  // Of tests that run at once, Vitest names whichever started last.
  // Under `it.fails`, the state says the opposite of what Vitest makes of it.
  if (!task || !filepath || task.concurrent || task.fails) return;
  try {
    const root = dirname(createRequire(filepath).resolve('vitest/package.json'));
    vitest ??= import(pathToFileURL(join(root, 'dist/index.js')).href) as Promise<Vitest>;
    const { expect, onTestFinished } = await vitest;
    if (worker()?.current !== task) return;
    const test = expect.getState().currentTestName ?? task.name;
    onTestFinished(({ task: { result } }) => {
      if (result?.state !== 'pass' && result?.state !== 'fail') return;
      const said = result.errors?.[0]?.message?.replace(' // Object.is equality', '').slice(0, 500);
      onOutcome({ test, passed: result.state === 'pass', reason: said });
    });
  } catch {
    // Another version of Vitest. The runs are saved without it.
  }
}
