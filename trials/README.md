# Trials

Six open source agents, each built on a different harness. For each one a fresh Claude agent was given the skills in [`packages/core/skills`](../packages/core/skills), little more than the request "add evals to my agent", and nobody to ask. This is what it wrote, unedited.

```bash
trials/run.sh dexter
```

That gets the project at the commit it was tried on, applies the changes, installs `wrongturn@0.2.0` and runs the evals. It needs Node 22.18+, and Bun for the two marked with it. The model is scripted, so it needs no key.

| Name | Project | Harness | Result |
|---|---|---|---|
| `openai-airline` | [openai/openai-agents-js](https://github.com/openai/openai-agents-js), customer service example | OpenAI Agents SDK, handoffs | passes |
| `anthropic-support` | [anthropics/claude-quickstarts](https://github.com/anthropics/claude-quickstarts), support agent | Anthropic SDK in a Next.js route, no tools | passes |
| `dexter` (Bun) | [virattt/dexter](https://github.com/virattt/dexter) | A hand-written loop | passes |
| `langchain-email` | [langchain-ai/agents-from-scratch-ts](https://github.com/langchain-ai/agents-from-scratch-ts), human in the loop | LangGraph with interrupts | red |
| `mastra-sql` | [mastra-ai/template-text-to-sql](https://github.com/mastra-ai/template-text-to-sql) | Mastra with memory | red |
| `anthropic-email` (Bun) | [anthropics/claude-agent-sdk-demos](https://github.com/anthropics/claude-agent-sdk-demos), email agent | Claude Agent SDK | red |

## The red ones

Each was confirmed in the project's source.

- **`langchain-email`**: when the reviewer ignores a draft, the code sets `goto = END`, but a fixed edge from the same node still calls the model again. The project's README leaves open what should happen here.
- **`mastra-sql`**: the guard against writing looks for words such as `UPDATE` anywhere in the query, so it refuses `SELECT ... LIKE '%update%'`.
- **`anthropic-email`**: the system prompt is passed as `appendSystemPrompt`, which the installed SDK (0.1.77) ignores without a word, so it never reaches the model. On a file system that tells upper from lower case, `CLAUDE.MD` is not loaded either. And when a hook refuses a file, its explanation does not reach the model.

## How to read them

- **They say nothing about how these agents behave.** No real model has run. A scripted one shows whether tools, guards, approvals and history work.
- **Nobody has confirmed the expectations.** Each case is marked `UNCONFIRMED` with the rule it came from.
- **They are not examples to copy.** The first four (`openai-airline`, `langchain-email`, `anthropic-support`, `dexter`) used the first version of the skills, and their gaps led to the second. In three of them the eval still passes when the model is never sent its history or tool results.

`evals/` is what the agent wrote. `changes.patch` is what it changed in the project, plus what the project needs to install outside its own repository. The patches contain parts of the projects, which stay under their own licences.
