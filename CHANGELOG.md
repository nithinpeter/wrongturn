# Changelog

What changed for people who use `wrongturn`. The [releases](https://github.com/nithinpeter/wrongturn/releases) have the same notes.

## Not released yet

**New**

- A server you host yourself, so that a team and CI share one history of runs. See [Self-hosting](docs/guides/self-hosting.mdx).
- `--no-worse` fails when a check fell by more than chance explains, or a case is gone. `--compare` takes `server:main`, and can be repeated to fall back.
- `--markdown` writes a report for a pull request. See [CI](docs/guides/ci.mdx).
- `wrongturn/langchain`: `recordRun` and `createJudge` for LangChain.js and LangGraph.js.
- `runAgent` takes an agent object, such as a `ToolLoopAgent`.
- `redact` and `prices` in the config.
- `wrongturn view` shows what the model was sent, graph nodes and scores over time, and filters the list.
- A task that throws keeps its path, when the error has a `trace`.

**Changed**

- A run counts as having uncommitted changes only when a tracked file changed or an eval file is new.
- `--compare last` takes the newest run that has the same evals and cases, on the same model.
- When every run of an eval failed, the gate says so in one line.

## 0.3.0 and before

See the [releases](https://github.com/nithinpeter/wrongturn/releases).
