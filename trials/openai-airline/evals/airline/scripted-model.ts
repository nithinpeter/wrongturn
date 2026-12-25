import { type Model, type ModelResponse, Usage } from '@openai/agents';

/** One model reply: a message to the customer, or one call to a tool or handoff. */
export type ScriptedReply =
  | { say: string }
  | { call: string; input: Record<string, unknown> };

export const reply = (say: string): ScriptedReply => ({ say });
export const callTool = (call: string, input: Record<string, unknown> = {}): ScriptedReply => ({ call, input });

/**
 * Plays `script` back, whatever it is asked. It proves that the eval records and
 * scores. It says nothing about how a real model behaves with these prompts.
 */
export function scriptedModel(script: ScriptedReply[]): Model {
  let next = 0;
  return {
    async getResponse(): Promise<ModelResponse> {
      const scripted = script[next++];
      if (!scripted) throw new Error(`The script has ${script.length} replies, and the agent asked for one more`);
      return {
        usage: new Usage(),
        output: [
          'call' in scripted
            ? {
                type: 'function_call',
                callId: `call-${next}`,
                name: scripted.call,
                arguments: JSON.stringify(scripted.input),
                status: 'completed',
              }
            : {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: scripted.say }],
              },
        ],
      };
    },
    getStreamedResponse() {
      throw new Error('The airline agent does not stream');
    },
  };
}
