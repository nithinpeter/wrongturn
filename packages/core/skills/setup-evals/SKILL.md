---
name: setup-evals
description: Set up wrongturn evals for an LLM agent in this project. Use when asked to add evals, test an agent, check a prompt, tool or model change, or when a project uses wrongturn and has no evals yet. Works with any SDK or a hand-written loop.
---

# Set up evals for an agent

The result is one eval that runs the agent's **production code**, records the path it took, and has been seen to fail when the agent is broken.

Do the steps in order. Do not write a file before step 3.

## 1. Read the agent

Find and read, from the entry point down:

- **The harness**: the code that puts together prompt, tools, model and limits.
- **The loop**: who calls the model again after a tool. An SDK, or the project itself? There may be no tools and no loop, only one call whose reply carries a decision.
- **The end**: a reply, a tool such as `Done`, a limit, or a person who says no.
- **Side effects**: every tool that reaches a database, a network, a shell, a file, a person or a payment. Look inside the tools: some call a model or start another agent.
- **The clock**: `new Date()` in a prompt or a tool.
- **State**: what is different in the world after the agent has acted.
- How the project runs its tests, on Node or Bun, and whether it has evals already. Do not replace those.

If there are several agents, take the one whose mistakes cost most, and say which you took.

## 2. Settle what should happen

Pick up to five cases. The best is something that went wrong for real, so ask. Otherwise take them from rules the project states: its prompt, tool descriptions, code, docs. Prefer:

- a request at the edge of a rule, on the side where the answer is no
- a request for something the user may not have
- one ordinary request that must keep working

**What should happen is the user's to decide, not yours.** Show the cases as a short table: what the user says, what must happen, what must not, and where the rule is written. Ask them to confirm. If nobody can answer, use only rules you can quote, and mark each case `// UNCONFIRMED: <file and rule>`.

Never look at what the agent does now and write that down as the expectation.

## 3. Make the harness callable

The eval must import the code production runs. **Never copy a prompt, a tool schema or the loop into the eval.**

If it is already a function that takes its model and its side effects as arguments, use it. If not, make the smallest change that allows that, without changing behaviour:

| What is in the way | Change |
|---|---|
| The model or a client is created inside | An optional argument whose default is today's value |
| Tools are hard-wired | An optional argument that replaces or wraps them |
| Importing the file starts a server or a CLI | Move the turn into a function, and start only when run as a program (`import.meta.main`) or from another file |
| A Next.js `route.ts`, which may export only HTTP methods | Move the body to a file beside it that the route calls |

Keep every export that exists: other code may import it. Run the project's tests and typecheck afterwards. Show the user the change to production code separately from the eval.

## 4. Write the eval

```text
evals/<agent>/
  <agent>.eval.ts     one defineEval
  cases.ts            input and expectation, as code
  driver.ts           one case in, one run of the harness out
  scorers.ts          checks that know this domain
  scripted-model.ts   replies by case id, for runs without a key
```

Read [references/drivers.md](references/drivers.md) for how to record a run with the project's SDK, and [references/scorers.md](references/scorers.md) for the scorers that exist. The driver returns an `AgentTrace` and whatever state the run left behind.

- **Stand in for side effects, and only those.** Everything step 1 listed gets an in-memory version that keeps what was done to it. The real prompt, schemas, tool code and limits run. An eval must never send, pay, delete or write for real: check this in the code before the first run. Give tools you do not know a stand-in too, so that one added later is not live. For a database, a new in-memory or temporary one per run, filled by the project's own schema and seed code, is better than a fake client.
- **New state for each run.** Build stand-ins inside the task. Cases run side by side, so if the agent keeps state in a singleton, a file or the working directory, set `concurrency: 1`.
- **Fix the clock.** Pass the date in if the harness allows it. If not, replace `Date` while the harness runs, or while it is imported if the prompt is built then, and put it back.
- **Score the state, not the claim.** "The order was not refunded" is read from the stand-in, not from the reply. A call in the trace is what the model asked for: a person or a guard may have refused it.
- **Record what the model was sent**, at least the messages of each call, and check that the conversation, retrieved documents and tool results are in it. Agents that forget are common, and a scripted model does not notice.
- **Do not let errors turn into replies.** Many agents catch a failed model call and answer with an apology. Rethrow it in the driver, so that an outage is a failed run and not a bad score.
- **Let no run use a login that is not the project's.** An SDK that starts a command-line tool passes your environment and home directory on, and may find your own account there. See the Claude Agent SDK in the drivers reference.
- **Turn off tracing and telemetry** to outside services. Some SDKs upload every run by default, and some command-line tools report their use.
- No LLM judge yet.

### Real and scripted models

Make `--model scripted` play fixed replies, and anything else run a real model. Without `--model`, `modelId` is undefined and the eval uses production's model. The task gets `{ caseId, modelId, run }`, so look the script up by `caseId`, and keep it out of the case's `input`.

| | Shows |
|---|---|
| Scripted | That tools, guards, approvals, state, history and limits work, and that the scorers notice mistakes |
| Real | How the agent behaves: whether the prompt, the tool descriptions and the model do their work |

**A scripted run says nothing about the prompt.** Tell the user which of the two has run.

## 5. Run it

```bash
npx wrongturn run <agent> --model scripted --gate --out .wrongturn/first.json
```

`--gate` makes it exit 1 on a failure. Read the saved file and check that every tool call you expect is there with its input and output. Calls that are missing usually mean the driver is not recording. A run that hangs often means that an error in the script or a stand-in was swallowed.

- **On Bun**, use `bunx --bun wrongturn run ...`. Plain `bunx` and `bun run` use Node, which cannot load `bun:` modules.
- **Keys** are read from `.env` only. For another file: `node --env-file=.env.local node_modules/wrongturn/bin/wrongturn.js run ...`. Never print a key. Keys can also switch on tools and paid calls that you did not expect.
- **Real models cost money.** Say how many calls the run makes and ask before you start one.
- If the agent's own logs bury the results, silence `console.log` in the driver, not in the agent. wrongturn's own output is not affected.
- `evals/` may be outside the project's `tsconfig.json`, or inside one with older settings. Typecheck it all the same, with a temporary config that extends the project's and includes `evals`.

## 6. See it fail

An eval that cannot fail tests nothing. For each case, break something, run it, and check that the case fails and that the reason names the problem.

- **With a scripted model**, script the mistake, and break the code: skip a guard, drop a tool's result, forget the history. Do not remove rules from the prompt, because a script cannot react to that.
- **With a real model**, remove the rule from the prompt as well.

If a case passes while broken, the case, the scorer or the driver is wrong. Fix it, never the gate. A case that is already red (step 7) needs the reverse: fix the bug for a moment and see it pass. Then undo every break, check with `git diff` that none is left, and run it again.

## 7. When it finds a real bug

It often does. Check it against the code, then **leave the case red and report it**. Do not change the expectation to make it pass, and do not fix the agent unless asked. A bug that touches every run gets one case of its own, so that the others still tell you something.

## 8. Report

- the agent and cases you chose, and which expectations nobody has confirmed
- every change to production code
- bugs it found
- what you broke, and what the eval said
- whether a real model has run, and the command to do that
- what the eval cannot see

Runs are saved in `.wrongturn/`, which ignores itself in git: they hold inputs and replies. Tell the user, and set `save: false` in the config if real customer data must not stay on disk. Do not commit unless asked.
