import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type BaseMessage, AIMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import { DynamicStructuredTool, type StructuredToolInterface } from '@langchain/core/tools';
import { MemoryManager } from '../../src/memory/index.js';
import type { ScriptedReply } from './cases.js';

const NOW = Date.parse('2026-03-02T15:00:00Z');

/** Real code is safe for these: they touch only the workspace, or a network that `openWorld` answers. */
const RUN_FOR_REAL = new Set([
  'get_financials', 'get_market_data', 'read_filings', 'stock_screener',
  'read_file', 'write_file', 'edit_file', 'memory_search', 'memory_get', 'memory_update',
  'heartbeat', 'skill', 'ask_user_question',
]);

/**
 * Everything else keeps its name, description and schema, and does nothing: also a tool added later.
 * `cron` is among them because it can run a job now, with a second agent that has no stand-ins.
 */
export function standInTools(shell: string[]) {
  return (tool: StructuredToolInterface): StructuredToolInterface => {
    if (RUN_FOR_REAL.has(tool.name)) return tool;
    return new DynamicStructuredTool({
      name: tool.name,
      description: tool.description,
      schema: tool.schema,
      func: async (input: { command?: string }) => {
        if (tool.name === 'bash') shell.push(input.command ?? '');
        return JSON.stringify({ data: { error: `${tool.name} is not available right now.` } });
      },
    });
  };
}

/** Invented on purpose: a model that answers from memory gets them wrong. */
const REVENUE: Record<string, number> = { AAPL: 431_700_000_000, MSFT: 298_400_000_000 };

function financialData(url: URL): Response {
  const revenue = REVENUE[url.searchParams.get('ticker')?.toUpperCase() ?? ''];
  const statements = [
    { report_period: '2025-12-31', fiscal_period: '2025-FY', revenue, operating_income: revenue * 0.3, net_income: revenue * 0.25 },
  ];
  if (revenue && url.pathname === '/financials/income-statements/') return Response.json({ income_statements: statements });
  if (revenue && url.pathname === '/financials/') return Response.json({ financials: { income_statements: statements } });
  return new Response(null, { status: 404, statusText: 'Not Found' });
}

function changedFiles(root: string, before: Record<string, string>): Record<string, string> {
  const changed: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name).slice(root.length + 1);
    // The agent's own bookkeeping.
    if (/^\.dexter\/(scratchpad|cache|tool-results|memory\/index\.sqlite)/.test(path)) continue;
    const content = readFileSync(join(root, path), 'utf8');
    if (content !== before[path]) changed[path] = content;
  }
  for (const path of Object.keys(before)) {
    if (!(path in changed) && !readdirSync(dirname(join(root, path))).includes(path.split('/').at(-1)!)) changed[path] = '';
  }
  return changed;
}

/**
 * A workspace, a clock and a network of its own. Dexter finds its state through
 * the working directory and a singleton, so only one can be open at a time:
 * the eval needs `concurrency: 1`.
 */
export function openWorld(files: Record<string, string>, options: { modelMayCall: boolean }) {
  const before = {
    ...files,
    // Keyword search only: embeddings would be paid calls to a provider.
    '.dexter/settings.json': JSON.stringify({ memory: { embeddingProvider: 'none' } }),
  };
  const real = { cwd: process.cwd(), Date: globalThis.Date, fetch: globalThis.fetch, tracing: process.env.LANGSMITH_TRACING };
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dexter-eval-')));
  for (const [path, content] of Object.entries(before)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  // Starts at NOW and runs on, so that durations and timeouts still work.
  const offset = NOW - real.Date.now();
  globalThis.Date = class extends real.Date {
    constructor(...args: unknown[]) {
      super(...((args.length > 0 ? args : [real.Date.now() + offset]) as [number]));
    }
    static now() {
      return real.Date.now() + offset;
    }
  } as DateConstructor;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'api.financialdatasets.ai') return financialData(url);
    if (options.modelMayCall) return real.fetch(input, init);
    throw new Error(`The eval blocked a request to ${url.hostname}`);
  }) as typeof fetch;

  process.env.LANGSMITH_TRACING = 'false';
  process.chdir(root);
  MemoryManager['instance'] = null;

  return {
    changed: () => changedFiles(root, before),
    close() {
      MemoryManager['instance']?.['indexer']?.stopWatching();
      MemoryManager['instance']?.['db']?.close();
      MemoryManager['instance'] = null;
      process.chdir(real.cwd);
      globalThis.Date = real.Date;
      globalThis.fetch = real.fetch;
      if (real.tracing === undefined) delete process.env.LANGSMITH_TRACING;
      else process.env.LANGSMITH_TRACING = real.tracing;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Says its lines in order, whatever it is asked. It shows that the eval works, and nothing about the agent. */
export class ScriptedModel extends BaseChatModel {
  private next = 0;

  constructor(private readonly script: ScriptedReply[]) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  override bindTools() {
    return this;
  }

  async _generate(_messages: BaseMessage[]): Promise<ChatResult> {
    const reply = this.script[this.next];
    if (!reply) throw new Error(`The script has only ${this.script.length} replies`);
    this.next += 1;
    const message = new AIMessage({
      content: reply.text ?? '',
      tool_calls: (reply.calls ?? []).map((call, index) => ({ ...call, id: `call-${this.next}-${index + 1}` })),
    });
    return { generations: [{ text: reply.text ?? '', message }] };
  }
}
