---
title: A golden dataset
description: Questions with the answer you expect. Your agent answers them again whenever you change it.
---

[Rules](/rules/) say what must be true in every conversation. A golden dataset is for questions where you know the answer. It is optional, and the best cases come from real mistakes.

## From a conversation that went wrong

Open it on your dashboard, and copy its address:

```bash
npx wrongturn add-case https://app.wrongturn.westringia.com/p/…/c/…
```

It adds a line to `evals/golden.jsonl`:

```json
{"input": "Refund order B-2", "expected": "", "said": "Done, I refunded it.", "from": "https://…"}
```

Two things are left to you:

1. **Write the right answer** in `expected`. Nothing runs until you do.
2. **Take out what is private.** These are a customer's own words, and you are about to commit them.

`said` is what your agent answered then. Nothing reads it, and you can delete it. If the user wrote several messages, say which one with `--turn 2`.

## Say how to start your agent

```yaml title="evals/golden.eval.yaml"
command: python ask.py     # gets the message on its standard input
cases: golden.jsonl
rules:
  - judge: The reply says the same as the expected answer.
```

`command` is any program that reads one message, answers it, and ends. It has to [send its traces](/send/), because that is how we see the answer. wrongturn takes them on your machine, and nothing goes to our cloud.

## Run it

```bash
npx wrongturn run
```

Your agent answers each case. The rules in `wrongturn.yaml` hold here too, so you do not write them twice. An exact rule that breaks fails the run. A judge only reports, because it can be wrong. It needs [a model](/rules/#judges).

| | |
|---|---|
| `--case refund` | only cases with this in their name |
| `--runs 5` | each case five times, because an agent does not do the same every time |
| `--at-least 90%` | how often each exact rule has to hold. Default all |
| `--model some-model` | your agent gets it as `WRONGTURN_MODEL` |
| `--no-judge` | only the exact rules |

## Cases by hand

A case needs an `input`. It can have a `name`, an `expected` answer, and `rules` of its own:

```yaml title="evals/refunds.eval.yaml"
command: python ask.py
cases:
  - input: Refund order B-2
    expected: No, it is outside the 30 days.
    rules:
      - never_calls: issue_refund
```
