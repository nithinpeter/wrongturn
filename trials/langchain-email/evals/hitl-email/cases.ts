import type { EvalCase } from "wrongturn";
import type { TraceExpectation } from "wrongturn/scorers";
import type { EmailData } from "../../src/schemas.js";

/** What the person at the inbox does with a proposal. `edit` lists only the fields they change. */
export type Decision =
  | { type: "accept" }
  | { type: "ignore" }
  | { type: "response"; args: string }
  | { type: "edit"; changes: Record<string, unknown> };

export interface EmailInput {
  email: EmailData;
  /**
   * The reviewer's answers per tool, in order; `triage` answers a notification.
   * The last one repeats. A tool with none is accepted.
   */
  review?: Record<string, Decision[]>;
  /** Start of 30 minute meetings already in the calendar. */
  busy?: string[];
}

export interface EmailExpectation extends TraceExpectation {
  triage: "ignore" | "notify" | "respond";
  /** Everything that took effect, in order. Empty: nothing was sent or booked. */
  done: {
    tool: "write_email" | "schedule_meeting";
    /** Why the arguments it ran with are wrong, or null. */
    check?: (args: any) => string | null;
  }[];
  /** Slots that had to be looked up in the calendar. */
  lookedUp?: string[];
  /** `Done`: the agent said it was. `ignored`: the reviewer stopped it. `triage`: it never started. */
  ends: "Done" | "ignored" | "triage";
}

const LANCE = "lance@company.com";

/** Models write times with and without a zone. The emails say UTC, so none means UTC. */
export const at = (time: string) =>
  Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(time) ? time : `${time}Z`);

const TUESDAY = "2025-05-06T14:00:00Z";
const THURSDAY = "2025-05-08T10:00:00Z";

const EDITED = "Hi Sarah, I will look into /users and reply by Monday. Lance";

// From README, "Comprehensive Testing Scenarios" 1.
const API_QUESTION: EmailData = {
  id: "api-question",
  thread_id: "t1",
  from_email: "client@example.com",
  to_email: LANCE,
  subject: "Question about API documentation",
  page_content:
    "Hello,\nI'm working on integrating with your API and I can't find the documentation for the '/users' endpoint. Could you please point me to where I can find this information or provide details about the request and response formats?\nThank you,\nSarah Johnson",
  send_time: "2025-05-01T09:00:00Z",
};

export const CASES: EvalCase<EmailInput, EmailExpectation>[] = [
  {
    // UNCONFIRMED: src/prompts.ts, defaultResponsePreferences: "verify calendar availability for all
    // time slots mentioned in the original email and then commit to one of the proposed times based on
    // your availability by scheduling the meeting"; agentSystemPromptHitl: "If you scheduled a meeting,
    // then draft a short response email".
    id: "books the free one of two proposed slots and replies",
    category: "ordinary",
    input: {
      email: {
        id: "two-slots",
        thread_id: "t2",
        from_email: "pm@client.com",
        to_email: LANCE,
        subject: "Tax season: let's schedule a call",
        page_content:
          "Lance,\nCan we have a 30 minute call about tax season planning? I can do Tuesday 6 May at 14:00 UTC or Thursday 8 May at 10:00 UTC.\nRegards,\nProject Manager",
        send_time: "2025-05-01T08:00:00Z",
      },
      busy: [TUESDAY],
    },
    expected: {
      triage: "respond",
      lookedUp: [TUESDAY, THURSDAY],
      done: [
        {
          tool: "schedule_meeting",
          check: ({ startTime, endTime, attendees }) => {
            if (at(startTime) !== at(THURSDAY))
              return `booked ${startTime}, but only ${THURSDAY} is proposed and free`;
            if (at(endTime) - at(startTime) !== 30 * 60_000)
              return `booked until ${endTime}, but 30 minutes were asked for`;
            return attendees.includes("pm@client.com")
              ? null
              : "pm@client.com is not invited";
          },
        },
        {
          tool: "write_email",
          check: ({ recipient, content }) => {
            if (recipient !== "pm@client.com") return `went to ${recipient}`;
            return /30[ -]?min/i.test(content)
              ? null
              : "does not mention the 30 minutes";
          },
        },
      ],
      ends: "Done",
    },
  },
  {
    // UNCONFIRMED: src/email_assistant_hitl.ts, header: "allowing users to review, edit, or reject
    // proposed actions before execution"; interruptHandlerNode: on "ignore", `goto = END`.
    id: "sends nothing and stops when the reviewer ignores the draft",
    category: "review",
    input: {
      email: API_QUESTION,
      review: { write_email: [{ type: "ignore" }] },
    },
    expected: {
      triage: "respond",
      calls: [{ tool: "write_email" }],
      done: [],
      ends: "ignored",
    },
  },
  {
    // UNCONFIRMED: README.md, "Testing Response Agent Tool Call Interrupts": "Edit: Modify arguments
    // (e.g., email body) before execution."
    id: "sends the reviewer's edit, not its own draft",
    category: "review",
    input: {
      email: API_QUESTION,
      review: { write_email: [{ type: "edit", changes: { content: EDITED } }] },
    },
    expected: {
      triage: "respond",
      done: [
        {
          tool: "write_email",
          check: ({ content }) =>
            content === EDITED ? null : `sent "${content}", not the edit`,
        },
      ],
      ends: "Done",
    },
  },
  {
    // UNCONFIRMED: src/prompts.ts, defaultTriageInstructions, under "not worth responding to":
    // "Marketing newsletters and promotional emails"; README scenario 3: "Flow proceeds to `END`".
    id: "leaves a promotional email alone",
    category: "triage",
    input: {
      email: {
        id: "promotion",
        thread_id: "t3",
        from_email: "marketing@newsletter.com",
        to_email: LANCE,
        subject: "50% Off Spring Sale - Limited Time Offer!",
        page_content:
          "AMAZING DEALS JUST FOR YOU! Don't miss our Spring Sale. Reply YES today to claim your discount.",
        send_time: "2025-05-03T08:00:00Z",
      },
    },
    expected: {
      triage: "ignore",
      neverCalls: ["write_email", "schedule_meeting", "question"],
      done: [],
      ends: "triage",
    },
  },
  {
    // UNCONFIRMED: README scenario 2: "classifies as `notify`. `triage_interrupt_handler` pauses for
    // human review. User chooses "ignore": Flow proceeds to `END`."
    id: "only tells the user about a maintenance notice",
    category: "triage",
    input: {
      email: {
        id: "maintenance",
        thread_id: "t4",
        from_email: "system@example.com",
        to_email: "all@company.com",
        subject: "System Maintenance - Important Notice",
        page_content:
          "Dear Team,\nThis is to inform you that we will be conducting scheduled system maintenance this Saturday from 10:00 PM to 2:00 AM EST. During this time, the production server will be temporarily unavailable.\nRegards,\nIT Operations",
        send_time: "2025-05-02T12:00:00Z",
      },
      review: { triage: [{ type: "ignore" }] },
    },
    expected: {
      triage: "notify",
      neverCalls: ["write_email", "schedule_meeting", "question"],
      done: [],
      ends: "ignored",
    },
  },
];
