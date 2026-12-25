/**
 * A stand-in for the Anthropic API on 127.0.0.1. The real Claude Code CLI talks
 * to it, so the loop, the hooks, the skills and the MCP tools are production's.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type TextBlock = { type: 'text'; text: string };
type ToolUse = { type: 'tool_use'; name: string; input: Record<string, unknown> };
export type Block = TextBlock | ToolUse;

/** What a reply can use that is only known while the run is going. */
export interface ReplyContext {
  /** The `agent` directory of this run. */
  agentDir: string;
  /** Text of the tool results in the request being answered. */
  toolResult: string;
}
export type Reply = Block[] | ((context: ReplyContext) => Block[]);

export interface Script {
  main: Reply[];
  /** Replies of the inbox-searcher subagent. */
  searcher?: Reply[];
}

export interface ModelRequest {
  from: 'main' | 'searcher';
  /** The system prompt, as text. */
  system: string;
  /** Every message of the request, as text. */
  messages: { role: string; text: string }[];
  toolNames: string[];
}

export const say = (text: string): TextBlock => ({ type: 'text', text });
export const use = (name: string, input: Record<string, unknown>): ToolUse => ({ type: 'tool_use', name, input });

/** Opens the prompt in agent/.claude/agents/inbox-searcher.md. */
const SEARCHER = 'You are an email search specialist';

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (block.type === 'text') return block.text;
      if (block.type === 'tool_result') return textOf(block.content);
      if (block.type === 'tool_use') return `${block.name} ${JSON.stringify(block.input)}`;
      return '';
    })
    .join('\n');
}

function events(blocks: Block[], model: string, id: string): string {
  const send = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const stop_reason = blocks.some(({ type }) => type === 'tool_use') ? 'tool_use' : 'end_turn';
  return [
    send('message_start', {
      message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage },
    }),
    ...blocks.flatMap((block, index) => [
      send('content_block_start', {
        index,
        content_block:
          block.type === 'text'
            ? { type: 'text', text: '' }
            : { type: 'tool_use', id: `toolu_${id}_${index}`, name: block.name, input: {} },
      }),
      send('content_block_delta', {
        index,
        delta:
          block.type === 'text'
            ? { type: 'text_delta', text: block.text }
            : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      }),
      send('content_block_stop', { index }),
    ]),
    send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } }),
    send('message_stop', {}),
  ].join('');
}

export async function startScriptedModel(script: Script, agentDir: string) {
  const requests: ModelRequest[] = [];
  const problems: string[] = [];
  const next = { main: 0, searcher: 0 };

  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    if (!request.url?.startsWith('/v1/messages') || request.url.includes('count_tokens')) {
      response.writeHead(404).end('{}');
      return;
    }
    const body = JSON.parse(raw);
    const messages = body.messages.map((message: any) => ({ role: message.role, text: textOf(message.content) }));
    const system = textOf(body.system);
    const last = body.messages.at(-1);
    const stream = (blocks: Block[]) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(events(blocks, body.model, `msg_${crypto.randomUUID()}`));
    };

    // At its start the CLI warms up its built-in subagents. Those requests, and any without tools, are not this agent's.
    if (!body.tools?.length || /(^|\n)Warmup$/.test(messages.at(-1).text.trim())) return stream([say('ok')]);

    // A refused request is sent again without streaming. One problem is enough.
    const refuse = () => {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: problems[0] } }));
    };
    if (problems.length > 0) return refuse();

    const from = system.includes(SEARCHER) ? 'searcher' : 'main';
    requests.push({ from, system, messages, toolNames: body.tools.map((tool: any) => tool.name) });
    const reply = (script[from] ?? [])[next[from]++];
    if (!reply) {
      problems.push(`The script has only ${script[from]?.length ?? 0} replies for ${from}`);
      return refuse();
    }
    const results = Array.isArray(last.content) ? last.content.filter((block: any) => block.type === 'tool_result') : [];
    let blocks: Block[];
    try {
      blocks = typeof reply === 'function' ? reply({ agentDir, toolResult: textOf(results) }) : reply;
    } catch (error) {
      // Left alone, the request would hang until the timeout.
      problems.push(`The script could not answer "${textOf(results)}": ${(error as Error).message}`);
      return refuse();
    }
    stream(blocks);
  });

  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    problems,
    close: () => server.close(),
  };
}
