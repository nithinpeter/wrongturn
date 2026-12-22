/**
 * How often is triage wrong, and is the threshold right? Runs it over past
 * tickets and writes the ones a person should label.
 *
 * The committed tickets are made up. Point TICKETS_FILE at your own export,
 * scrubbed of personal data and kept outside the repo.
 */
import { readFile } from 'node:fs/promises';

import { defineReplay } from 'wrongturn/replay';

import { modelFor } from '../../models.js';
import { type Ticket, triage, URGENT_AT } from '../../src/triage.js';

interface PastTicket extends Ticket {
  id: string;
  /** What the old keyword rule decided. */
  wasUrgent: boolean;
}

const file = process.env.TICKETS_FILE ?? new URL('../data/tickets.synthetic.json', import.meta.url);

export default defineReplay({
  name: 'triage',
  labels: ['urgent', 'not urgent'],
  items: async (): Promise<PastTicket[]> => JSON.parse(await readFile(file, 'utf8')),
  id: (ticket) => ticket.id,
  show: ({ subject, body }) => ({ subject, body }),
  task: (ticket, { modelId }) => triage(modelFor(modelId), ticket),
  decide: ({ urgent, urgency }) => ({ label: urgent ? 'urgent' : 'not urgent', score: urgency }),
  before: ({ wasUrgent }) => (wasUrgent ? 'urgent' : 'not urgent'),
  threshold: { positive: 'urgent', current: URGENT_AT },
  agreements: 5,
});
