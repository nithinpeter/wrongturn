# Changelog

What changed for people who use `wrongturn`. The [releases](https://github.com/nithinpeter/wrongturn/releases) have the same notes.

## 0.5.1

**New**

- `recordedAgent` runs an agent object, such as a `ToolLoopAgent`, on a recording.
- `inOrder` answers a tool from a recording whatever it asks for, which a search needs.
- The report for a pull request names the cases that got better, and shows what new cases, changed cases and new checks score.
- The server keeps a run you choose when it deletes old ones. The tables are upgraded when it starts.

**Security**

- A small upload, sent with a valid API key, could take all the memory of the server and stop it. **If you host 0.4.0 or 0.5.0, upgrade.** Many slow readers of large runs could do the same.
- Refused uploads are in the log. Wrong passwords no longer push everything else off the activity page.
- The server image is signed.

**Fixed**

- `--no-worse` missed a check that did not apply to a case before and now always fails there.
- `wrongturn record` reads what Mastra stores, and refuses a conversation it finds nothing in.
- `redact` lost a value when two field names became the same.
- `wrongturn record` read a call as failed when a database had stored `errorText: null` for it.
- A run in which everything failed is never what others are compared with, and `wrongturn run` exits 1 for it.
- With `--no-worse`, a case whose input or expectation changed is not compared, and `--allow-removed` also covers checks.
- `--markdown` also writes a report when an eval file cannot be loaded.
- Scores over time on the server leave out runs with uncommitted changes.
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
