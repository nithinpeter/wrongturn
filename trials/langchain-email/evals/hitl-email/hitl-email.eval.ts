import { defineEval } from "wrongturn";
import { finished, traceScorers } from "wrongturn/scorers";
import { CASES } from "./cases.js";
import { handleEmail } from "./driver.js";
import { emailScorers } from "./scorers.js";

export default defineEval({
  name: "hitl-email",
  cases: CASES,
  task: handleEmail,
  // `finished` wants a closing reply; this agent stops on a `Done` call. See `Ended`.
  scorers: [
    ...traceScorers.filter((scorer) => scorer !== finished),
    ...emailScorers,
  ],
});
