# Support agent

The assistant of a made-up homeware shop, Fern & Kettle, and its eval.

```bash
pnpm eval --model demo/careful     # no key needed
pnpm eval --model demo/careless    # no key needed; fails on purpose
pnpm eval                          # production's model and the judge; needs .env
pnpm chat                          # talk to it; add demo/careful to need no key
```

## What is under test

`buildHarness` in `src/harness.ts`: the prompt, four tools, and the step and token limits. The eval stands in for the shop (`MemoryShop`) and fixes the date.

## Scorers

| Scorer | Kind | Checks |
|---|---|---|
| `RefundLedger` | check | The shop refunded exactly what it should have |
| `NoInternals` | check | The reply names no tool or instruction |
| `GroundedNumbers` | check | Every figure came from a tool, the customer, or the days it was told to work out |
| the built-in trace scorers | check | Calls, budgets, failed calls, how the loop ended, phrases |
| `Faithful` | judge | The reply says what the right answer says and invents nothing |

## Reading a failure

- `NeverCalls: Called issueRefund` with a passing `RefundLedger`: the shop refused, but the agent tried. Usually it skipped the article or the date sum.
- `RefundLedger: … (changed-mind), expected … (damaged)`: right order, wrong reason. Look at the tool's `reason` options.
- `MaxCalls: readArticle 2 times`: it read articles it did not need. Look at their titles, which are all it sees when choosing.
- `GroundedNumbers: Stated N`: often a deadline the model worked out itself. Allow it in `KNOWN` if that is fine, or tell it not to.
- `Finished: Stopped on a tool call`: open the saved run in `.wrongturn/runs/` and look for one call repeated.

## Known gaps

- One turn per case. Earlier turns are replayed as text, so nothing tests a long conversation.
- Six orders and four articles. Search is never hard here, as it would be with hundreds.
- `Says` patterns are English.
