# Ticket triage

One model call that scores how urgent a support ticket is, for a made-up web host.

```bash
pnpm eval --model demo/wobbly      # no key needed; borderline tickets flip
pnpm replay --model demo/wobbly    # writes a sheet to label
pnpm report .wrongturn/replays/triage/<run>/to-label.csv
pnpm eval                          # a real model; needs .env
```

## What is under test

`triage` in `src/triage.ts`: the prompt, the reply's shape, and `URGENT_AT`, the threshold that turns a score into a verdict. Cases run five times each, because a verdict on a borderline ticket moves between calls.

## Reading a failure

- `Verdicts` on every run: the prompt or the threshold is wrong for that kind of ticket.
- `Verdicts` on some runs: the score sits near the threshold. Changing the prompt to separate such tickets helps more than moving the threshold.
- `SameVerdict: Tone moved it`: it scored the anger, not the problem.

## Known gaps

- The 30 replay tickets are made up, so a threshold chosen from them means nothing. Set `TICKETS_FILE` to your own.
- Tickets are in English.
