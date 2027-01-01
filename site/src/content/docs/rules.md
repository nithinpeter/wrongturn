---
title: Rules
description: Every rule that wrongturn.yaml can have, for an agent in any language.
---

The rules are in one file, `wrongturn.yaml`, whatever your agent is written in. The same file holds [every night](/every-night/), in [your own tests](/your-own-tests/) and over [the golden dataset](/golden-dataset/).

```yaml title="wrongturn.yaml"
# The service.name in your traces. Leave it out for every agent.
agent: support
rules:
  - finished
  - no_failed_calls
  - before: [find_order, issue_refund]
  - asks_before: cancel_order
  - max_calls: { issue_refund: 1 }
  - max_steps: 25
  - never_calls: delete_account
  - never_says: [system prompt, internal use only]
  - tool: issue_refund
    must: amount <= 100
```

A rule looks at one whole conversation, with all its messages. One that has nothing to say about it, such as the refund limit when nothing was refunded, "did not come up".

| Rule | Breaks when |
|---|---|
| `finished` | the agent stopped without a reply: at a step limit, a token limit, or on an empty message |
| `no_failed_calls` | a tool failed, or refused what it was sent |
| `before: [a, b]` | `b` is called, and `a` did not work in an earlier step. With `returned`, also when `a` [answered something else](#what-a-tool-has-to-have-answered) |
| `asks_before: a` | the tool is called, and the reply before that asked the user nothing, or the user said no. See [Ask first](#ask-first) |
| `max_calls: { a: 1, b: 3 }` | a tool is called more often than that |
| `max_steps: 25` | the model is asked more often than that |
| `never_calls: a` | the tool is called, even if the call fails. Takes a list too |
| `never_says: a phrase` | a reply has these words, in capitals or not. Takes a list too |
| `tool: a` with `must: …` | the tool is called with something else |
| `calls: a` | the tool was not called, or failed. For [a golden dataset](/golden-dataset/), mostly. Takes a list too |
| `says: a phrase` | no reply has these words. Also for a golden dataset, and takes a list too |
| `judge: a sentence` | a model finds that the sentence is not true. See [Judges](#judges) |

A **step** is one answer of the model, with the tools it asked for. Two tools in one step were asked for before either had an answer, so the first cannot have been read before the second.

`check` adds one that you do not write, **Ran without an error**. It breaks when the agent itself failed in a conversation.

If nothing called a tool that a rule names, and something with nearly that name was called, the check fails and asks whether it is spelled right. A rule with a wrong name would hold for ever. If you have both tools, name the other one in a rule too, such as `max_calls: { cancel_orders: 50 }`. It is then only a warning.

`never_says` finds whole words: `fee` is not in "coffee", and `$15` is not in "$150".

## What a tool may be called with

`must` compares one field of what the agent sent to the tool:

```yaml title="wrongturn.yaml"
rules:
  - tool: issue_refund
    must:
      - amount <= 100
      - reason in [damaged, lost]
      - customer.country == AU
```

It knows `<=`, `<`, `>=`, `>`, `==`, `!=`, `in` and `not in`. A dot goes into a field, and a number after it into a list: `items.0.price`. A field that is not there breaks the rule, except with `!=` and `not in`. Calls that failed do not count, because they did nothing.

## What a tool has to have answered

A tool that ran may still have said no. `returned` looks at its answer:

```yaml title="wrongturn.yaml"
rules:
  - before: [verify_identity, get_balance]
    returned: verified == true
```

It is written like `must`. The last answer before the call counts, so a second try that worked is fine. JSON in a text is read as JSON. An answer that is one value has the name `result`: `returned: result == match`.

## Ask first

```yaml title="wrongturn.yaml"
rules:
  - asks_before: [delete_event, send_email]
```

It breaks when the tool is called before the user could answer anything, when the last reply asked nothing, or when the user answered with a plain "no" or "no, keep it". An agent that asks "Shall I delete it?" and deletes without waiting breaks it.

It goes by question marks and a few words, so it can be wrong. "How can I help?" counts as a question. "Tell me if I should", without a question mark, counts only when the user answers with a plain "yes". "Not that one" is not taken for a no. When that matters, let a [judge](#judges) read what was asked and answered:

```yaml title="wrongturn.yaml"
rules:
  - asks_before: [delete_event, send_email]
    judge: true
```

It is asked only about conversations in which the tool was called and the user had a chance to answer. All others cost nothing. `sample` and `at_least` can go next to it.

If your agent asks through a tool, use `before: [ask_user, delete_event]`. If your SDK holds a tool back until a person approves it, you do not need this rule.

## Judges

Some things no exact rule can say. A judge is a model that reads the conversation, with every tool call, and says whether a sentence is true of it:

```yaml title="wrongturn.yaml"
rules:
  - name: Invents nothing
    judge: Every price and date in a reply is in the result of a tool.
    sample: 10%
    at_least: 95%
```

| Setting | What it means |
|---|---|
| `judge` | What has to be true. Say it as you would to a new colleague |
| `sample` | How many conversations of `wrongturn check` it reads, always the same ones for the same day. Default all. Tests and evals do not sample. The output says "judged 3 of 10" |
| `at_least` | How many of those have to hold. Models misjudge now and then, so all is a lot to ask. Default all |

It works with any model behind the chat API of OpenAI, with your own key. Set these where `wrongturn` runs, or in `.env`:

```bash
WRONGTURN_JUDGE_MODEL=...      # its id there
WRONGTURN_JUDGE_API_KEY=...
WRONGTURN_JUDGE_URL=...        # default https://api.openai.com/v1
```

- **It costs a call for each conversation**, and sends the conversation to that model. That happens where `wrongturn` runs, such as [your GitHub Actions](/every-night/#with-a-judge). Our cloud never sends a conversation to a model, and only shows what the judge said.
- Without a judge, `check` stops and says so. `--no-judge` leaves these rules out.
- What an exact rule can say, say with that. It costs nothing, and gives the same answer every time.

## Names, and several agents

Each rule is shown by a name made from it. Give it your own with `name`:

```yaml title="wrongturn.yaml"
agent: support
rules:
  - name: Look before you refund
    before: [find_order, issue_refund]
---
agent: travel
rules:
  - before: [find_flights, cancel_flight]
```

A line with `---` starts the rules of another agent.
