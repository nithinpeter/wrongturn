/**
 * Listens to the agent loops of a process, without a change to the agent.
 * Version 7 of the Vercel AI SDK announces them on a channel of Node. For a
 * stream, the channel leaves out what a step gave, so the steps come from where
 * the SDK's `registerTelemetry` puts integrations. A call with integrations of
 * its own does not look there, and nor does Jest, which has its own globals.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { tracingChannel } from 'node:diagnostics_channel';

import { errorText, loopRecorder } from './loop-recorder.js';
import type { AgentTrace } from './types.js';

export interface CaughtLoop {
  id: string;
  ended: boolean;
  startedAt: string;
  /** Its place among the loops of its process, for those that start in the same millisecond. */
  place: number;
  durationMs: number;
  /** What it was asked, without the instructions. Unset when its telemetry leaves inputs out. */
  messages?: { role: string; content: unknown }[];
  trace: AgentTrace;
  error?: string;
  /** Its telemetry leaves out what went in or came out, so the trace has holes. */
  hidden: boolean;
  /** Loops that its tools started, such as those of a subagent. */
  inner: CaughtLoop[];
}

interface OpenLoop {
  caught: CaughtLoop;
  recorder: ReturnType<typeof loopRecorder>;
  start: number;
  isInner: boolean;
  /** Steps recorded so far, by their number. */
  seen: Set<number>;
  /** Why the model could not answer. The loop itself may only say that there was no output. */
  modelError?: unknown;
  /** When it last did something. */
  heard: number;
}

interface Message {
  type: string;
  event: { callId: string; [field: string]: any };
  result?: any;
  error?: unknown;
}

/** Where the SDK keeps what was given to `registerTelemetry`. */
const registry = globalThis as { AI_SDK_TELEMETRY_INTEGRATIONS?: object[] };

const textIn = (content: { type: string; text?: string }[]) => content.map((part) => (part.type === 'text' ? part.text : '')).join('');

const isLoop = ({ type }: Message) => type === 'generateText' || type === 'streamText';

/** A loop, and those that its tools started. */
export const withInner = (loop: CaughtLoop): CaughtLoop[] => [loop, ...loop.inner.flatMap(withInner)];

export interface Listener {
  /** A loop that no other loop started, in the context of whoever called the agent. It fills up as it goes. */
  started?(loop: CaughtLoop): void;
  ended?(loop: CaughtLoop): void;
  /** What every loop does, as it does it. `outer` is the loop whose tool started this one. */
  every?: {
    started(loop: CaughtLoop, outer?: CaughtLoop): void;
    asked(loop: CaughtLoop, instructions: unknown, messages: readonly { role: string; content: unknown }[]): void;
    /** `content` is what the model answered, unless its telemetry leaves that out. */
    stepped(loop: CaughtLoop, content: readonly { type: string }[]): void;
    ended(loop: CaughtLoop, error: unknown): void;
  };
  /** Ends a loop that did nothing for so long. The SDK never says that a stream ended which nobody read to its end. */
  quietMs?: number;
}

const STILL_RUNNING = 'Still running when the process ended.';

/** An error in here would end the program that is listened to. */
function safely<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

/** Reports loops. Returns what ends those still running. */
export function listen(on: Listener): () => void {
  const channel = tracingChannel<OpenLoop | undefined, Message>('ai:telemetry');
  const open = new Map<string, OpenLoop>();
  const current = new AsyncLocalStorage<OpenLoop | undefined>();

  function step({ callId, stepNumber, recordInputs, recordOutputs }: Message['event'], result: any): void {
    const loop = open.get(callId);
    if (!loop || loop.seen.has(stepNumber)) return;
    loop.seen.add(stepNumber);
    if (!result || recordInputs === false || recordOutputs === false) loop.caught.hidden = true;
    if (!result) {
      loop.recorder.stepEndedUnseen();
    } else {
      loop.recorder.stepEnded(result);
      loop.recorder.trace.text = textIn(result.content);
    }
    loop.heard = performance.now();
    on.every?.stepped(loop.caught, result?.content ?? []);
  }
  (registry.AI_SDK_TELEMETRY_INTEGRATIONS ??= []).push({ onStepEnd: (event: Message['event']) => safely(() => step(event, event)) });

  let places = 0;
  function begin({ messages }: Message['event']): OpenLoop {
    const around = current.getStore();
    // Work that a tool left running can start a loop after its own has ended, and been handed over.
    const outer = around?.caught.ended ? undefined : around;
    const recorder = loopRecorder();
    const caught: CaughtLoop = {
      id: randomUUID(),
      ended: false,
      startedAt: new Date().toISOString(),
      place: places++,
      durationMs: 0,
      messages,
      trace: recorder.trace,
      hidden: messages === undefined,
      inner: [],
    };
    if (outer) outer.caught.inner.push(caught);
    else on.started?.(caught);
    on.every?.started(caught, outer?.caught);
    const now = performance.now();
    return { caught, recorder, start: now, heard: now, isInner: outer !== undefined, seen: new Set() };
  }

  function end(loop: OpenLoop, cause?: unknown): void {
    const { caught, recorder, start, isInner } = loop;
    caught.ended = true;
    caught.durationMs = Math.round(performance.now() - start);
    caught.error = cause === undefined ? undefined : errorText(cause);
    recorder.trace.toolCalls.push(...recorder.pending());
    on.every?.ended(caught, cause);
    if (!isInner) on.ended?.(caught);
  }

  // The store follows the loop into its tools, which is how a loop inside a loop is told apart.
  channel.start.bindStore(current, (message) => {
    if (!isLoop(message)) return current.getStore();
    return safely(() => {
      const loop = begin(message.event);
      open.set(message.event.callId, loop);
      return loop;
    });
  });

  channel.subscribe({
    start: ({ type, event }) => safely(() => {
      const loop = open.get(event.callId);
      if (!loop) return;
      loop.heard = performance.now();
      if (type === 'languageModelCall' && event.messages) {
        loop.recorder.sent(loop.recorder.trace.steps + 1, event.instructions, event.messages);
        on.every?.asked(loop.caught, event.instructions, event.messages);
      }
      if (type === 'executeTool') loop.recorder.toolStarted(event.toolCall);
    }),
    asyncEnd: (message) => safely(() => {
      const { type, event, result, error } = message;
      const loop = open.get(event.callId);
      if (!loop) return;
      loop.heard = performance.now();

      if (type === 'executeTool') {
        loop.recorder.toolEnded(event.toolCall.toolCallId, error === undefined ? result?.output : { type: 'tool-error', error });
      } else if (type === 'step') {
        if (error === undefined) step(event, result);
      } else if (type === 'languageModelCall') {
        loop.modelError = error;
      } else if (isLoop(message)) {
        open.delete(event.callId);
        end(loop, error === undefined ? undefined : (loop.modelError ?? error));
      }
    }),
    end() {},
    asyncStart() {},
    error() {},
  });

  const { quietMs } = on;
  if (quietMs !== undefined) {
    setInterval(() => {
      for (const [id, loop] of [...open].reverse()) {
        if (performance.now() - loop.heard < quietMs) continue;
        open.delete(id);
        safely(() => end(loop));
      }
    }, quietMs / 2).unref();
  }

  return () => {
    // Inner ones first, so that the loop around them is written with what they did.
    for (const loop of [...open.values()].reverse()) end(loop, STILL_RUNNING);
    open.clear();
  };
}
