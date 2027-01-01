---
title: Check every night
description: The GitHub Action that checks yesterday's conversations and opens an issue.
---

The workflow is in the [quickstart](/quickstart/#3-check-every-night). It reads `wrongturn.yaml`, checks the conversations of yesterday, puts the result on your dashboard, and opens an issue when a rule broke. If an issue with the label `wrongturn` is open already, it adds a comment to that one.

The issue and the log link to the conversations and never quote them, because anyone who can see your repository can read both.

## Settings

| | |
|---|---|
| `api-key` | The key to run checks, from the settings of your project |
| `day` | `yesterday`, `today`, or a date such as `2026-03-20`. Days are in UTC |
| `working-directory` | Where `wrongturn.yaml` is, if not at the top |
| `allow-empty` | `true` when a day without a conversation is fine. Otherwise it fails, because an agent that stopped sending would look like one without mistakes |
| `report` | `false` keeps the result off the dashboard. Use it where the rules are not final, such as in a pull request |
| `issue` | `false` opens no issue. The job still fails |

## With a judge

A [judge](/rules/#judges) needs a model. Give the step your own key for it:

```yaml
      - uses: nithinpeter/wrongturn@v0
        with:
          api-key: ${{ secrets.WRONGTURN_API_KEY }}
        env:
          WRONGTURN_JUDGE_MODEL: your-model
          WRONGTURN_JUDGE_API_KEY: ${{ secrets.WRONGTURN_JUDGE_API_KEY }}
```

The conversations go from your job to that model. Our cloud never sends one to a model.

## Somewhere else

It is one command, so any scheduler will do. It exits 1 when a rule broke, and 2 when something is written wrong.

```bash
npx wrongturn check --report
```
