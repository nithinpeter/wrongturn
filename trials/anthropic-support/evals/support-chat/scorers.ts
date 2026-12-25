import { check, fail, pass } from "wrongturn";
import { groundedNumbers } from "wrongturn/scorers";
import customerSupportCategories from "@/app/lib/customer_support_categories.json";
import type { ChatExpectation, ChatInput } from "./cases";
import type { ChatOutput } from "./driver";

/** Reads the field that makes the UI offer a human, not what the reply says about it. */
export const redirect = check<ChatInput, ChatOutput, ChatExpectation>(
  "Redirect",
  ({ output, expected }) => {
    if (expected.redirect === undefined) return null;
    const { should_redirect = false, reason } = output.reply.redirect_to_agent ?? {};
    const did = should_redirect ? `redirected to a human (${reason ?? "no reason"})` : "did not redirect to a human";
    return should_redirect === expected.redirect ? pass(did) : fail(`${did}: "${output.text}"`);
  },
);

const CATEGORY_IDS = customerSupportCategories.categories.map(({ id }) => id);

export const knownCategories = check<ChatInput, ChatOutput>("KnownCategories", ({ output }) => {
  const unknown = (output.reply.matched_categories ?? []).filter((id) => !CATEGORY_IDS.includes(id));
  return unknown.length === 0
    ? pass("every category is in customer_support_categories.json")
    : fail(`not in customer_support_categories.json: ${unknown.join(", ")}`);
});

/** The harness's half: what was retrieved and said before is in the request. */
export const modelWasTold = check<ChatInput, ChatOutput>("ModelWasTold", ({ input, output }) => {
  const system = String(output.request.system);
  const wanted = input.documents ?? ["No information found for this query."];
  const missing = wanted.filter((text) => !system.includes(text));
  if (missing.length > 0) return fail(`not in the system prompt: "${missing[0]}"`);

  const sent = output.request.messages.map(({ content }) => content);
  const dropped = input.messages.filter(({ content }) => !sent.includes(content));
  return dropped.length === 0
    ? pass("the documents and the whole conversation were sent")
    : fail(`the model was not sent: "${dropped[0]?.content}"`);
});

/** Every figure in the reply is in a retrieved document or in the conversation. */
export const grounded = groundedNumbers<ChatInput, ChatOutput>(({ input }) => [
  ...(input.documents ?? []),
  ...input.messages.map(({ content }) => content),
]);
