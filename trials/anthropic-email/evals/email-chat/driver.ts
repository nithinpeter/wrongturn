/** Runs production's `Session` with the real Claude Code CLI, in a copy of `agent/`. */
import { type Options, query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentTrace } from 'wrongturn';
import { AIClient } from '../../ccsdk/ai-client';
import { Session } from '../../ccsdk/session';
import { type Email, inbox, mailboxFetch } from './mailbox';
import { type ModelRequest, type Script, startScriptedModel } from './scripted-model';

const PROJECT = path.resolve(__dirname, '../..');
/** Where `search_inbox` writes its results, whatever the working directory. */
const LOGS = path.join(PROJECT, 'logs');
const TIMEOUT = 180_000;

export interface Output extends AgentTrace {
  /** The reply to each user message. */
  replies: string[];
  /** Files the run created or changed, by path from the project root. */
  files: Record<string, string>;
  mailbox: Email[];
  /** What the model was sent. Only known with a scripted model. */
  sent?: ModelRequest[];
}

/** Built-in tools that stay inside the copy. Every other one, also one added later, is refused. */
const SAFE = /^(Read|Glob|Grep|LS|Write|Edit|MultiEdit|TodoWrite|Skill|Task|TaskOutput|AgentOutputTool|mcp__email__.*)$/;
const NOT_HERE = 'Not available in this eval:';
/** A hook that says no is the design at work, not a failed call: this file's, and the one in ccsdk/ai-client.ts. */
const REFUSED = new RegExp(`${NOT_HERE}|^Hook PreToolUse:|^Script files `);
/** How the tools in ccsdk/custom-tools.ts report a failure: as ordinary text. */
const FAILED = /^Error (searching inbox|reading emails):/;

const inside = (parent: string, file: string) => file === parent || file.startsWith(parent + path.sep);

function guard(root: string) {
  return async (input: any) => {
    const { tool_name: name, tool_input: args = {} } = input;
    const target = args.file_path ?? args.path;
    const file = target && path.resolve(input.cwd ?? root, target);
    const readsLog = /^(Read|Glob|Grep|LS)$/.test(name) && file && inside(LOGS, file);
    if (SAFE.test(name) && (!file || inside(root, file) || readsLog)) return { continue: true };
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'deny' as const,
        permissionDecisionReason: `${NOT_HERE} ${name}${file ? ` on ${file}` : ''}`,
      },
    };
  };
}

function snapshot(root: string): Record<string, string> {
  const entries = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return Object.fromEntries(
    entries.map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(root, file), fs.readFileSync(file, 'utf8')];
    })
  );
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((block) => block.text ?? '').join('') : '';
}

