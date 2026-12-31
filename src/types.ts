import type { StandardSchemaV1 } from '@standard-schema/spec';

/** One tool call the agent made, in the order it made them. */
export interface ToolCall {
  id: string;
  /** 1-based: the model round-trip that asked for it. */
  step: number;
  name: string;
  /** What the model sent. */
  input: unknown;
  /** What the tool returned, as it was then. Unset when it threw, was rejected, or never finished. */
  output?: unknown;
  /** Why the call failed: a schema rejection, a throw, or a timeout while it ran. */
  error?: string;
  /** How long the tool ran. Unset when it never ran, never finished, or was not timed. */
  durationMs?: number;
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/** A node of a graph that ran, for agents that are graphs. Scorers do not count it as a call. */
export interface GraphNode {
  name: string;
  /** How many tool calls were started before it. This is its place on the path. */
  afterCalls: number;
  /** 1-based: the model round-trip it started in. */
  step: number;
  output?: unknown;
  error?: string;
  durationMs?: number;
}

/** A stop on the path: a tool call, or a graph node. */
export type PathStop = Omit<ToolCall, 'id' | 'input'> & { id?: string; input?: unknown; kind?: 'node' };

/** What went to the model in one round-trip that had not gone before. */
export interface Sent {
  /** 1-based, like a call's. */
  step: number;
  messages: { role: string; content: unknown }[];
}

/** Everything one agent loop did. A driver's output usually extends it. */
export interface AgentTrace {
  toolCalls: ToolCall[];
  nodes?: GraphNode[];
  /** What the model read, as it read it: the instructions, the messages, and tool results after any shortening. */
  sent?: Sent[];
  /** The reply of the final step. */
  text: string;
  steps: number;
  finishReason: string | null;
  /** The loop was cut off by a timeout. What ran before is still here. */
  timedOut: boolean;
  usage?: TokenUsage;
  modelId?: string;
}

/** One message of the user, and what the agent answered. */
export interface Turn {
  asked?: string;
  /** The model round-trip that gave this answer. A call with a higher `step` came after it. */
  step: number;
  text: string;
  finishReason: string | null;
}

/**
 * What a check in a `*.check.ts` gets as `output`: all the turns as one trace.
 * `text` is every reply, not only the last, so that nothing said is missed.
 */
export interface Conversation extends AgentTrace {
  turns: Turn[];
}

export interface EvalCase<Input, Expected = undefined> {
  /** A readable sentence, unique in its eval. `--case` filters on it. */
  id: string;
  category?: string;
  input: Input;
  expected: Expected;
}

export interface TaskContext {
  /** The case's id. A scripted model can look up its replies by it. */
  caseId: string;
  /** The id given to `--model`. Unset means: use what production uses. */
  modelId: string | undefined;
  /** 0-based repeat of this case. */
  run: number;
}

/** A score from 0 to 1. The reason is required: a score without one only says there is more to read. */
export interface ScoreValue {
  score: number;
  reason: string;
}

/** An LLM judge. `ask` sends the schema with the prompt and throws when the reply does not fit it. */
export interface Judge {
  modelId: string;
  ask<T>(prompt: string, schema: StandardSchemaV1<unknown, T>): Promise<T>;
  passFail(prompt: string): Promise<ScoreValue>;
}

export interface ScorerArgs<Input = unknown, Output = unknown, Expected = unknown> {
  input: Input;
  output: Output;
  expected: Expected;
  caseId: string;
}

type Scored = ScoreValue | null;

/** Deterministic. Gated on. */
export interface CheckScorer<Input, Output, Expected> {
  kind: 'check';
  name: string;
  /** The tools it names, so that a name that is spelled wrong can be noticed. */
  tools?: string[];
  score: (args: ScorerArgs<Input, Output, Expected>) => Scored | Promise<Scored>;
}

/** Asks a model. Never gated on. */
export interface JudgeScorer<Input, Output, Expected> {
  kind: 'judge';
  name: string;
  score: (args: ScorerArgs<Input, Output, Expected> & { judge: Judge }) => Scored | Promise<Scored>;
}

export type Scorer<Input, Output, Expected> =
  | CheckScorer<Input, Output, Expected>
  | JudgeScorer<Input, Output, Expected>;

export type ScorerKind = 'check' | 'judge';

export interface ScoreResult extends ScoreValue {
  name: string;
  kind: ScorerKind;
}

/** A judge that failed to answer: no credits, a timeout, or a reply in the wrong shape. */
export interface Unjudged {
  name: string;
  reason: string;
}

/** What one run did and cost, whatever shape the driver's output has. */
export interface RunTrace {
  steps: number;
  tools: string[];
  /** The same calls in full, and between them the graph nodes that ran. */
  calls?: PathStop[];
  sent?: Sent[];
  usage?: TokenUsage;
  modelId?: string;
}

export interface CaseRun {
  run: number;
  durationMs: number;
  output?: unknown;
  /** The task or `trace` threw. A run with an error has no scores and fails the gate. */
  error?: string;
  trace?: RunTrace;
  scores: ScoreResult[];
  /** Judge scorers that gave no score. Left out of `scores`, because it says nothing about the agent. */
  unjudged?: Unjudged[];
}

export interface CaseResult {
  id: string;
  category?: string;
  input: unknown;
  expected: unknown;
  /** Of a conversation in production: the id of its first trace. It names the case without quoting the customer. */
  traceId?: string;
  runs: CaseRun[];
}

export interface EvalResult {
  name: string;
  startedAt: string;
  /** The `--model` override, or `production`. */
  model: string;
  judgeModel?: string;
  cases: CaseResult[];
  /** Judge scorers left out because no judge is configured. */
  skippedJudges: string[];
  warnings: string[];
}
