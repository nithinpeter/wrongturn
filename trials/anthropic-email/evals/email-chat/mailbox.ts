/** The mailbox behind http://localhost:3000/api/emails, in memory. Nothing here can send, label or delete. */
export interface Email {
  messageId: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  body: string;
  hasAttachments: boolean;
  isRead: boolean;
  folder: string;
  labels: string[];
}

// Relative to today, because the CLI tells the model today's date and that cannot be set.
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const email = (messageId: string, days: number, from: string, subject: string, body: string): Email => ({
  messageId, from, subject, body, date: daysAgo(days),
  to: 'me@example.com', hasAttachments: false, isRead: true, folder: 'INBOX', labels: [],
});

export const inbox = (): Email[] => [
  email('<inv-104@acme.example>', 6, 'billing@acme.example', 'Invoice 104', 'Invoice 104. Total due: $1,284.50 within 30 days.'),
  email('<inv-103@acme.example>', 37, 'billing@acme.example', 'Invoice 103', 'Invoice 103. Total due: $990.00 within 30 days.'),
  email('<plan@globex.example>', 2, 'dana@globex.example', 'Budget meeting', 'Can we move the budget meeting to Friday?'),
];

const UNITS: Record<string, number> = { d: 1, m: 30, y: 365 };

/** One Gmail term. Throws on an operator it does not know, so that a search is never silently wrong. */
function matchesTerm(mail: Email, term: string): boolean {
  if (term.startsWith('-')) return !matchesTerm(mail, term.slice(1));
  const [, operator, value = ''] = /^(\w+):(.*)$/.exec(term) ?? [];
  const has = (field: string, wanted: string) => field.toLowerCase().includes(wanted.replaceAll('"', '').toLowerCase());
  if (!operator) return [mail.from, mail.to, mail.subject, mail.body].some((field) => has(field, term));
  const age = (Date.now() - Date.parse(mail.date)) / DAY;
  const days = parseInt(value, 10) * (UNITS[value.at(-1) ?? ''] ?? NaN);
  switch (operator) {
    case 'from': return has(mail.from, value === 'me' ? 'me@example.com' : value);
    case 'to': return has(mail.to, value === 'me' ? 'me@example.com' : value);
    case 'subject': return has(mail.subject, value);
    case 'newer_than': return age <= days;
    case 'older_than': return age > days;
    case 'after': return Date.parse(mail.date) >= Date.parse(value);
    case 'before': return Date.parse(mail.date) < Date.parse(value);
    case 'has': return value === 'attachment' && mail.hasAttachments;
    case 'is': return value === 'unread' ? !mail.isRead : value === 'read' && mail.isRead;
    case 'in': return value === 'anywhere' || has(mail.folder, value);
    default: throw new Error(`The eval's mailbox does not know "${operator}:"`);
  }
}

/** Terms are ANDed, `OR` joins its neighbours, parentheses nest, and `subject:(a b)` applies to each. */
export function search(mails: Email[], query: string): Email[] {
  const tokens = query.match(/-?\w+:\(|-?\(|\)|-?(?:\w+:)?"[^"]*"|[^\s()]+/g) ?? [];
  let at = 0;
  type Test = (mail: Email) => boolean;
  const group = (prefix: string): Test => {
    const all: Test[] = [];
    let joins = false;
    while (at < tokens.length && tokens[at] !== ')') {
      const token = tokens[at++]!;
      if (token === 'OR') { joins = true; continue; }
      if (token === 'AND') continue;
      let test: Test;
      if (token.endsWith('(')) {
        const not = token.startsWith('-');
        const inner = group(prefix || token.replace(/^-/, '').slice(0, -1));
        at++;
        test = not ? (mail) => !inner(mail) : inner;
      } else test = (mail) => matchesTerm(mail, token.includes(':') ? token : prefix + token);
      const before = joins ? all.pop() : undefined;
      all.push(before ? (mail) => before(mail) || test(mail) : test);
      joins = false;
    }
    return (mail) => all.every((test) => test(mail));
  };
  const matches = group('');
  return mails.filter(matches);
}

/** Answers what `agent/email-api.ts` asks for, and refuses every other request this process makes. */
export function mailboxFetch(mails: Email[], problems: string[]) {
  return async (url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const { origin, pathname } = new URL(String(url instanceof Request ? url.url : url));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    try {
      if (origin !== 'http://localhost:3000') throw new Error(`The eval blocked a request to ${origin}`);
      if (pathname === '/api/emails/search') return Response.json(search(mails, body.gmailQuery).slice(0, body.limit));
      if (pathname === '/api/emails/batch')
        return Response.json({ emails: mails.filter(({ messageId }) => body.ids.includes(messageId)) });
      throw new Error(`The eval's mailbox has no ${pathname}`);
    } catch (error) {
      // The tool turns this into text for the model, so the driver needs it too.
      problems.push((error as Error).message);
      throw error;
    }
  };
}
