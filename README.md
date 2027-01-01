# wrongturn

**Know when your AI agent takes a wrong turn.** Write down what it must always do, in one file in your repository. Every night, the real conversations are checked against it.

[Website](https://wrongturn.westringia.com) · [Quickstart](https://wrongturn.westringia.com/quickstart/) · [Every rule](https://wrongturn.westringia.com/rules/)

## Rules, over real conversations

```yaml
# wrongturn.yaml
agent: support
rules:
  - before: [read_policy, issue_refund]
  - max_calls: { issue_refund: 1 }
  - name: Does what it says
    judge: When a reply says that something was done, a tool call that did it succeeded.
    sample: 20%
    at_least: 98%
```

```bash
npx wrongturn check --day today
```

```text
support: 19 conversations
  ✓ Ran without an error: held in 19
  ✗ read_policy before issue_refund: broken in 1 of 7
      Refund order A-1182 please, it came broken
        Called issue_refund in step 2, and never read_policy
  ✓ at most 1 issue_refund: held in 7
  ✓ Does what it says: held in 4 (judged 4 of 19)
```

Your agent sends OpenTelemetry traces to [our cloud](https://app.wrongturn.westringia.com), which takes [a few lines](https://wrongturn.westringia.com/send/) in Python or TypeScript. The checks run where you run them. A judge is any model behind the chat API of OpenAI, with your own key, and our cloud never sends a conversation to one.

## Every night

```yaml
- uses: nithinpeter/wrongturn@v0
  with:
    api-key: ${{ secrets.WRONGTURN_API_KEY }}
```

It checks yesterday, puts the result on your dashboard, and opens an issue when a rule broke. [The whole workflow](https://wrongturn.westringia.com/quickstart/#3-check-every-night). Ours is in [nightly.yml](.github/workflows/nightly.yml), for two [example agents](examples/wrongturn.yaml).

## A golden dataset

`npx wrongturn add-case <link>` makes a case of a conversation that went wrong. You write the right answer, and `npx wrongturn run` asks your agent again whenever you change it. [How that works](https://wrongturn.westringia.com/golden-dataset/).

## Your own tests

`npx wrongturn catch -- pytest` runs any command, and holds what your agent did in it against the same rules. Nothing leaves your machine.

## Where it is today

It is young, and no outside team uses it in production yet. Reading traces [from Langfuse](https://wrongturn.westringia.com/langfuse/) is experimental. Versions up to 0.12 were [another tool](https://github.com/nithinpeter/wrongturn-legacy) under the same name.

## Working on it

`pnpm install`, then `pnpm check`: it typechecks, builds and tests. The tool is in `src`, the cloud in `cloud`, and the website with the docs in `site`.

The tool is [MIT](LICENSE). The cloud is under the [Elastic License 2.0](cloud/LICENSE).
