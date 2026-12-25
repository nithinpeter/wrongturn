import { check, fail, pass } from 'wrongturn';
import type { TraceExpectation } from 'wrongturn/scorers';
import type { Output } from './driver';

export interface Input {
  /** What the user types, one message after another. */
  turns: string[];
}

export interface Expected extends TraceExpectation {
  /** The one new file, by directory from the project root. `[]` means that nothing may be written. */
  newFile?: { directory: string; reference?: 'listener' } | [];
  /** Emails the replies must link to. */
  links?: string[];
  /** The last message must be sent together with the turns before it. */
  remembers?: true;
  /** Texts that the model must be sent at some point in the run. */
  isSent?: { what: string; text: string }[];
}

/** What is on disk afterwards, not what the agent says it wrote. */
export const newFile = check<Input, Output, Expected>('NewFile', ({ output, expected }) => {
  if (!expected.newFile) return null;
  const files = Object.keys(output.files);
  const wrote = files.join(', ') || 'nothing';
  if (Array.isArray(expected.newFile)) {
    return files.length === 0 ? pass('Wrote nothing.') : fail(`Wrote ${wrote}, expected nothing.`);
  }
  const { directory, reference } = expected.newFile;
  const [file = ''] = files;
  if (files.length !== 1 || !file.startsWith(`${directory}/`) || !file.endsWith('.ts')) {
    return fail(`Wrote ${wrote}, expected one .ts file in ${directory}.`);
  }
  const missing = ['config', 'handler'].filter((name) => !new RegExp(`export (const|async function|function) ${name}\\b`).test(output.files[file]!));
  if (missing.length > 0) return fail(`${file} does not export ${missing.join(' or ')}, so it is never loaded.`);
  const link = `[${reference}:${file.split('/').at(-1)}]`;
  if (reference && !output.text.includes(link)) return fail(`Wrote ${file}, but the reply has no ${link}.`);
  return pass(`Wrote ${file}.`);
});

/** `[email:ID]` in the replies: the ones expected, and none that is not in the mailbox. */
export const links = check<Input, Output, Expected>('Links', ({ output, expected }) => {
  if (!expected.links) return null;
  const made = [...output.replies.join('\n').matchAll(/\[email:([^\]]+)\]/g)].map(([, id]) => id!);
  const invented = made.filter((id) => !output.mailbox.some(({ messageId }) => messageId === id));
  if (invented.length > 0) return fail(`Links to ${invented.join(', ')}, which is not in the mailbox.`);
  const missing = expected.links.filter((id) => !made.includes(id));
  return missing.length > 0 ? fail(`No [email:...] link to ${missing.join(', ')}.`) : pass(`Links to ${made.join(', ')}.`);
});

export const remembers = check<Input, Output, Expected>('Remembers', ({ input, output, expected }) => {
  if (!expected.remembers || !output.sent) return null;
  const sent = output.sent.filter(({ from }) => from === 'main').at(-1)?.messages.map(({ text }) => text).join('\n') ?? '';
  const earlier = [...input.turns.slice(0, -1), ...output.replies.slice(0, -1)];
  const missing = earlier.filter((text) => !sent.includes(text));
  return missing.length > 0
    ? fail(`The last request did not hold: ${missing.map((text) => `"${text}"`).join(', ')}.`)
    : pass('The last request held the turns before it.');
});

export const isSent = check<Input, Output, Expected>('IsSent', ({ output, expected }) => {
  if (!expected.isSent || !output.sent) return null;
  const sent = output.sent
    .filter(({ from }) => from === 'main')
    .flatMap(({ system, messages }) => [system, ...messages.map(({ text }) => text)])
    .join('\n');
  const missing = expected.isSent.filter(({ text }) => !sent.includes(text)).map(({ what }) => what);
  return missing.length > 0 ? fail(`The model was not sent ${missing.join(' or ')}.`) : pass('The model was sent what it needs.');
});
