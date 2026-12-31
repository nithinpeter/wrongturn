/** `wrongturn catch`: runs a command, and collects the agent loops in it. */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type CaughtLoop, withInner } from './channel.js';
import { checkResults, judged, judgesIn } from './checks.js';
import type { ChecksDefinition } from './define.js';
import { startReceiver } from './receiver.js';
import { NO_SERVICE, resultsOf } from './spans.js';
import { conversationRun } from './trace.js';
import type { AgentTrace, CaseResult, CaseRun, EvalResult, Judge, ScoreResult } from './types.js';
import { UsageError } from './usage-error.js';
import type { Outcome } from './vitest-outcome.js';

const HOOK = new URL('./catch-hook.js', import.meta.url).href;
const TITLE_LENGTH = 80;
const TRACES = 'caught';

function run([program, ...args]: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done, failed) => {
    const child = spawn(program!, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
    // The terminal sends Ctrl+C to the command too. It ends, and then its runs are saved.
    const ignore = () => {};
    const pass = () => void child.kill('SIGTERM');
    process.on('SIGINT', ignore);
    process.on('SIGTERM', pass);
    const settle = () => {
      process.off('SIGINT', ignore);
      process.off('SIGTERM', pass);
    };
    child.on('error', (error) => {
      settle();
      const isMissing = 'code' in error && error.code === 'ENOENT';
      failed(isMissing ? new UsageError(`There is no command "${program}" here. If it belongs to your project, put what starts it after the --, such as: -- uv run ${[program, ...args].join(' ')}`) : error);
    });
    child.on('close', (code) => {
      settle();
      done(code ?? 1);
    });
  });
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (part?.type === 'text' ? part.text : '')).join(' ');
}

const oneSpace = (text: string) => text.replace(/\s+/g, ' ').trim();

function inOneLine(text: string): string {
  const line = oneSpace(text);
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line || 'no message';
}

/** What the user said last, in one line. */
function titleOf(input: unknown): string {
  const messages = Array.isArray(input) ? input : [{ role: 'user', content: input }];
  const last = messages.findLast(({ role }) => role === 'user');
  return inOneLine(textOf(last?.content));
}

/** One question alone reads better as text than as a list with one message. */
function inputOf({ messages }: CaughtLoop): unknown {
  const [first, ...rest] = messages ?? [];
  return first && rest.length === 0 && first.role === 'user' && typeof first.content === 'string' ? first.content : messages;
}

/** The test around the run, as a check. `threw` is why the agent stopped, in a test that passed all the same. */
function scoreOf({ test, passed, reason }: Outcome, threw?: string): ScoreResult {
  const why = passed ? threw && `passed, and the agent threw: ${threw}` : reason;
  return { name: 'Test', kind: 'check', score: passed ? 1 : 0, reason: why ? `${test}: ${why}` : test };
}

export interface CatchOptions {
  /** Rules that every caught run has to keep. */
  checks?: readonly ChecksDefinition[];
  judge?: Judge;
}

/** What the user wrote, message by message, and what the model had said and called by then. */
interface Heard {
  loop: CaughtLoop;
  asked: string[];
  /** Between the last message of the user and the one before it. */
  reply: string;
  calls: Set<string>;
  /** Those after the last message of the user. */
  open: Set<string>;
}

function heardBy(loop: CaughtLoop): Heard {
  const heard: Heard = { loop, asked: [], reply: '', calls: new Set(), open: new Set() };
  let said = '';
  for (const { role, content } of loop.messages ?? []) {
    if (role === 'user') {
      heard.asked.push(oneSpace(textOf(content)));
      heard.reply = oneSpace(said);
      heard.open.clear();
      said = '';
    } else if (role === 'assistant') {
      said += ` ${textOf(content)}`;
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type !== 'tool-call') continue;
        heard.calls.add(part.toolCallId);
        heard.open.add(part.toolCallId);
      }
    }
  }
  return heard;
}

