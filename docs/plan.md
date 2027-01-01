# The plan

Written on 1 January 2027, when this repository started. The product is on [one page](one-page.md).

## What we decided

- **Terraform for agent evals.** What an agent must do is written in files that are committed and reviewed, not set up in a dashboard.
- **The cloud comes first.** Agents send their traces to it, and it shows what the checks found. Langfuse, Braintrust and a server of your own come later.
- **Two pieces.** Rules hold for every real conversation. A golden dataset has the answers for questions we know. Production finds a mistake, and it becomes a golden case.
- **Judges run where the user's key is**, which is their CI. No model runs on our cloud.
- **The dashboard shows what the checks found.** The checks are not set up there. No charts of cost and latency, no prompts to manage.

## Why

Five simulated reviewers (all on one model, so weak evidence) gave the earlier idea 2 to 3 out of 10. What they agreed on:

- They would not send traces to a second place. Reading the ones they have was the change that most would have needed.
- One file for production and pull requests is the real idea. In other tools those checks are separate, and drift apart.
- A limit that a tool can enforce, such as `amount <= 100`, belongs in the tool. Rules are for what no single tool sees: order, asking first, and whether what was said is what was done.
- A judge that nobody can check is not trusted. A product manager wants to read what it failed, and say when it was wrong.
- It is easy to copy. Only teams that use it answer that.

## Next

1. **Ask three people who run an agent** to set it up, and watch where they stop.
2. Read and correct what a judge said.
3. Langfuse with a real project, then Braintrust. How tool calls look in real traces is the main risk.
4. A server of your own.

Later, perhaps: tell when behaviour changes without a rule for it, by counting.

## What stayed in the old repository

[wrongturn-legacy](https://github.com/nithinpeter/wrongturn-legacy) has the self-hosted server, the code of the example agents, the local viewer, evals in TypeScript, and comparing two runs. Take more only when a user needs it.
