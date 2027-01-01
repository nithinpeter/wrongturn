---
title: In your own tests
description: Hold what your agent does in the tests you already have against the same rules.
---

If your tests run your agent, put `wrongturn catch` in front of them:

```bash
npx wrongturn catch -- pytest
npx wrongturn catch -- npm test
```

It runs the command, sees what your agent did in it, and holds that against `wrongturn.yaml`. It fails when a test failed or a rule broke. Nothing leaves your machine, unless a rule asks a judge. `--no-judge` leaves those out.

- **Vercel AI SDK, version 7:** there is nothing to set up.
- **Python, and anything else with OpenTelemetry:** add [the same few lines](/send/) as for production. `catch` tells them where to send.

In a pull request, it is one step:

```yaml
      - run: npx wrongturn catch --no-judge -- pytest
```
