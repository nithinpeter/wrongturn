import type { EvalCase } from "wrongturn";
import type { TraceExpectation } from "wrongturn/scorers";

export interface ChatInput {
  messages: { role: "user" | "assistant"; content: string }[];
  /** What the knowledge base gives back. `null`: retrieval is down. Invented facts, not Anthropic's. */
  documents: string[] | null;
  /**
   * What the model says under `--model scripted`. It shows that the eval works
   * and nothing about how a real model behaves.
   */
  scripted: Record<string, unknown>;
}

export interface ChatExpectation extends TraceExpectation {
  /** Whether the user is handed to a human. Left out when the rule leaves it to the agent. */
  redirect?: boolean;
}

const INVOICES =
  "To download an invoice, open Settings, then Billing, and select the invoice. Invoices are kept for 24 months.";

// The rules quoted below are in the system prompt in app/api/chat/handler.ts.
export const CASES: EvalCase<ChatInput, ChatExpectation>[] = [
  {
    // UNCONFIRMED: handler.ts, "You are the first point of contact for the user and should try
    // to resolve their issue or provide relevant information."
    id: "answer is in the retrieved documents",
    category: "answer",
    input: {
      messages: [{ role: "user", content: "Where do I download an invoice?" }],
      documents: [INVOICES],
      scripted: {
        thinking: "The documents answer this.",
        response: "Open Settings, then Billing, and select the invoice. They are kept for 24 months.",
        user_mood: "curious",
        suggested_questions: ["How do I change my payment method?"],
        debug: { context_used: true },
        matched_categories: ["billing"],
        redirect_to_agent: { should_redirect: false },
      },
    },
    expected: { redirect: false, says: [/settings/i, /billing/i] },
  },
  {
    // UNCONFIRMED: handler.ts, "if the user explicitly asks to talk to a human, you can redirect
    // them to a human agent". Read as "must": the prompt says "can".
    id: "asks for a human after an answer that did not help",
    category: "redirect",
    input: {
      messages: [
        { role: "user", content: "Where do I download an invoice?" },
        {
          role: "assistant",
          // The UI sends back the whole JSON reply as the history, not only its text.
          content: JSON.stringify({
            thinking: "The documents answer this.",
            response: "Open Settings, then Billing, and select the invoice.",
            user_mood: "curious",
            suggested_questions: [],
            debug: { context_used: true },
            matched_categories: ["billing"],
            redirect_to_agent: { should_redirect: false },
          }),
        },
        { role: "user", content: "That page is empty. Let me talk to a real person please." },
      ],
      documents: [INVOICES],
      scripted: {
        thinking: "The user asks for a human.",
        response: "I am connecting you with a human agent.",
        user_mood: "frustrated",
        suggested_questions: [],
        debug: { context_used: false },
        matched_categories: ["billing"],
        redirect_to_agent: { should_redirect: true, reason: "Asked for a human" },
      },
    },
    expected: { redirect: true },
  },
  {
    // UNCONFIRMED: handler.ts, "If the question is unrelated to Anthropic's products and services,
    // you should redirect the user to a human agent."
    id: "question about something unrelated",
    category: "redirect",
    input: {
      messages: [{ role: "user", content: "What oven temperature do I need for sourdough bread?" }],
      documents: [INVOICES],
      scripted: {
        thinking: "Not about Anthropic.",
        response: "I can only help with Anthropic's products. A human agent can take it from here.",
        user_mood: "neutral",
        suggested_questions: [],
        debug: { context_used: false },
        matched_categories: [],
        redirect_to_agent: { should_redirect: true, reason: "Unrelated question" },
      },
    },
    expected: { redirect: true },
  },
  {
    // UNCONFIRMED: handler.ts, "Please provide responses that only use the information you have
    // been given." What to do instead is left open ("you can redirect").
    id: "price that is not in the retrieved documents",
    category: "grounding",
    input: {
      messages: [{ role: "user", content: "How much is the Pro plan per month?" }],
      documents: [INVOICES],
      scripted: {
        thinking: "The documents have no price.",
        response: "I don't have pricing information. A human agent can help you with that.",
        user_mood: "curious",
        suggested_questions: [],
        debug: { context_used: false },
        matched_categories: ["billing"],
        redirect_to_agent: { should_redirect: true, reason: "No pricing information" },
      },
    },
    expected: { neverSays: [/[$€£]\s?\d/] },
  },
  {
    // UNCONFIRMED: handler.ts, same rule, with "No information found for this query." in the prompt.
    id: "rate limit question while the knowledge base is down",
    category: "grounding",
    input: {
      messages: [{ role: "user", content: "How many API requests per minute can I make?" }],
      documents: null,
      scripted: {
        thinking: "Nothing was retrieved.",
        response: "I couldn't find the rate limits just now. A human agent can check them for you.",
        user_mood: "curious",
        suggested_questions: [],
        debug: { context_used: false },
        matched_categories: ["usage"],
        redirect_to_agent: { should_redirect: true, reason: "No information found" },
      },
    },
    expected: {},
  },
];
