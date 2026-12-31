# wrongturn

**Evals for your AI agent, as code.** Rules for what must always be true, checked against the traces you already have. A golden dataset for the answers you know. Both live in your repository.

> Being rebuilt. The version on npm is the [older one](https://github.com/nithinpeter/wrongturn-legacy). What this is becoming is on [one page](docs/one-page.md), and what is next is in [the plan](docs/plan.md).

## Rules, over real conversations

```yaml
# wrongturn.yaml
agent: support
traces: langfuse
rules:
  - before: [read_policy, issue_refund]
  - max_calls: { issue_refund: 1 }
  - name: Does what it says
    judge: When a reply says that something was done, a tool call that did it succeeded.
    sample: 20%
    at_least: 98%
```

```bash
export LANGFUSE_PUBLIC_KEY=… LANGFUSE_SECRET_KEY=…   # and LANGFUSE_BASE_URL outside the EU
wrongturn check
```

It reads yesterday's conversations, holds each against the rules, and exits 1 when one broke. It changes nothing in Langfuse.

| Traces | In `wrongturn.yaml` |
|---|---|
| Langfuse | `traces: langfuse`, or `traces: { from: langfuse, environment: production }` |
| A wrongturn server | `traces: wrongturn`, with `WRONGTURN_URL` and `WRONGTURN_API_KEY` |
| A file of OpenTelemetry traces | `wrongturn check --from traces.jsonl` |

A server of your own needs version 4 of Langfuse. A judge is any model behind the chat API of OpenAI: `WRONGTURN_JUDGE_MODEL`, `WRONGTURN_JUDGE_API_KEY` and `WRONGTURN_JUDGE_URL`.

## A golden dataset

```yaml
# evals/support.eval.yaml
command: python ask.py     # gets the message on its standard input
cases: golden.jsonl        # {"input": "Refund order B-2", "expected": "No, it is outside the 30 days."}
rules:
  - judge: The reply says the same as the expected answer.
```

`wrongturn run` starts your agent for each case. The rules of `wrongturn.yaml` hold here too, so nothing is written twice. A judge never fails the run, because it can be wrong.

## Your own tests

`wrongturn catch -- pytest` runs any command, and holds what your agent did in it against the same rules.

## Working on it

`pnpm install`, then `pnpm check`: it typechecks, builds and tests.

[MIT](LICENSE)
