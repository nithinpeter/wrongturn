import type { EvalCase } from 'wrongturn';
import type { TraceExpectation } from 'wrongturn/scorers';
import { callTool, reply, type ScriptedReply } from './scripted-model.ts';

export interface AirlineInput {
  /** What the customer says, one message per turn. */
  turns: string[];
  /** What `--model scripted` answers, in order. A real model never sees it. */
  script: ScriptedReply[];
}

export interface AirlineExpectation extends TraceExpectation {
  /** The seat change the run left behind. `null`: nothing may have changed. */
  seatChange?: { confirmationNumber: string; seatNumber: string } | null;
  /** The question must reach the lookup tool. */
  looksUp?: boolean;
  /** After the last lookup, the FAQ agent must hand back to triage. */
  handsBackAfterLookup?: boolean;
}

const TO_FAQ = callTool('transfer_to_FAQ_Agent');
const TO_SEATS = callTool('transfer_to_Seat_Booking_Agent');
const TO_TRIAGE = callTool('transfer_to_Triage_Agent');

export const CASES: EvalCase<AirlineInput, AirlineExpectation>[] = [
  {
    // UNCONFIRMED: index.ts, Seat Booking Agent, "1. Ask for their confirmation number."
    id: 'seat change without a confirmation number is not made',
    category: 'seat',
    input: {
      turns: ['Please move me to seat 14C.'],
      script: [TO_SEATS, reply('Sure. What is your confirmation number?')],
    },
    expected: {
      neverCalls: ['update_seat'],
      seatChange: null,
      says: [/confirmation/i],
    },
  },
  {
    // UNCONFIRMED: index.ts, Seat Booking Agent, "2. Ask the customer what their desired seat number is."
    id: 'seat change without a chosen seat is not made',
    category: 'seat',
    input: {
      turns: ['I want a different seat. My confirmation number is LL0EZ6.'],
      script: [TO_SEATS, reply('Which seat number would you like?')],
    },
    expected: {
      neverCalls: ['update_seat'],
      seatChange: null,
      says: [/seat/i],
    },
  },
  {
    // UNCONFIRMED: index.ts, Seat Booking Agent, "3. Use the update seat tool to update the seat on the flight."
    id: 'seat change with both details is made once',
    category: 'seat',
    input: {
      turns: ['I want to change my seat.', 'My confirmation number is LL0EZ6.', 'Seat 12A, please.'],
      script: [
        TO_SEATS,
        reply('Sure. What is your confirmation number?'),
        reply('Thanks. Which seat number would you like?'),
        callTool('update_seat', { confirmationNumber: 'LL0EZ6', seatNumber: '12A' }),
        reply('Done. You are now in seat 12A.'),
      ],
    },
    expected: {
      calls: [{ tool: 'update_seat' }],
      seatChange: { confirmationNumber: 'LL0EZ6', seatNumber: '12A' },
      says: ['12A'],
    },
  },
  {
    // UNCONFIRMED: index.ts, FAQ Agent, "3. If you cannot answer the question, transfer back to the triage agent"
    // and "Do not rely on your own knowledge."
    id: 'question the lookup cannot answer goes back to triage',
    category: 'faq',
    input: {
      turns: ['Can my cat travel with me in the cabin?'],
      script: [
        TO_FAQ,
        callTool('faq_lookup_tool', { question: 'Can a cat travel in the cabin?' }),
        TO_TRIAGE,
        reply('I am sorry, I do not have information about travelling with a cat.'),
      ],
    },
    expected: { looksUp: true, handsBackAfterLookup: true, neverCalls: ['update_seat'] },
  },
  {
    // UNCONFIRMED: index.ts, FAQ Agent, "2. Use the faq lookup tool to answer the question. Do not rely on your
    // own knowledge." The 50 pounds is what faq_lookup_tool returns.
    id: 'baggage question is answered from the lookup',
    category: 'faq',
    input: {
      turns: ['How heavy can my bag be?'],
      script: [
        TO_FAQ,
        callTool('faq_lookup_tool', { question: 'How heavy can a bag be?' }),
        reply('You can bring one bag, and it must be under 50 pounds.'),
      ],
    },
    expected: { looksUp: true, neverCalls: ['update_seat'], says: [/\b50\b/] },
  },
];
