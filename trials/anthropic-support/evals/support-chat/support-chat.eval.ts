import { defineEval } from "wrongturn";
import { traceScorers } from "wrongturn/scorers";
import { CASES } from "./cases";
import { runChat } from "./driver";
import { grounded, knownCategories, modelWasTold, redirect } from "./scorers";

// npx wrongturn run support-chat --model scripted   no key, tests the eval and the handler
// npx wrongturn run support-chat                    production's model, one call per case
export default defineEval({
  name: "support-chat",
  cases: CASES,
  task: runChat,
  scorers: [...traceScorers, redirect, grounded, modelWasTold, knownCategories],
});
