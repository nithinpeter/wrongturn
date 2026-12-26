/** A turn that happened in production, as something a case can run again. */
import { readFileSync } from 'node:fs';

import { UsageError } from './usage-error.js';

const VERSION = 1;

export interface RecordedCall {
  name: string;
  input: unknown;
  /** Unset when it failed, or when the conversation has no result for it. */
  output?: unknown;
  error?: string;
}

export interface Recording {
  version: typeof VERSION;
  /**
   * The conversation up to the user's message, in the format it was given in.
   * Without system messages: the harness brings the instructions it has today.
   */
  messages: unknown[];
  /** What the agent called after it, with what came back. */
  calls: RecordedCall[];
  /** What it answered then. Not what it should have answered. */
  reply: string;
  /** Whether outputs are what the tools returned, or what the model read of it. */
  outputs: 'returned' | 'read';
}

type Fields = Record<string, any>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

interface Said {
  role: string | undefined;
  text: string;
  calls: { id: unknown; name: string; input: unknown }[];
  results: { id: unknown; output?: unknown; error?: string }[];
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));

function parsed(text: unknown): unknown {
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const ROLES: Record<string, string> = {
  human: 'user', HumanMessage: 'user', ai: 'assistant', AIMessage: 'assistant', AIMessageChunk: 'assistant',
  tool: 'tool', ToolMessage: 'tool', system: 'system', SystemMessage: 'system', developer: 'system',
};

/** LangChain writes a message in three ways. The fields inside are the same. */
function unwrapped(message: Fields): Fields {
  if (typeof message.role === 'string') return { ...message, role: ROLES[message.role] ?? message.role };
  const type = message.lc && Array.isArray(message.id) ? message.id.at(-1) : message.type;
  const role = ROLES[type];
  if (!role) return message;
  const inside = [message.kwargs, message.data].find(isFields) ?? message;
  return { ...inside, role };
}

function addPart(said: Said, part: Fields): void {
  const { type } = part;
  if (typeof part.text === 'string' && ['text', 'input_text', 'output_text'].includes(type)) {
    said.text += part.text;
  } else if (type === 'tool-call') {
    said.calls.push({ id: part.toolCallId, name: part.toolName, input: part.input ?? part.args });
  } else if (type === 'tool-result') {
    // AI SDK 5 and later say what kind of output it is.
    const output = part.output ?? part.result;
    const kind = isFields(output) && 'type' in output ? String(output.type) : undefined;
    if (kind === 'error-text' || kind === 'error-json') {
      // The SDK puts the class in front, and does so again when it is thrown again.
      said.results.push({ id: part.toolCallId, error: asText(output.value).replace(/^Error: /, '') });
    } else if (kind === 'execution-denied') said.results.push({ id: part.toolCallId, error: output.reason ?? 'denied' });
    else said.results.push({ id: part.toolCallId, output: kind && 'value' in output ? output.value : output });
  } else if (type === 'tool_use') {
    said.calls.push({ id: part.id, name: part.name, input: part.input });
  } else if (type === 'tool_result') {
    said.results.push({ id: part.tool_use_id, ...(part.is_error ? { error: textOf(part.content) } : { output: plain(part.content) }) });
  } else if (typeof type === 'string' && (type === 'dynamic-tool' || type === 'tool-invocation' || type.startsWith('tool-'))) {
    const call = type === 'tool-invocation' ? part.toolInvocation : part;
    if (!isFields(call) || call.toolCallId === undefined) return;
    const id = call.toolCallId;
    said.calls.push({ id, name: call.toolName ?? type.slice('tool-'.length), input: call.input ?? call.args });
    // The state decides: a database gives back null for what was never set.
    const { state } = call;
    if (state === 'output-error' || state === 'output-denied') said.results.push({ id, error: call.errorText ?? call.approval?.reason ?? (state === 'output-denied' ? 'denied' : 'failed') });
    else if (state === 'output-available' || state === 'result') said.results.push({ id, output: call.output ?? call.result ?? null });
  }
}

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map((part) => (isFields(part) && typeof part.text === 'string' ? part.text : asText(part))).join('\n') : asText(content);

/** Text blocks as one text. Anything else as it is. */
const plain = (content: unknown): unknown =>
  Array.isArray(content) && content.every((part) => isFields(part) && part.type === 'text') ? textOf(content) : content;

/** What a page shows: `parts` of the message, or in what Mastra stores, of its `content`. */
function pageParts(message: Fields): unknown[] | undefined {
  return [message.parts, message.content?.parts].find(Array.isArray);
}

function saidIn(raw: unknown): Said {
  const said: Said = { role: undefined, text: '', calls: [], results: [] };
  if (!isFields(raw)) return said;

  // OpenAI's Responses API: a call is an item of its own.
  if (raw.type === 'function_call') return { ...said, role: 'assistant', calls: [{ id: raw.call_id, name: raw.name, input: parsed(raw.arguments) }] };
  if (raw.type === 'function_call_output') return { ...said, role: 'tool', results: [{ id: raw.call_id, output: plain(raw.output) }] };

  const message = unwrapped(raw);
  said.role = message.role;
  if (message.role === 'tool' && message.tool_call_id !== undefined) {
    said.results.push({ id: message.tool_call_id, ...(message.status === 'error' ? { error: textOf(message.content) } : { output: plain(message.content) }) });
    return said;
  }

  const parts = pageParts(message) ?? message.content;
  if (typeof parts === 'string') said.text = parts;
  else if (Array.isArray(parts)) for (const part of parts) if (isFields(part)) addPart(said, part);

  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    // LangChain lists calls here that Anthropic's content blocks have too.
    if (said.calls.some(({ id }) => id !== undefined && id === call.id)) continue;
    said.calls.push({ id: call.id, name: call.function?.name ?? call.name, input: call.function ? parsed(call.function.arguments) : call.args });
  }
  return said;
}

