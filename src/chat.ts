/**
 * What went into a model and came out, as each library writes it down, in the
 * one form that `spans.ts` reads: messages with parts, as in the GenAI
 * conventions. Knows OpenAI (both APIs), Anthropic, Gemini, LangChain, Pydantic
 * AI and the Vercel AI SDK. What it does not know, it keeps as text.
 */
export type Fields = Record<string, any>;
export const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

export interface Part {
  type: string;
  [field: string]: unknown;
}
export interface Message {
  role: string;
  parts: Part[];
}

/** JSON in a text, or the text. */
export function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value) ?? '');
const text = (value: unknown): Part => ({ type: 'text', content: textOf(value) });
const ROLES: Record<string, string> = { human: 'user', ai: 'assistant', model: 'assistant', function: 'tool', developer: 'system', AIMessageChunk: 'assistant' };
/** LangChain names the class, such as `HumanMessage`. */
const CLASSES: Record<string, string> = { HumanMessage: 'user', AIMessage: 'assistant', AIMessageChunk: 'assistant', SystemMessage: 'system', ToolMessage: 'tool', FunctionMessage: 'tool' };

/** The AI SDK says what kind of result it is, next to the result. */
function resultOf(output: unknown): { response: unknown; is_error?: true } {
  if (isFields(output) && typeof output.type === 'string' && 'value' in output) {
    return { response: output.value, ...(output.type.startsWith('error') ? { is_error: true as const } : {}) };
  }
  return { response: output };
}

const call = (id: unknown, name: unknown, input: unknown): Part => ({ type: 'tool_call', id: id ?? undefined, name, arguments: parsed(input ?? {}) });
const answer = (id: unknown, output: unknown, isError?: unknown): Part => ({ type: 'tool_call_response', id: id ?? undefined, ...resultOf(textsIn(output)), ...(isError === true ? { is_error: true } : {}) });

/** `[{ type: 'text', text }]` is only a long way to write a text. */
function textsIn(value: unknown): unknown {
  const isTexts = Array.isArray(value) && value.length > 0 && value.every((one) => isFields(one) && typeof one.text === 'string');
  return isTexts ? value.map((one) => one.text).join('') : value;
}

function partOf(value: unknown): Part[] {
  if (!isFields(value)) return value === null || value === undefined ? [] : [text(value)];
  const { type = value.part_kind } = value;
  // Gemini gives its parts no type.
  if (isFields(value.functionCall ?? value.function_call)) {
    const { id, name, args } = value.functionCall ?? value.function_call;
    return [call(id ?? name, name, args)];
  }
  if (isFields(value.functionResponse ?? value.function_response)) {
    const { id, name, response } = value.functionResponse ?? value.function_response;
    return [answer(id ?? name, response)];
  }
  switch (type) {
    case 'tool_call':
    case 'tool-call':
    case 'tool_use':
    case 'function_call':
    case 'function': {
      const inner = isFields(value.function) ? value.function : value;
      const id = value.toolCallId ?? value.tool_call_id ?? value.call_id ?? value.id;
      return [call(id, inner.toolName ?? inner.tool_name ?? inner.name, inner.arguments ?? inner.input ?? inner.args)];
    }
    case 'tool_call_response':
    case 'tool-result':
    case 'tool_result':
    case 'tool-return':
    case 'function_call_output': {
      const id = value.toolCallId ?? value.tool_use_id ?? value.tool_call_id ?? value.call_id ?? value.id;
      return [answer(id, value.output ?? value.response ?? value.result ?? value.content, value.is_error ?? value.isError)];
    }
    case 'thinking':
    case 'reasoning':
    case 'redacted_thinking':
      return [{ type: 'reasoning', content: textOf(value.thinking ?? value.text ?? value.content ?? '') }];
  }
  const said = value.text ?? value.content ?? value.refusal;
  return typeof said === 'string' ? [{ type: 'text', content: said }] : [text(value)];
}

const isCall = ({ type }: Part) => type === 'tool_call';
const isAnswer = ({ type }: Part) => type === 'tool_call_response';

function messagesOf(value: unknown, otherwise: string): Message[] {
  if (value === null || value === undefined || value === '') return [];
  if (!isFields(value)) return [{ role: otherwise, parts: [text(value)] }];
  // LangChain as it writes itself down: the class, and what it was made with.
  if (isFields(value.kwargs) && Array.isArray(value.id)) {
    return messagesOf({ role: CLASSES[String(value.id.at(-1))], ...value.kwargs }, otherwise);
  }
  // Pydantic AI has a request or a response, and says in each part who it is from.
  if ((value.kind === 'request' || value.kind === 'response') && Array.isArray(value.parts)) {
    return value.parts.flatMap((part): Message[] => {
      const kind = isFields(part) ? part.part_kind : undefined;
      const role = value.kind === 'response' ? 'assistant' : kind === 'system-prompt' ? 'system' : kind === 'tool-return' || kind === 'retry-prompt' ? 'tool' : 'user';
      return [{ role, parts: partOf(part) }];
    });
  }
  // OpenAI's Responses have calls and answers beside the messages.
  if (value.role === undefined && ['function_call', 'function_call_output', 'reasoning', 'tool-call', 'tool_use'].includes(value.type)) {
    const parts = partOf(value);
    return [{ role: parts.every(isAnswer) ? 'tool' : 'assistant', parts }];
  }

  const written = value.role ?? value.type;
  const role = typeof written === 'string' ? (ROLES[written] ?? written) : otherwise;
  const content = parsedList(value.parts ?? value.content);
  const parts = Array.isArray(content) ? content.flatMap(partOf) : content === null || content === undefined || content === '' ? [] : [text(content)];
  const id = value.tool_call_id ?? value.toolCallId;
  if (role === 'tool' && !parts.some(isAnswer)) return [{ role, parts: [answer(id, value.content ?? value.parts, value.status === 'error')] }];

  // Next to the content. LangChain can have the same call in both.
  const beside = [value.tool_calls, value.toolCalls, value.additional_kwargs?.tool_calls].map(parsed).find((calls) => Array.isArray(calls) && calls.length > 0) as unknown[] | undefined;
  const known = new Set(parts.filter(isCall).map(({ id: one }) => one));
  const more = (beside ?? []).flatMap((one) => partOf(isFields(one) ? { ...one, type: 'tool_call' } : one)).filter(({ id: one }) => one === undefined || !known.has(one));
  const all = [...parts, ...more];
  // Anthropic has the user say what a tool answered.
  return [{ role: all.length > 0 && all.every(isAnswer) ? 'tool' : role === 'message' ? otherwise : role, parts: all }];
}