/** Whether one is the end of the other. Agents often send only the latest messages. */
function isSameTalk(a: string[], b: string[]): boolean {
  const length = Math.min(a.length, b.length);
  return length > 0 && a.slice(-length).every((text, index) => text === b.at(index - length));
}

/** The same message of the user, after a tool that a person or a browser answered, or in a loop that the app writes itself. */
const goesOn = (before: Heard, { asked, open }: Heard) => isSameTalk(before.asked, asked) && before.loop.trace.toolCalls.some(({ id }) => open.has(id));

/** The next message of the user, who had read the reply. */
function answers(before: Heard, { asked, reply, calls }: Heard): boolean {
  const text = oneSpace(before.loop.trace.text);
  return isSameTalk(before.asked, asked.slice(0, -1)) && ((text !== '' && reply.endsWith(text)) || before.loop.trace.toolCalls.some(({ id }) => calls.has(id)));
}

/**
 * The loops of each conversation. The SDK does not say which belong together,
 * but a loop is sent what was said before it. One reply can be followed in two
 * ways, in two tests, and then both conversations have it.
 */
function conversationsIn(loops: CaughtLoop[]): CaughtLoop[][] {
  const before = new Map<Heard, Heard>();
  const followed = new Set<Heard>();
  const earlier: Heard[] = [];
  for (const heard of loops.map(heardBy)) {
    // One that failed is shown on its own, and what came before it is still held against the rules.
    const possible = heard.loop.error !== undefined ? [] : earlier.filter((one) => one.loop.error === undefined && (goesOn(one, heard) || answers(one, heard)));
    const found = possible.find((one) => !followed.has(one)) ?? possible[0];
    if (found) {
      before.set(heard, found);
      followed.add(found);
    }
    earlier.unshift(heard);
  }
  return earlier.toReversed().filter((heard) => !followed.has(heard)).map((last) => {
    const chain: CaughtLoop[] = [];
    for (let at: Heard | undefined = last; at; at = before.get(at)) chain.unshift(at.loop);
    return chain;
  });
}

/** A conversation as one run, with a turn for each message of the user. */
export function runOf(loops: CaughtLoop[]) {
  const turns: { asked?: string; loops: AgentTrace[]; reply: AgentTrace }[] = [];
  loops.forEach((loop, index) => {
    // A call that waited for a person is there twice: when the model asked, and when it ran.
    const later = new Set(loops.slice(index + 1).flatMap(({ trace }) => trace.toolCalls.map(({ id }) => id)));
    const traces = withInner(loop).map(({ trace }) => ({ ...trace, toolCalls: trace.toolCalls.filter(({ id, output, error }) => output !== undefined || error !== undefined || !later.has(id)) }));
    const previous = loops[index - 1];
    if (previous && goesOn(heardBy(previous), heardBy(loop))) {
      const turn = turns.at(-1)!;
      turn.loops.push(...traces);
      turn.reply = loop.trace;
    } else {
      const question = loop.messages?.findLast(({ role }) => role === 'user');
      turns.push({ ...(question ? { asked: textOf(question.content) } : {}), loops: traces, reply: loop.trace });
    }
  });
  return { asked: turns.flatMap(({ asked }) => asked ?? []), ...conversationRun(turns) };
}

const inOrder = (loops: CaughtLoop[]) => loops.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt) || a.place - b.place);