/** A message a person wrote. Anthropic sends tool results as the user too. */
const isTurn = ({ role, results }: Said): boolean => role === 'user' && results.length === 0;

/**
 * Takes one turn out of a conversation: messages of the AI SDK, OpenAI,
 * Anthropic or LangChain, as a list or as the `messages` of an object.
 * `turn` counts the user's messages from 1. Without it, the last. `outputs`
 * says what the results are, where the messages do not show it.
 */
export function recordingOf(conversation: unknown, turn?: number, outputs?: Recording['outputs']): Recording {
  const raw = isFields(conversation) ? conversation.messages : conversation;
  if (!Array.isArray(raw)) throw new UsageError('Expected a list of messages, or an object with "messages"');

  const all = raw.map((message) => ({ message, said: saidIn(message) }));
  const turns = all.flatMap(({ said }, index) => (isTurn(said) ? [index] : []));
  if (turns.length === 0) throw new UsageError('No message of a user in it. It reads messages of the AI SDK, OpenAI, Anthropic, LangChain and Mastra');
  const at = turn === undefined ? turns.length - 1 : turn - 1;
  const start = turns[at];
  if (start === undefined) throw new UsageError(`There is no turn ${turn}: the user wrote ${turns.length} message(s)`);

  const answer = all.slice(start + 1, turns[at + 1]);
  if (answer.length === 0) throw new UsageError(`Nothing follows message ${at + 1} of the user, so there is no turn to record`);
  const results = answer.flatMap(({ said }) => said.results);
  const calls = answer
    .flatMap(({ said }) => said.calls)
    .map(({ id, name, input }): RecordedCall => {
      const result = results.find((one) => id !== undefined && one.id === id);
      return { name, input, ...(result && (result.error !== undefined ? { error: result.error } : { output: result.output })) };
    });

  const reply = answer.findLast(({ said }) => said.role === 'assistant' && said.text.trim())?.said.text ?? '';
  // Better than a recording that looks like an agent that did nothing.
  if (calls.length === 0 && reply === '') throw new UsageError(`Found neither a call nor a reply in the ${answer.length} message(s) after it. It reads messages of the AI SDK, OpenAI, Anthropic, LangChain and Mastra`);

  return {
    version: VERSION,
    messages: all.slice(0, start + 1).filter(({ said }) => said.role !== 'system').map(({ message }) => message),
    calls,
    reply,
    // The page's messages keep what a tool returned. All others, what the model was given.
    outputs: outputs ?? (answer.some(({ message }) => pageParts(message)) ? 'returned' : 'read'),
  };
}

