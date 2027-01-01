---
title: Send traces
description: What to add to your agent, in Python, TypeScript or any other language.
---

A trace is the record of what your agent did for one message: what it was asked, which tools it called, what they answered, and what it replied. It is sent with [OpenTelemetry](https://opentelemetry.io), and not in a format of ours.

Two things are the same everywhere. First, these variables, set where your agent runs in production. The key is in the settings of your [project](https://app.wrongturn.westringia.com), and the last one is the name of your agent.

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=https://app.wrongturn.westringia.com
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20YOUR_KEY_TO_SEND_TRACES
OTEL_SERVICE_NAME=support
```

Second, an **id for each conversation**, the same for all its messages. Without one, every message is shown on its own.

Without an address nothing is sent, so the code below does nothing on your machine.

## Vercel AI SDK

For version 7, in Node.

```bash
npm install wrongturn
```

Not with `--save-dev`: your agent loads it. It brings nothing of OpenTelemetry with it, and you need none.

Put it around each answer:

```ts title="src/answer.ts"
import { generateText, type ModelMessage } from 'ai';
import { inConversation } from 'wrongturn/send';

export async function answer(chatId: string, messages: ModelMessage[]) {
  const { text } = await inConversation(chatId, () => generateText({ model: 'openai/gpt-5.4', messages }));
  return text;
}
```

`chatId` is your own id of the conversation, the same for each of its messages. What you return comes back as it is, also a stream:

```ts
return inConversation(chatId, () => streamText({ model, tools, messages }).toUIMessageStreamResponse());
```

It sends every agent run of the process, and each step as soon as it ends. For runs without a conversation, `import 'wrongturn/send'` where your program starts is enough. Each is then shown on its own.

### Before the process stops

A serverless function can be frozen as soon as it has answered. In Next.js, have it send first:

```ts title="src/app/api/chat/route.ts"
import { convertToModelMessages, streamText, type UIMessage } from 'ai';
import { after } from 'next/server';
import { flush, inConversation } from 'wrongturn/send';

export async function POST(request: Request) {
  const { id, messages } = (await request.json()) as { id: string; messages: UIMessage[] };
  after(flush);
  const said = await convertToModelMessages(messages);
  return inConversation(id, () => streamText({ model: 'openai/gpt-5.4', messages: said }).toUIMessageStreamResponse());
}
```

Anywhere else, `await flush()` before the process ends. A script that ends by itself needs nothing.

### What to know

- When the server cannot be reached, your agent goes on, and the log says why.
- `telemetry: { recordInputs: false, recordOutputs: false }` in a call keeps what was said and done out of the traces. Files are never sent, only that there was one.
- It needs Node, and not an edge runtime. It does not see calls with `telemetry: { isEnabled: false }`. A stream with `telemetry.integrations` of its own has no reply or tokens in it.
- When a user leaves in the middle of an answer, the steps until then are there. `finished` does not hold for such a conversation.

### You have OpenTelemetry already

Keep it, and leave `wrongturn/send` out, or everything is there twice. With `@ai-sdk/otel` registered, point your exporter at the address above, over HTTP. Give the span around each message the attribute `gen_ai.conversation.id`.

## Pydantic AI

```bash
pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http
```

```python title="tracing.py"
import os

# The name of your agent. It has to be set before the imports below.
os.environ.setdefault("OTEL_SERVICE_NAME", "travel")

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from pydantic_ai import Agent

provider = TracerProvider()
# wrongturn sets this on your machine, and you do in production. Without it, nothing is sent.
if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
trace.set_tracer_provider(provider)

Agent.instrument_all()
```

Import it once, where your program starts:

```python
import tracing
```

**Keep a conversation together.**

Give every message of a conversation the same id. Without one, each is shown on its own.

```python
result = agent.run_sync(message, message_history=history, conversation_id=conversation_id)
```

## LangChain and LangGraph

For version 1 of both, in Python. If another tracer is set up already, take it out first. Two of them can join separate conversations into one.

```bash
pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http \
  opentelemetry-instrumentation-genai-langchain
```

```python title="tracing.py"
import os

# The name of your agent. This and the next one have to be set before the imports below.
os.environ.setdefault("OTEL_SERVICE_NAME", "travel")
# Puts the messages in the traces.
os.environ.setdefault("OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT", "SPAN_ONLY")

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.genai.langchain import LangChainInstrumentor
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

provider = TracerProvider()
# wrongturn sets this on your machine, and you do in production. Without it, nothing is sent.
if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
trace.set_tracer_provider(provider)

LangChainInstrumentor().instrument()
```

Import it once, where your program starts:

```python
import tracing
```

**Keep a conversation together.**

The `thread_id` that LangGraph uses for its memory does that:

```python
agent.invoke({"messages": [("user", message)]}, {"configurable": {"thread_id": conversation_id}})
```

## OpenAI Agents SDK

```bash
pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http \
  opentelemetry-instrumentation-genai-openai-agents \
  opentelemetry-instrumentation-genai-openai
```

```python title="tracing.py"
import os

# The name of your agent. This and the next one have to be set before the imports below.
os.environ.setdefault("OTEL_SERVICE_NAME", "travel")
# Puts the messages in the traces.
os.environ.setdefault("OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT", "SPAN_ONLY")

from agents import set_trace_processors
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.genai.openai import OpenAIInstrumentor
from opentelemetry.instrumentation.genai.openai_agents import OpenAIAgentsInstrumentor
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

provider = TracerProvider()
# wrongturn sets this on your machine, and you do in production. Without it, nothing is sent.
if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
trace.set_tracer_provider(provider)

# The SDK also sends traces to OpenAI. This stops it. Leave it out to keep them.
set_trace_processors([])

OpenAIAgentsInstrumentor().instrument()
OpenAIInstrumentor().instrument()
```

Import it once, where your program starts:

```python
import tracing
```

**Do not use `set_tracing_disabled(True)`.** It turns off these traces as well, and every call to the model then looks like a conversation of its own.

**Keep a conversation together.**

Give every message of a conversation the same `group_id`. Without one, each is shown on its own.

```python
from agents import RunConfig, Runner

result = Runner.run_sync(agent, message, run_config=RunConfig(group_id=conversation_id))
```

## Your own loop, in Python

You call the OpenAI or Anthropic client yourself, and run the tools yourself.

```bash
pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http \
  opentelemetry-instrumentation-genai-openai      # or -genai-anthropic
```

```python title="tracing.py"
import os

# The name of your agent. This and the next one have to be set before the imports below.
os.environ.setdefault("OTEL_SERVICE_NAME", "travel")
# Puts the messages in the traces.
os.environ.setdefault("OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT", "SPAN_ONLY")

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.genai.openai import OpenAIInstrumentor
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

provider = TracerProvider()
# wrongturn sets this on your machine, and you do in production. Without it, nothing is sent.
if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
trace.set_tracer_provider(provider)

OpenAIInstrumentor().instrument()
```

Import it once, where your program starts:

```python
import tracing
```

For Anthropic, it is `AnthropicInstrumentor` from `opentelemetry.instrumentation.genai.anthropic`.

**Put one span around each message.**

A **span** is one piece of work with a start and an end, such as a call to the model. A **trace** is a span with everything that happened inside it. Your loop calls the model several times for one message, and without a span around them each call is a trace of its own. Rules then see only pieces.

Wrap the function that answers one message of a user:

```python
from opentelemetry import trace

tracer = trace.get_tracer("travel")

def answer(message, conversation_id):
    with tracer.start_as_current_span("answer", attributes={"gen_ai.conversation.id": conversation_id}):
        return run_loop(message)  # your loop, as it is
```

`conversation_id` is any text that stays the same from the first message of a chat to the last: the id of the chat in your database, or of the session. If you have none, make one with `str(uuid.uuid4())` when a chat starts, and keep it with the messages. If every message stands alone, leave `attributes` out.

You need not report your tools. What the model asked for, and what it read afterwards, is in the messages.

## Another language or library

Use the OpenTelemetry exporter of your language with the variables above, and `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`. It takes OTLP over HTTP, as protobuf or JSON, and not over gRPC.

We have tried the libraries above, and no others. If yours follows the [GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai), it should work. If it does not, [open an issue](https://github.com/nithinpeter/wrongturn/issues) with a trace that has nothing private in it.

### What it looks for

| Attribute | What it is for |
|---|---|
| `gen_ai.operation.name` | `chat` for a call to the model, `execute_tool` for a tool, `invoke_agent` around them |
| `gen_ai.input.messages`, `gen_ai.output.messages` | What was asked and answered |
| `gen_ai.tool.name`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result` | The calls that rules look at |
| `gen_ai.conversation.id` | Which messages belong to one conversation |

Without the messages, rules about calls still work if the tools have spans, and rules about replies do not.

One trace should hold one message of a user and everything the agent did about it. If your library starts a new trace for each call to the model, put a span around them. `wrongturn check` says so when it finds traces that are cut in pieces, that hold several conversations, or that it cannot read at all.
