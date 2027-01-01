---
title: Quickstart
description: From nothing to a check every night, in about ten minutes.
next:
  link: /golden-dataset/
  label: A golden dataset
---

You need an agent that runs, and a repository on GitHub. Your agent can be in any language.

## 1. Send what it did

[Sign in](https://app.wrongturn.westringia.com) and create a project. It gives you two keys: one to send traces, and one to run checks.

Add a few lines to your agent, [for your library](/send/), and set these where it runs:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=https://app.wrongturn.westringia.com
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20YOUR_KEY_TO_SEND_TRACES
OTEL_SERVICE_NAME=support
```

The last one is the name of your agent. Talk to it once, and open your project. The conversation is there.

## 2. Write a rule

Put this next to your code, with the names of your own tools:

```yaml title="wrongturn.yaml"
agent: support
rules:
  - finished
  - no_failed_calls
  - before: [read_policy, issue_refund]
  - max_calls: { issue_refund: 1 }
```

Hold today's conversations against it. This needs Node 22.18 or later:

```bash
export WRONGTURN_API_KEY=YOUR_KEY_TO_RUN_CHECKS
npx wrongturn check --day today --report
```

```text
support: 19 conversations
  ✓ Ran without an error: held in 19
  ✓ finished: held in 19
  ✓ no failed calls: held in 19
  ✗ read_policy before issue_refund: broken in 1 of 7
      Refund order A-1182 please, it came broken
        Called issue_refund in step 2, and never read_policy
  ✓ at most 1 issue_refund: held in 7
```

`--report` puts the result on your dashboard too. [Every rule there is](/rules/).

## 3. Check every night

Save the key to run checks as the secret `WRONGTURN_API_KEY` of your repository, and commit this:

```yaml title=".github/workflows/wrongturn.yml"
name: wrongturn
on:
  schedule:
    - cron: '30 3 * * *'
  workflow_dispatch:
permissions:
  contents: read
  issues: write
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: nithinpeter/wrongturn@v0
        with:
          api-key: ${{ secrets.WRONGTURN_API_KEY }}
```

It checks yesterday, and opens an issue when a rule broke. [More about it](/every-night/).

To try it on the day you set it up, add `day: today` under `api-key`. There was nothing yesterday, and a day without a conversation fails.

## Next

When a conversation went wrong, [make it a golden case](/golden-dataset/), so that it cannot go wrong the same way again without you seeing it.
