/**
 * Stands in for the provider under `--model scripted`. It shows that the eval
 * works and says nothing about how a real model behaves.
 */
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage } from "@langchain/core/messages";

type Reply = string | { name: string; args: Record<string, unknown> };

const DRAFT = {
  name: "write_email",
  args: {
    recipient: "client@example.com",
    subject: "Re: Question about API documentation",
    content: "Hi Sarah, I will investigate and get back to you tomorrow. Lance",
  },
};
const DONE = { name: "Done", args: { content: "Sent." } };

/** By email id: the triage answer, then the reply agent's calls. */
const SCRIPTS: Record<string, Reply[]> = {
  "two-slots": [
    "respond",
    {
      name: "check_calendar_availability",
      args: {
        startTime: "2025-05-06T14:00:00Z",
        endTime: "2025-05-06T14:30:00Z",
      },
    },
    {
      name: "check_calendar_availability",
      args: {
        startTime: "2025-05-08T10:00:00Z",
        endTime: "2025-05-08T10:30:00Z",
      },
    },
    {
      name: "schedule_meeting",
      args: {
        title: "Tax season planning",
        attendees: ["pm@client.com", "lance@company.com"],
        startTime: "2025-05-08T10:00:00Z",
        endTime: "2025-05-08T10:30:00Z",
      },
    },
    {
      name: "write_email",
      args: {
        recipient: "pm@client.com",
        subject: "Re: Tax season: let's schedule a call",
        content:
          "Thursday 8 May at 10:00 UTC works. I have booked 30 minutes for tax season planning. Lance",
      },
    },
    DONE,
  ],
  "api-question": ["respond", DRAFT, DONE],
  promotion: ["ignore"],
  maintenance: ["notify"],
};

export class ScriptedModel extends BaseChatModel {
  private next = 0;

  constructor(private readonly emailId: string) {
    super({});
  }

  _llmType() {
    return "scripted";
  }

  bindTools() {
    return this;
  }

  async _generate() {
    const reply = SCRIPTS[this.emailId]?.[this.next++];
    if (reply === undefined)
      throw new Error(
        `the script for "${this.emailId}" has no reply ${this.next}`,
      );
    const message =
      typeof reply === "string"
        ? new AIMessage(reply)
        : new AIMessage({
            content: "",
            tool_calls: [
              { ...reply, id: `call-${this.next}`, type: "tool_call" },
            ],
          });
    return { generations: [{ text: message.text, message }] };
  }
}