/** One trace of every message the SDK reported, over all turns. A subagent's steps count too. */
function traceOfMessages(messages: SDKMessage[]): AgentTrace {
  const steps: string[] = [];
  const trace: AgentTrace = { toolCalls: [], text: '', steps: 0, finishReason: null, timedOut: false };
  for (const message of messages) {
    if (message.type === 'assistant') {
      // The SDK reports one reply as several messages, one for each block.
      if (!steps.includes(message.message.id)) steps.push(message.message.id);
      if (!message.parent_tool_use_id) trace.modelId = message.message.model;
      for (const block of message.message.content) {
        if (block.type !== 'tool_use') continue;
        const step = steps.indexOf(message.message.id) + 1;
        trace.toolCalls.push({ id: block.id, step, name: block.name, input: structuredClone(block.input) });
      }
    } else if (message.type === 'user' && Array.isArray(message.message.content)) {
      for (const block of message.message.content) {
        if (block.type !== 'tool_result') continue;
        const call = trace.toolCalls.find(({ id }) => id === block.tool_use_id);
        const text = resultText(block.content);
        if (call && ((block.is_error && !REFUSED.test(text)) || FAILED.test(text))) call.error = text;
        else if (call) call.output = text;
      }
    } else if (message.type === 'result') {
      trace.finishReason = message.subtype === 'success' ? 'stop' : message.subtype === 'error_max_turns' ? 'tool-calls' : message.subtype;
      trace.text = message.subtype === 'success' ? message.result : '';
      const { usage } = message;
      trace.usage ??= { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
      trace.usage.inputTokens += usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
      trace.usage.cachedInputTokens += usage.cache_read_input_tokens;
      trace.usage.outputTokens += usage.output_tokens;
    }
  }
  trace.steps = steps.length;
  return trace;
}

/** The CLI's whole environment. Nothing is inherited, so it can find no login, mailbox password or other key. */
function cliEnv(home: string, modelUrl: string | undefined): Record<string, string | undefined> {
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  if (modelUrl) {
    // The dead proxy stops anything that is not addressed to the scripted model.
    const nowhere = 'http://127.0.0.1:9';
    return {
      ...env, ANTHROPIC_API_KEY: 'scripted', ANTHROPIC_BASE_URL: modelUrl,
      HTTPS_PROXY: nowhere, HTTP_PROXY: nowhere, NO_PROXY: '127.0.0.1',
    };
  }
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('A real model needs ANTHROPIC_API_KEY in .env. Without one: --model scripted');
  return { ...env, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, HTTPS_PROXY: process.env.HTTPS_PROXY, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS };
}

/** Needs `concurrency: 1`: production reads the working directory, and `fetch` and `console` are global. */
export async function runSession(turns: string[], modelId: string | undefined, script: Script | undefined): Promise<Output> {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'email-agent-eval-')));
  const root = path.join(temp, 'project');
  const home = path.join(temp, 'home');
  const agentDir = path.join(root, 'agent');
  fs.mkdirSync(home, { recursive: true });
  // Listener logs hold real mail.
  fs.cpSync(path.join(PROJECT, 'agent'), agentDir, { recursive: true, filter: (file) => path.basename(file) !== '.logs' });
  fs.copyFileSync(path.join(PROJECT, 'CLAUDE.md'), path.join(root, 'CLAUDE.md'));
  const before = snapshot(root);
  const logsBefore = new Set(fs.existsSync(LOGS) ? fs.readdirSync(LOGS) : []);
  const hadLogs = fs.existsSync(LOGS);

  const problems: string[] = [];
  const mailProblems: string[] = [];
  const mailbox = inbox();
  const saved = { cwd: process.cwd(), fetch: globalThis.fetch, log: console.log, error: console.error };
  let model: Awaited<ReturnType<typeof startScriptedModel>> | undefined;
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), TIMEOUT);

  try {
    if (modelId === 'scripted') {
      if (!script) throw new Error('This case has no script');
      model = await startScriptedModel(script, agentDir);
    }
    const env = cliEnv(home, model?.url);
    const messages: SDKMessage[] = [];

    /** Production's options, with only the environment, the guard and the model changed. */
    const recordedQuery = (({ prompt, options = {} }: { prompt: string; options?: Options }) => {
      const running = query({
        prompt,
        options: {
          ...options,
          ...(modelId && modelId !== 'scripted' ? { model: modelId } : {}),
          env,
          abortController,
          hooks: { ...options.hooks, PreToolUse: [...(options.hooks?.PreToolUse ?? []), { hooks: [guard(root)] }] },
        },
      });
      return (async function* () {
        for await (const message of running) {
          messages.push(structuredClone(message));
          yield message;
        }
      })();
    }) as unknown as typeof query;

    process.chdir(root);
    globalThis.fetch = mailboxFetch(mailbox, mailProblems) as typeof fetch;
    console.log = console.error = () => {};

    const session = new Session('eval', undefined as never, new AIClient({}, recordedQuery));
    session.subscribe({
      data: {},
      // `Session` catches a failed query and only tells its clients.
      send: (text: string) => {
        const event = JSON.parse(text);
        if (event.type === 'error') problems.push(event.error);
      },
    } as never);

    const replies: string[] = [];
    let timedOut = false;
    for (const turn of turns) {
      await session.addUserMessage(turn);
      // The mailbox's and the script's own problems first: the rest only follows from them.
      const [cause] = [...mailProblems, ...(model?.problems ?? [])];
      if (cause) throw new Error(cause);
      timedOut = abortController.signal.aborted;
      if (timedOut) break;
      const result = messages.at(-1);
      // An outage comes back as a successful result with the error as its text.
      if (result?.type === 'result' && result.is_error && result.subtype !== 'error_max_turns')
        problems.push(`${result.subtype}: ${result.subtype === 'success' ? result.result : result.errors.join('; ')}`);
      if (problems.length > 0) throw new Error(problems.join('; '));
      replies.push(result?.type === 'result' && result.subtype === 'success' ? result.result : '');
    }

    const trace = traceOfMessages(messages);
    if (model) delete trace.usage;
    const files = Object.fromEntries(Object.entries(snapshot(root)).filter(([file, text]) => before[file] !== text));
    return { ...trace, timedOut, replies, files, mailbox, sent: model?.requests };
  } finally {
    clearTimeout(timer);
    process.chdir(saved.cwd);
    globalThis.fetch = saved.fetch;
    console.log = saved.log;
    console.error = saved.error;
    model?.close();
    // `search_inbox` writes into the project itself. Remove what this run added.
    if (fs.existsSync(LOGS)) {
      for (const file of fs.readdirSync(LOGS)) if (!logsBefore.has(file)) fs.rmSync(path.join(LOGS, file));
      if (!hadLogs) fs.rmdirSync(LOGS);
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
