# wrongturn

**Evals for your agent, as code. Rules for what must always be true, and a golden dataset for the answers you know. Both live in your repository.**

## The problem

When normal software breaks, it throws an error. When an agent breaks, it says "Done, I've refunded you" and everything looks fine. The refund never happened, and you hear it from the customer.

You may already collect traces. But the checks on them live in someone's dashboard, and the checks in your pull requests are different ones. The two drift apart.

## What it does

### Rules, for every real conversation

Nobody knows the right answer to a question a customer has not asked yet. You do know what must always be true. You commit it as one file:

```yaml
# wrongturn.yaml
agent: support
rules:
  - before: [verify_identity, change_address]
  - asks_before: cancel_order
  - max_calls: { issue_refund: 1 }
  - name: Does what it says
    judge: When a reply says that something was done, a tool call that did it succeeded.
    sample: 20%
    at_least: 98%
```

- **Rules** are exact. They use no model, so they run on every conversation.
- **Judges** are a sentence that has to be true. A model reads a sample of conversations and says whether it is, and why.

### A golden dataset, for the answers you know

These are questions with the answer you expect. Your agent runs on each one, when you change its prompt, model or code:

```yaml
# evals/support.eval.yaml
command: python ask.py     # how to run your agent
cases: golden.jsonl
rules:
  - judge: The reply says the same as the expected answer.
```

```json
{"input": "Refund order B-2", "expected": "No, it is outside the 30 days."}
```

It is optional, and you do not have to invent 50 questions on the first day. Start with the rules. When production shows a mistake, `wrongturn add-case` makes a case of that conversation, and you write the right answer.

A change to the rules or the dataset is a pull request, like any other change.

## Where the traces come from

- **From us:** point your agent's OpenTelemetry at our cloud. It keeps the traces, and shows the conversations and what the checks found.
- **From Langfuse,** with a read key. Nothing changes in your agent. Experimental.
- **From a file** of OpenTelemetry traces.

## Where it runs

- **Every night in your CI,** over yesterday's real conversations. It opens an issue when something broke, with links to the conversations.
- **On every pull request,** over what your agent does in your own tests, and on the golden dataset. Exact rules can stop a merge. On the golden dataset a judge only reports, because it can be wrong.

The rules are the same file at night, in your tests and on the golden dataset. Judges use your own model key, in your CI. No model runs on our cloud.

wrongturn finds mistakes after they happen. A limit that one tool can enforce, such as a maximum refund, belongs in that tool. This is for what no single tool can see: the order of things, asking first, and whether what the agent said is what it did.

## Price

The tool is open source and free. You pay only if we host your traces.

## Where it is today

Working: rules, judges, the golden dataset, the nightly check that opens an issue, the cloud with its dashboard, checks in pull requests.
Built, not yet tried with a real project: reading from Langfuse.
Not built: reading from Braintrust, and a server of your own.
No outside team uses it in production yet.