/** A list written as JSON inside a text. Any other text stays a text, also when it is a number. */
function parsedList(value: unknown): unknown {
  const inside = typeof value === 'string' && value.trimStart().startsWith('[') ? parsed(value) : value;
  return Array.isArray(inside) && inside.length > 0 && inside.every((one) => isFields(one) && ('type' in one || 'text' in one)) ? inside : value;
}

/** Some put the messages of one request in a list of their own, because there could be more requests. */
const listOf = (value: unknown[]): unknown[] => (value.length === 1 && Array.isArray(value[0]) ? value[0] : value);

/** What the model was sent. */
export function inputMessages(raw: unknown): Message[] {
  const value = parsed(raw);
  if (Array.isArray(value)) return listOf(value).flatMap((one) => messagesOf(one, 'user'));
  if (!isFields(value) || 'role' in value || 'kwargs' in value && 'id' in value) return messagesOf(value, 'user');
  const list = value.messages ?? value.contents ?? value.input ?? value.prompt;
  if (list === undefined) return messagesOf({ role: 'user', content: textOf(value) }, 'user');
  const system = value.system ?? value.instructions ?? value.system_instruction;
  return [...(system ? messagesOf({ role: 'system', content: textsIn(system) }, 'system') : []), ...inputMessages(list)];
}

/** What it answered, and how it ended when that is written there. */
export function outputMessages(raw: unknown): { messages: Message[]; ending?: string } {
  const value = parsed(raw);
  const from = (list: unknown[], ending?: unknown) => {
    const parts = list.flatMap((one) => messagesOf(one, 'assistant')).flatMap((message) => message.parts);
    return { messages: parts.length > 0 ? [{ role: 'assistant', parts }] : [], ...(typeof ending === 'string' ? { ending } : {}) };
  };
  if (Array.isArray(value)) {
    const last = value.findLast(isFields);
    return from(listOf(value), last?.finish_reason ?? last?.finishReason);
  }
  if (!isFields(value)) return from([value]);
  const choice = Array.isArray(value.choices) ? value.choices[0] : undefined;
  if (isFields(choice)) return from([choice.message], choice.finish_reason);
  const candidate = Array.isArray(value.candidates) ? value.candidates[0] : undefined;
  if (isFields(candidate)) return from([candidate.content], candidate.finishReason ?? candidate.finish_reason);
  if (Array.isArray(value.generations)) {
    const generation = value.generations.flat()[0];
    return isFields(generation) ? from([generation.message ?? generation.text], generation.generation_info?.finish_reason ?? endingIn(generation.message)) : from([]);
  }
  if (value.role === undefined && Array.isArray(value.output)) return from(value.output);
  if (value.role === undefined && Array.isArray(value.messages)) return from(value.messages);
  return from([value], endingIn(value));
}

function endingIn(message: unknown): unknown {
  if (!isFields(message)) return undefined;
  const inside = isFields(message.kwargs) ? message.kwargs : message;
  return inside.finish_reason ?? inside.finishReason ?? inside.stop_reason ?? inside.response_metadata?.finish_reason ?? inside.response_metadata?.stop_reason;
}

/** What a tool returned. LangChain gives the message that it makes of it. */
export function toolOutput(raw: unknown): { output: unknown; id?: string; error?: string } {
  const value = parsed(raw);
  const inside = isFields(value) && isFields(value.kwargs) && Array.isArray(value.id) ? value.kwargs : value;
  if (!isFields(inside) || !('content' in inside) || typeof inside.tool_call_id !== 'string') return { output: value };
  const output = parsed(textsIn(inside.content));
  return { output, id: inside.tool_call_id, ...(inside.status === 'error' ? { error: textOf(output) } : {}) };
}

/** What a tool was called with. Python's `@observe` writes down how the function was called. */
export function toolInput(raw: unknown): unknown {
  const value = parsed(raw);
  const isCalled = isFields(value) && Object.keys(value).length === 2 && Array.isArray(value.args) && isFields(value.kwargs);
  if (!isCalled) return value;
  // Without the names of the arguments nobody can say what they were. What the model asked for has them.
  return value.args.length === 0 ? value.kwargs : value.args.length === 1 && isFields(value.args[0]) ? { ...value.args[0], ...value.kwargs } : undefined;
}
