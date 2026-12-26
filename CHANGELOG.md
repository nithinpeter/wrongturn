# Changelog

What changed for people who use `wrongturn`. The [releases](https://github.com/nithinpeter/wrongturn/releases) have the same notes.

## 0.5.1

**New**

- `recordedAgent` runs an agent object, such as a `ToolLoopAgent`, on a recording.
- The report for a pull request names the cases that got better.

**Fixed**

- `--no-worse` missed a check that did not apply to a case before and now always fails there.
- `wrongturn record` read a call as failed when a database had stored `errorText: null` for it.
- `calls` says when more calls of a tool were made and failed.

## 0.5.0

**New**

- `wrongturn record` takes a turn out of a real conversation, and `wrongturn/recording` runs your agent on it with the same tool results. See [From production to a case](docs/guides/production.mdx).
- `--compare server:<run id>` compares with one run that stays the same. The CI guide has a nightly job that opens an issue when the agent got worse. It needs a server of this version.
- The server is published as an image for amd64 and arm64, with every version.
- The viewer and the server show the logo.

**Changed**

- Only the latest release gets fixes. See [Security](SECURITY.md).

## 0.4.0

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
