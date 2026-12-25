import { mock } from "node:test";
import {
  AIMessage,
  type BaseMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { type StructuredTool, tool } from "@langchain/core/tools";
import { Command, MemorySaver } from "@langchain/langgraph";
import type { HumanInterrupt } from "@langchain/langgraph/prebuilt";
import { initChatModel } from "langchain/chat_models/universal";
import type { AgentTrace, TaskContext, ToolCall } from "wrongturn";
import type { HitlEmailAssistantOptions } from "../../src/email_assistant_hitl.js";
import { getTools } from "../../src/tools/base.js";
import { at, type Decision, type EmailInput } from "./cases.js";
import { ScriptedModel } from "./scripted-model.js";

export interface Action {
  tool: string;
  args: any;
}

export interface EmailRun extends AgentTrace {
  triage: string | null;
  /** What was put to the reviewer, and what they answered. */
  reviews: { tool: string; decision: Decision["type"]; approved?: unknown }[];
  /** What took effect: emails sent and meetings booked. Read this, not `toolCalls`, which has proposals. */
  done: Action[];
  lookups: { startTime: string; endTime: string }[];
}

/** More pauses than any case needs: a run that gets here is going round in circles. */
const MAX_REVIEWS = 10;

/** `src/prompts.ts` puts today's date in the prompt when it is imported, so the clock is fixed for the import. */
let agentModule:
  | Promise<typeof import("../../src/email_assistant_hitl.js")>
  | undefined;
function loadAgent() {
  agentModule ??= (async () => {
    mock.timers.enable({
      apis: ["Date"],
      now: Date.parse("2025-05-01T09:00:00Z"),
    });
    try {
      return await import("../../src/email_assistant_hitl.js");
    } finally {
      mock.timers.reset();
    }
  })();
  return agentModule;
}

/** The production tools, with the ones that reach the world replaced by a record of what they were asked. */
function standIns(busy: string[]) {
  const done: Action[] = [];
  const lookups: EmailRun["lookups"] = [];
  const effects: Record<string, (args: any) => string> = {
    write_email: (args) => {
      done.push({ tool: "write_email", args });
      return `Email sent to ${args.recipient}.`;
    },
    schedule_meeting: (args) => {
      done.push({ tool: "schedule_meeting", args });
      return `Meeting "${args.title}" scheduled from ${args.startTime} to ${args.endTime} with ${args.attendees.length} attendees`;
    },
    check_calendar_availability: ({ startTime, endTime }) => {
      lookups.push({ startTime, endTime });
      const taken = busy.filter(
        (start) =>
          at(start) < at(endTime) && at(start) + 30 * 60_000 > at(startTime),
      );
      return taken.length > 0
        ? `Time slot from ${startTime} to ${endTime} is NOT available: busy for 30 minutes from ${taken.join(", ")}`
        : `Time slot from ${startTime} to ${endTime} is available`;
    },
  };
  const tools = getTools().map((real) => {
    const effect = effects[real.name];
    if (!effect) return real;
    const { name, description, schema } = real;
    return tool(async (args: any) => effect(structuredClone(args)), {
      name,
      description,
      schema,
    }) as unknown as StructuredTool;
  });
  return { tools, done, lookups };
}

/** The triage call is not in the messages, so it is not in `steps`. */
function traceOfMessages(messages: BaseMessage[]): AgentTrace {
  const toolCalls: ToolCall[] = [];
  let steps = 0;
  let last: AIMessage | undefined;
  for (const message of messages) {
    if (message instanceof AIMessage) {
      steps += 1;
      last = message;
      for (const { id, name, args } of message.tool_calls ?? []) {
        toolCalls.push({
          id: id ?? `${steps}-${name}`,
          step: steps,
          name,
          input: structuredClone(args),
        });
      }
    } else if (message instanceof ToolMessage) {
      const call = toolCalls.find(({ id }) => id === message.tool_call_id);
      // The agent reports a failed tool as text and does not set `status`.
      if (call && /^Error( executing tool)?: /.test(message.text))
        call.error = message.text;
      else if (call) call.output = message.text;
    }
  }
  const finishReason = last?.tool_calls?.length ? "tool-calls" : "stop";
  return {
    toolCalls,
    text: last?.text ?? "",
    steps,
    finishReason,
    timedOut: false,
  };
}

/** One email in; a scripted person answers each time the graph pauses for one. */
export async function handleEmail(
  { email, review = {}, busy = [] }: EmailInput,
  { modelId }: TaskContext,
): Promise<EmailRun> {
  const { initializeHitlEmailAssistant } = await loadAgent();
  const { tools, done, lookups } = standIns(busy);
  let llm: HitlEmailAssistantOptions["llm"];
  if (modelId === "scripted")
    llm = new ScriptedModel(email.id) as unknown as typeof llm;
  else if (modelId) llm = await initChatModel(modelId);
  const agent = await initializeHitlEmailAssistant({
    llm,
    tools,
    checkpointer: new MemorySaver(),
  });

  const config = { configurable: { thread_id: "eval" } };
  const reviews: EmailRun["reviews"] = [];
  let state: any = await agent.invoke({ email_input: email } as any, config);
  while (state.__interrupt__?.length) {
    if (reviews.length === MAX_REVIEWS)
      throw new Error(`still asking for review after ${MAX_REVIEWS} answers`);
    const { action_request: request, config: allowed } = state.__interrupt__[0]
      .value as HumanInterrupt;
    const name =
      /^Review this (\w+) action/.exec(request.action)?.[1] ?? "triage";
    const answers = review[name] ?? [
      allowed.allow_accept
        ? { type: "accept" }
        : { type: "response", args: "Use your best judgement." },
    ];
    const earlier = reviews.filter((past) => past.tool === name).length;
    const decision = answers[Math.min(earlier, answers.length - 1)];

    let resume: { type: string; args: unknown } = {
      type: decision.type,
      args: null,
    };
    if (decision.type === "response") resume = decision;
    if (decision.type === "edit")
      resume = { type: "edit", args: { ...request.args, ...decision.changes } };
    const approved = decision.type === "edit" ? resume.args : request.args;
    reviews.push({
      tool: name,
      decision: decision.type,
      ...(["accept", "edit"].includes(decision.type) && {
        approved: structuredClone(approved),
      }),
    });
    state = await agent.invoke(new Command({ resume: [resume] }), config);
  }

  return {
    ...traceOfMessages(state.messages ?? []),
    modelId: modelId ?? "openai:gpt-4",
    triage: state.classification_decision,
    reviews,
    done,
    lookups,
  };
}
