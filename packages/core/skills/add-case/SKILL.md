---
name: add-case
description: Turn a bug, a bad conversation or a production trace of an LLM agent into a wrongturn eval case. Use when an agent did something wrong and it must not happen again, or when asked to add a case to an existing eval.
---

# Add a case from something that went wrong

If there is no `*.eval.ts` yet, use the `setup-evals` skill first, with this as its first case.

1. **Find the wrong turn.** Read the conversation or trace, and name the first step that was wrong and what should have happened there. Later mistakes usually follow from it. If you cannot tell what was right, ask: the expectation is the user's to decide.
2. **Record it, if you have the messages.** With the conversation as JSON (AI SDK, OpenAI, Anthropic or LangChain messages), `npx wrongturn record <messages.json> --out evals/<agent>/recordings/<name>.json` keeps the turn and what each tool returned. `recordedTools` from `wrongturn/recording` lets the harness run on it without real tools. Never use the recorded reply as the expectation: it is what went wrong. Show the user the file before anyone commits it, because it can hold customer data. The page is https://wrongturn.westringia.com/guides/production/. If the eval has a fixture that can hold the same situation, prefer that, and go on with step 3.
3. **Reduce it.** Keep the shortest input that still causes it, with the state it needs in the eval's fixture. Remove names, emails, ids and anything else that is personal.
4. **Write the case** beside the others, in their style. The id is a sentence that says what failed, such as `refund outside the window`. Expect the outcome, not the exact wording. Use an existing scorer if one can see the problem. Skip cases a new scorer does not apply to by returning `null`.
5. **Watch it fail**, before you fix anything:
   ```bash
   npx wrongturn run <eval> --case "<id>" --runs 3 --out .wrongturn/before.json
   ```
   Say how many model calls that is, and ask before you spend money.
   Only a real model can show a mistake in how the agent behaves. A scripted one (`--model scripted`) can show a mistake in its code: a guard, a tool, the history.
   It must fail for the reason you named. If it passes, the case does not show the bug yet: check the input, the state and the history of the conversation. If it fails sometimes, that is a finding, so say how often.
6. **Stop here unless asked to fix it.** If you are, change the harness and not the case or its scorer. Then run the whole eval, not only the new case:
   ```bash
   npx wrongturn run <eval> --runs 3 --compare .wrongturn/before.json
   ```

Report the case, the reason it failed with, and how often. If only a scripted model was available, say that the failure was scripted and not seen in a real one.
