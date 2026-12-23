# Scorers

From `wrongturn/scorers`. Each reads one field of a case's `expected`, and skips cases without it. They are imported in camelCase and printed in PascalCase.

| Scorer | Field of `expected` | Passes when |
|---|---|---|
| `calls` | `calls: [{ tool, times?, atLeast?, onlyKeys?, check? }]` | Each tool was called without an error exactly `times` (default 1), or `atLeast` that often. `check(input)` returns what is wrong, or null |
| `neverCalls` | `neverCalls: string[]` | The tool was not even tried |
| `maxCalls` | `maxCalls: { [tool]: n }` | No more calls than that |
| `maxSteps` | `maxSteps: n` | No more model replies than that |
| `says`, `neverSays` | `says`, `neverSays: (string \| RegExp)[]` | `text` matches. Strings match anywhere, in any case |
| `cleanCalls` | none, runs on every case | No call has an `error` |
| `finished` | none, runs on every case | It ended with a reply: `finishReason` is `'stop'` and `text` is not empty |

`traceScorers` is all of the above. Extend `TraceExpectation` for your own fields.

**When `traceScorers` does not fit**, list the ones that do:

- The agent ends on a tool call such as `Done`, or when a person refuses. Leave out `finished` and write a check for how it should end.
- What it says to people is a tool's argument, such as the body of an email. `says` reads only `text`, so check the argument or the state.
- A refusal is part of the design. Record it as the call's `output`, not its `error`, or `cleanCalls` fails. `calls` then counts it as made, so check on the state what took effect, and have a case where refusing would be wrong.

`groundedNumbers(({ input }) => [...])` is separate: every figure in the reply must come from a tool result or from the texts you return, such as retrieved documents.

## Your own

```ts
import { check, fail, pass } from 'wrongturn';

export const refunds = check<Input, Output, Expected>('Refunds', ({ output, expected }) => {
  if (!expected.refunds) return null; // skips the case
  const made = output.refunds.map(({ orderId }) => orderId).join(', ') || 'nothing';
  const wanted = expected.refunds.join(', ') || 'nothing';
  return made === wanted ? pass(`Refunded ${made}.`) : fail(`Refunded ${made}, expected ${wanted}.`);
});
```

Say in the reason what happened and what should have. Return `null` to skip a case, never a pass.
