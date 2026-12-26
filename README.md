# wrongturn

Offline evals for LLM agents, from building and running production agent harnesses. Run the harness you ship, record the path it took, and score it with checks that say why.

```text
  · refund outside the window          4.1s  5 steps in   3.3k out  0.1k  listOrders→readArticle→issueRefund→issueRefund
  ✗ refund outside the window / RefundLedger: Refunded FK-1987 (changed-mind), expected nothing.
  ✗ refund outside the window / NeverCalls: Called issueRefund.
```

## Try it without a key

Needs Node 22.18+ and pnpm.

```bash
pnpm install && pnpm build
cd examples/support-agent
pnpm eval --model demo/careful
pnpm eval --model demo/careless
```

The `demo/` models are scripts that show the output. To run a real model, copy `.env.example` to `.env`, add an OpenRouter key, and run `pnpm eval`.

## Install

```bash
npm install --save-dev wrongturn
```

## See where it went wrong

```bash
npx wrongturn view
```

Every run is saved on your machine. This opens them in a browser: what failed and why, each tool call, and where a failing run left the path of one that passed.

## Let your coding agent set it up

```bash
npx wrongturn init
```

Then ask it to "add evals to my agent". It works with Claude Code, Codex, Cursor and other tools that read agent skills. See [the guide](docs/guides/coding-agents.mdx).

## What is here

| Path | |
|---|---|
| [`packages/core`](packages/core) | The library and its CLI |
| [`examples/support-agent`](examples/support-agent) | A multi-step agent: Vercel AI SDK, OpenRouter, a fixture shop |
| [`examples/ticket-triage`](examples/ticket-triage) | One classifying call: repeats, flips and a replay |
| [`packages/server`](packages/server) | The [self-hosted server](docs/guides/self-hosting.mdx), for sharing runs with a team |
| [`docs`](docs) | The guide, in plain MDX with no components. `nav.json` has the order |

Start with [the quickstart](docs/quickstart.mdx) or [the patterns](docs/patterns.mdx).

## Working on it

`pnpm check` typechecks, runs the tests, and checks the docs: every page compiles, links resolve, and the quickstart typechecks against the library.

## Releasing

Set the version in `packages/core/package.json` and merge it. Then tag that commit on `main`:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

[The release workflow](.github/workflows/release.yml) runs every check and publishes to npm.

## Licence

[MIT](LICENSE)