/** Conversations in which the user wrote the same become the repeats of one case, so that their paths stand side by side. */
async function resultOf(loops: CaughtLoop[], outcomes: Map<string, Outcome>, unreadable: number, { checks = [], judge }: CatchOptions): Promise<EvalResult> {
  const cases = new Map<string, CaseResult>();
  const titles = new Set<string>();

  for (const conversation of conversationsIn(inOrder(loops))) {
    const last = conversation.at(-1)!;
    const { asked, output, trace } = runOf(conversation);
    const input = asked.length > 1 ? asked : inputOf(conversation[0]!);
    const key = JSON.stringify(asked.length > 1 ? asked : conversation[0]!.messages) ?? '';
    let found = cases.get(key);
    if (!found) {
      found = { id: '', input, expected: undefined, runs: [] };
      const title = asked.length > 1 ? inOneLine(String((found.input as unknown[])[0])) : titleOf(found.input);
      found.id = title;
      for (let count = 2; titles.has(found.id); count++) found.id = `${title} (${count})`;
      titles.add(found.id);
      cases.set(key, found);
    }

    const verdicts = conversation.flatMap(({ id }) => outcomes.get(id) ?? []);
    const outcome = verdicts.find(({ passed }) => !passed) ?? verdicts.at(-1);
    // A test can expect the agent to throw. When it passed, the run did not fail.
    const failed = last.error !== undefined && !outcome?.passed;
    const plain: CaseRun = {
      run: found.runs.length,
      // Without the time in between, in which the user read and wrote.
      durationMs: conversation.reduce((sum, { durationMs }) => sum + durationMs, 0),
      output,
      ...(failed ? { error: last.error } : {}),
      trace,
      // A run with an error has no scores, here as in an eval.
      scores: outcome && !failed ? [scoreOf(outcome, last.error)] : [],
    };
    found.runs.push(await judged(checks, { id: found.id, input }, plain, judge));
  }

  const hidden = loops.filter((loop) => withInner(loop).some((one) => one.hidden)).length;
  return {
    name: NO_SERVICE,
    startedAt: loops.map(({ startedAt }) => startedAt).sort()[0] ?? new Date().toISOString(),
    model: 'production',
    cases: [...cases.values()],
    ...(judge ? { judgeModel: judge.modelId } : {}),
    skippedJudges: judge ? [] : judgesIn(checks),
    warnings: [
      ...(hidden > 0 ? [`${hidden} run(s) have holes: the telemetry settings of the call leave out what went in or came out, or send it only to integrations of its own.`] : []),
      ...(unreadable > 0 ? [`${unreadable} run(s) are missing: the process was stopped while it wrote them.`] : []),
    ],
  };
}

/** Has the hook write into a directory that only this user can read, and that is gone afterwards. */
export function startHook() {
  const directory = mkdtempSync(join(tmpdir(), 'wrongturn-catch-'));
  return {
    envFor: (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, WRONGTURN_CATCH: directory, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import=${HOOK}`.trim() }),
    read() {
      const files = readdirSync(directory);
      /** What can be read, by id. A process that is killed can leave half a file, and the others still count. */
      const read = <T>(ending: string) => {
        const found = new Map<string, T>();
        const named = files.filter((file) => file.endsWith(ending));
        for (const file of named) {
          try {
            found.set(file.slice(0, -ending.length), JSON.parse(readFileSync(join(directory, file), 'utf8')));
          } catch {}
        }
        return { found, unreadable: named.length - found.size };
      };
      const loops = read<CaughtLoop>('.loop.json');
      return { loops: inOrder([...loops.found.values()]), unreadable: loops.unreadable, outcomes: read<Outcome>('.outcome.json').found };
    },
    close: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export async function runCaught(command: string[], env: NodeJS.ProcessEnv, options: CatchOptions = {}): Promise<{ results: EvalResult[]; status: number }> {
  const hook = startHook();
  const receiver = await startReceiver();
  try {
    const status = await run(command, hook.envFor(receiver.envFor(TRACES, env)));
    const { loops, unreadable, outcomes } = hook.read();
    const spans = receiver.take(TRACES);
    // The hook sees more than the traces of the same agent say.
    if (loops.length > 0 || unreadable > 0 || spans.length === 0) {
      return { results: [await resultOf(loops, outcomes, unreadable, options)], status };
    }
    const { checks = [], judge } = options;
    const found = resultsOf(spans);
    const checked = new Map((await checkResults(found, checks, judge)).map((result) => [result.name, result]));
    // Those that no rule is for were caught too.
    const results = found.map((result) => checked.get(result.name) ?? result);
    return { results, status };
  } finally {
    receiver.close();
    hook.close();
  }
}