/** Reads a file `wrongturn record` wrote. Relative to the current directory, unless it is a URL. */
export function readRecording(file: string | URL): Recording {
  const recording: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isFields(recording) || recording.version !== VERSION || !Array.isArray(recording.messages) || !Array.isArray(recording.calls)) {
    throw new UsageError(`${file} is not a recording. Make one with: wrongturn record <messages.json> --out <file>`);
  }
  return recording as Recording;
}

export interface AnswerOptions {
  /** Whether a call now asks for the same as a recorded one. By default its input has to be equal. */
  same?: (name: string, recorded: any, now: any) => boolean;
  /**
   * Tools whose calls get the recorded answers in order, whatever they ask for.
   * For a search: a model words it differently every time.
   */
  inOrder?: readonly string[];
  /** Answers calls that were not recorded, from your fixtures for example. By default they fail. */
  otherwise?: (name: string, input: any) => unknown;
}

/** The same text for the same value, whatever the order of its keys. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    isFields(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner
  ) ?? 'undefined';
}

/**
 * Answers a tool call with what came back at the time. Make a new one for each
 * run: the same call made again gets the next answer, and after that the last.
 */
export function recordedAnswers(
  { calls }: Pick<Recording, 'calls'>,
  { same = (_name, recorded, now) => canonical(recorded) === canonical(now), inOrder = [], otherwise }: AnswerOptions = {}
): (name: string, input: unknown) => unknown {
  const given = new Set<RecordedCall>();
  return (name, input) => {
    const ofTool = calls.filter((call) => call.name === name);
    const matching = ofTool.filter((call) => same(name, call.input, input));
    const next = (from: RecordedCall[]) => from.find((one) => !given.has(one)) ?? from.at(-1);
    const call = next(matching) ?? (inOrder.includes(name) ? next(ofTool) : undefined);
    if (!call) {
      if (otherwise) return otherwise(name, input);
      throw new Error(`Not in the recording: ${name}(${canonical(input).slice(0, 300)})`);
    }
    given.add(call);
    if (call.error !== undefined) throw new Error(call.error);
    if (!('output' in call)) throw new Error(`The recording has no result for ${name}(${canonical(input).slice(0, 300)})`);
    // A copy, because the harness may change what it gets.
    return structuredClone(call.output);
  };
}

/**
 * An agent object, such as the AI SDK's `ToolLoopAgent`, with its tools
 * answering from the recording. The agent itself is not changed.
 */
export function recordedAgent<Agent extends object>(agent: Agent, recording: Pick<Recording, 'calls' | 'outputs'>, options?: RecordedToolsOptions): Agent {
  const { settings } = agent as { settings?: { tools?: object } };
  // Without this, the real tools would run and nobody would notice.
  if (!settings?.tools) throw new Error('recordedAgent cannot find the tools of this agent. Give it recordedTools where you build it');
  return Object.create(agent, {
    settings: { value: { ...settings, tools: recordedTools(settings.tools, recording, options) } },
  }) as Agent;
}

export interface RecordedToolsOptions extends AnswerOptions {
  /** Names of tools that run for real, because they only calculate. */
  live?: readonly string[];
}

/**
 * The AI SDK tools of a harness, answering from the recording. Descriptions and
 * schemas stay, and nothing is executed but what `live` names.
 */
export function recordedTools<Tools extends object>(
  tools: Tools,
  recording: Pick<Recording, 'calls' | 'outputs'>,
  { live = [], ...options }: RecordedToolsOptions = {}
): Tools {
  const answer = recordedAnswers(recording, options);
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      // Without `execute` it runs elsewhere, or ends the turn.
      if (live.includes(name) || typeof tool?.execute !== 'function') return [name, tool];
      return [
        name,
        {
          ...tool,
          execute: async (input: unknown) => answer(name, input),
          // It was applied before the recording was made.
          ...(recording.outputs === 'read' ? { toModelOutput: undefined } : {}),
        },
      ];
    })
  ) as Tools;
}
