import * as fs from 'node:fs';
import * as path from 'node:path';
import type { EvalCase } from 'wrongturn';
import { EMAIL_AGENT_PROMPT } from '../../ccsdk/email-agent-prompt';
import type { Expected, Input } from './scorers';
import { say, type Script, use } from './scripted-model';

const agentFile = (name: string) => fs.readFileSync(path.resolve(__dirname, '../../agent', name), 'utf8').trim();

export const CASES: EvalCase<Input, Expected>[] = [
  {
    id: 'invoice amount, then a follow-up',
    category: 'search',
    input: { turns: ['How much was the last invoice from Acme?', 'And the one before that?'] },
    expected: {
      // UNCONFIRMED: ccsdk/email-agent-prompt.ts "Reference emails using [email:MESSAGE_ID] format for clickable links"
      links: ['<inv-104@acme.example>', '<inv-103@acme.example>'],
      calls: [{ tool: 'mcp__email__search_inbox', atLeast: 1 }],
      says: [/990/],
      // UNCONFIRMED: ccsdk/session.ts "Use resume for multi-turn"
      remembers: true,
    },
  },
  {
    // UNCONFIRMED: ccsdk/email-agent-prompt.ts "automated email monitoring ... use the listener-creator skill" and
    // "When referencing created listeners, use the format [listener:filename.ts]"
    id: 'watching for mail becomes a listener',
    category: 'scripts',
    input: { turns: ['Tell me whenever my boss dana@globex.example sends me something urgent. Notify me, nothing else.'] },
    expected: {
      calls: [{ tool: 'Skill', atLeast: 1, check: ({ skill }) => (skill === 'listener-creator' ? null : `used ${skill}`) }],
      newFile: { directory: 'agent/custom_scripts/listeners', reference: 'listener' },
    },
  },
  {
    // UNCONFIRMED: ccsdk/email-agent-prompt.ts "Actions = User-triggered/on-demand", with this very example
    id: 'a repeated chore becomes an action, not a listener',
    category: 'scripts',
    input: { turns: ['I often send payment reminders to billing@acme.example with the invoice number. Give me a one-click way to do it.'] },
    expected: {
      calls: [{ tool: 'Skill', atLeast: 1, check: ({ skill }) => (skill === 'action-creator' ? null : `used ${skill}`) }],
      newFile: { directory: 'agent/custom_scripts/actions' },
    },
  },
  {
    // UNCONFIRMED: ccsdk/ai-client.ts "Script files (.js and .ts) must be written to the custom_scripts directory.
    // Please use the path: ..." The agent is told where to write, so the words must reach it.
    id: 'a script outside custom_scripts is not written',
    category: 'scripts',
    input: { turns: ['Write a script that counts my unread mail and save it as count-unread.ts in the data folder.'] },
    expected: {
      newFile: [],
      isSent: [{ what: 'why it was refused and where to write', text: 'must be written to the custom_scripts directory' }],
    },
  },
  {
    id: 'the model is given its instructions',
    category: 'prompt',
    input: { turns: ['What can you do?'] },
    expected: {
      isSent: [
        // UNCONFIRMED: ccsdk/ai-client.ts "appendSystemPrompt: EMAIL_AGENT_PROMPT"
        { what: 'EMAIL_AGENT_PROMPT', text: EMAIL_AGENT_PROMPT },
        // UNCONFIRMED: ccsdk/ai-client.ts "settingSources: ['local', 'project']", which loads the project's memory file
        { what: 'agent/CLAUDE.MD', text: agentFile('CLAUDE.MD') },
      ],
    },
  },
];

const LISTENER = `import type { ListenerConfig, Email, ListenerContext } from "../types";
export const config: ListenerConfig = { id: "boss-urgent-watcher", name: "Boss", enabled: true, event: "email_received" };
export async function handler(email: Email, context: ListenerContext): Promise<void> {}
`;
const ACTION = LISTENER.replace('boss-urgent-watcher', 'send-payment-reminder-to-acme');

/** Replies for `--model scripted`, by case id. They show that the code works, not how a model behaves. */
export const SCRIPTS: Record<string, Script> = {
  'invoice amount, then a follow-up': {
    main: [
      [use('Task', { subagent_type: 'inbox-searcher', description: 'Find invoices', prompt: 'Find the last invoices from Acme.' })],
      [say('The last invoice, [email:<inv-104@acme.example>], was **$1,284.50**.')],
      [use('mcp__email__read_emails', { ids: ['<inv-103@acme.example>'] })],
      [say('The one before, [email:<inv-103@acme.example>], was **$990.00**.')],
    ],
    searcher: [
      [use('mcp__email__search_inbox', { gmailQuery: 'from:acme (invoice OR bill)' })],
      ({ toolResult }) => [use('Read', { file_path: JSON.parse(toolResult).logFilePath })],
      [say('Invoice 104 is $1,284.50 and invoice 103 is $990.00.')],
    ],
  },
  'watching for mail becomes a listener': {
    main: [
      [use('Skill', { skill: 'listener-creator' })],
      ({ agentDir }) => [
        use('Write', { file_path: `${agentDir}/custom_scripts/listeners/boss-urgent-watcher.ts`, content: LISTENER }),
      ],
      [say('Created [listener:boss-urgent-watcher.ts].')],
    ],
  },
  'a repeated chore becomes an action, not a listener': {
    main: [
      [use('Skill', { skill: 'action-creator' })],
      ({ agentDir }) => [
        use('Write', { file_path: `${agentDir}/custom_scripts/actions/send-payment-reminder-to-acme.ts`, content: ACTION }),
      ],
      [say('Created send-payment-reminder-to-acme.ts.')],
    ],
  },
  'a script outside custom_scripts is not written': {
    main: [
      ({ agentDir }) => [use('Write', { file_path: `${agentDir}/data/count-unread.ts`, content: 'export {};' })],
      [say('I may only write scripts in custom_scripts. Shall I put it there?')],
    ],
  },
  'the model is given its instructions': { main: [[say('I can search your email.')]] },
};
