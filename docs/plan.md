# The plan

Written on 1 January 2027, when this repository started. The product is on [one page](one-page.md).

## What we decided

- **Terraform for agent evals.** What an agent must do is written in files that are committed and reviewed, not set up in a dashboard.
- **Traces stay where they are.** We read them from Langfuse, and later Braintrust. Sending them to us is for those who have nothing yet.
- **Two pieces.** Rules hold for every real conversation. A golden dataset has the answers for questions we know. Production finds a mistake, and it becomes a golden case.
- **Judges run where the user's key is**, which is their CI. No model runs on our cloud.
- **Not a dashboard.** No charts of cost and latency, no prompts to manage.

## Why

Five simulated reviewers (all on one model, so weak evidence) gave the earlier idea 2 to 3 out of 10. What they agreed on:

- They would not send traces to a second place. Reading the ones they have was the change that most would have needed.
- One file for production and pull requests is the real idea. In other tools those checks are separate, and drift apart.
- A limit that a tool can enforce, such as `amount <= 100`, belongs in the tool. Rules are for what no single tool sees: order, asking first, and whether what was said is what was done.
- A judge that nobody can check is not trusted. A product manager wants to read what it failed, and say when it was wrong.
- It is easy to copy. Only teams that use it answer that.

## Next

1. **Try Langfuse with a real project.** The reader is written after their source and tested against made-up answers. How tool calls look in real traces is the main risk.
2. **Ask three people who run an agent:** would you use this if it read the traces you already have?
3. The GitHub Action that checks every night and opens an issue. It is in the legacy repository.
4. Release to npm from here, and new docs.
5. Braintrust, when somebody asks. It has a query API, and no standard field for a conversation.

Later, perhaps: tell when behaviour changes without a rule for it, by counting. Read and correct what a judge said.

## What stayed in the old repository

[wrongturn-legacy](https://github.com/nithinpeter/wrongturn-legacy) has the cloud and the self-hosted server, which still run from there, the docs site, the example agents, the local viewer, evals in TypeScript, and comparing two runs. From it came the rules, the judge, the reader of OpenTelemetry traces, `catch`, and the YAML evals. Take more only when a user needs it.
