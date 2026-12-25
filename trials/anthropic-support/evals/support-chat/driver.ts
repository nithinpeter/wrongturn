import Anthropic from "@anthropic-ai/sdk";
import type { AgentTrace, TaskContext } from "wrongturn";
import { type ChatDependencies, handleChat } from "@/app/api/chat/handler";
import type { ChatInput } from "./cases";

/** The model the UI starts with: `selectedModel` in components/ChatArea.tsx. */
const PRODUCTION_MODEL = "claude-haiku-4-5-20251001";
const SCRIPTED = "scripted";

/** The JSON that the browser gets. */
export interface ChatReply {
  response: string;
  matched_categories?: string[];
  redirect_to_agent?: { should_redirect: boolean; reason?: string };
}

export interface ChatOutput extends AgentTrace {
  reply: ChatReply;
  /** What the handler sent to the model. */
  request: Anthropic.MessageCreateParamsNonStreaming;
}

/** Stands in for the provider. The handler has already written the opening brace. */
function scriptedMessage(input: ChatInput, model: string): Anthropic.Message {
  const text = JSON.stringify(input.scripted).slice(1);
  return {
    model,
    stop_reason: "end_turn",
    content: [{ type: "text", text, citations: null }],
  } as Anthropic.Message;
}

function usageOf({ usage }: Anthropic.Message): AgentTrace["usage"] {
  // A scripted message has none.
  if (!usage) return undefined;
  const cachedInputTokens = usage.cache_read_input_tokens ?? 0;
  return {
    inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + cachedInputTokens,
    cachedInputTokens,
    outputTokens: usage.output_tokens,
  };
}

let running = 0;
const log = console.log;

/** The handler logs about 20 lines per request, which hides the results. Its warnings and errors stay. */
async function withoutLogs<T>(work: () => Promise<T>): Promise<T> {
  running += 1;
  console.log = () => {};
  try {
    return await work();
  } finally {
    running -= 1;
    // Cases run side by side: the last one out puts it back.
    if (running === 0) console.log = log;
  }
}

/** One request through the production handler. Only Bedrock and, when scripted, the model are stood in for. */
export async function runChat(input: ChatInput, { modelId }: TaskContext): Promise<ChatOutput> {
  const model = modelId ?? PRODUCTION_MODEL;
  let request: ChatOutput["request"] | undefined;
  let message: Anthropic.Message | undefined;
  let modelError: unknown;

  const dependencies: ChatDependencies = {
    retrieve: async () => ({
      context: input.documents?.join("\n\n") ?? "",
      isRagWorking: input.documents !== null,
      ragSources: [],
    }),
    createMessage: async (params) => {
      request = structuredClone(params);
      try {
        message =
          model === SCRIPTED
            ? scriptedMessage(input, model)
            : await new Anthropic().messages.create(params);
        return message;
      } catch (error) {
        // The handler answers any error with the same apology, so keep the cause.
        modelError = error;
        throw error;
      }
    },
  };

  const incoming = new Request("http://localhost/api/chat", {
    method: "POST",
    body: JSON.stringify({ messages: input.messages, model, knowledgeBaseId: "eval" }),
  });
  const response = await withoutLogs(() => handleChat(incoming, dependencies));

  if (modelError) throw modelError;
  if (!request || !message) throw new Error("The handler never called the model");
  if (!response.ok) {
    throw new Error(
      `The user got an error (${response.status}). The model stopped with ${message.stop_reason} after: ${JSON.stringify(message.content)}`,
    );
  }

  const reply: ChatReply = await response.json();
  return {
    // The agent has no tools: retrieval runs before the model, and the handoff is a field of the reply.
    toolCalls: [],
    text: reply.response,
    steps: 1,
    finishReason: message.stop_reason === "end_turn" ? "stop" : message.stop_reason,
    timedOut: false,
    usage: usageOf(message),
    modelId: message.model,
    reply,
    request,
  };
}
