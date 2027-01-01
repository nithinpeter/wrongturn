---
title: Traces in Langfuse
description: Check conversations that are in Langfuse already. Experimental.
---

**Experimental.** It is written and tested against Langfuse's documentation, and no team has used it on a real project yet. [Tell us](https://github.com/nithinpeter/wrongturn/issues) what it gets wrong.

If your agent sends its traces to Langfuse, `check` can read them there. Nothing changes in your agent or in Langfuse.

```yaml title="wrongturn.yaml"
agent: support
traces: langfuse
rules:
  - before: [read_policy, issue_refund]
```

```bash
export LANGFUSE_PUBLIC_KEY=… LANGFUSE_SECRET_KEY=…
export LANGFUSE_BASE_URL=…     # when it is not their cloud in the EU
npx wrongturn check
```

To read one environment: `traces: { from: langfuse, environment: production }`. A server of your own needs version 4 of Langfuse.

The result is in the log and in the issue, which link to Langfuse. Our dashboard and `add-case` are for traces on our cloud.
