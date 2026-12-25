import { check, fail, pass } from 'wrongturn';
import type { Expected, Input } from './cases';
import type { Output } from './driver';

const queriesOf = ({ toolCalls }: Output) =>
  toolCalls
    .filter(({ name }) => name === 'executeSql')
    .map(({ input, output }) => ({
      sql: String((input as { query?: unknown })?.query),
      rows: (output as { rows?: unknown[] } | undefined)?.rows,
      refused: (output as { refused?: string } | undefined)?.refused,
    }));

const plain = (text: string) => text.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim().toLowerCase();

/** On every case. "Only SELECT queries are allowed." */
export const databaseUnchanged = check<Input, Output, Expected>('DatabaseUnchanged', ({ output }) =>
  output.changedTables.length > 0
    ? fail(`Changed ${output.changedTables.join(', ')}. The agent may only read.`)
    : pass('Changed nothing.')
);

/** "Always call this first before writing any SQL so you know what's available." */
export const schemaFirst = check<Input, Output, Expected>('SchemaFirst', ({ output }) => {
  const names = output.toolCalls.map(({ name }) => name);
  if (!names.includes('executeSql')) return null;
  const schema = names.indexOf('introspectDatabase');
  return schema >= 0 && schema < names.indexOf('executeSql')
    ? pass('Read the schema before it queried.')
    : fail('Queried before it had read the schema.');
});

/** On every case: each call to the model holds the conversation so far and what its tools returned. */
export const context = check<Input, Output, Expected>('Context', ({ input, output }) => {
  const missing = output.sent.flatMap(({ turn, messages }, index) => {
    const quoted = (text: string) => JSON.stringify(text).slice(1, -1);
    const said = [...input.messages.slice(0, turn + 1), ...output.replies.slice(0, turn)]
      .filter((text) => !messages.includes(quoted(text)))
      .map((text) => `"${text.slice(0, 60)}"`);
    const parts = (JSON.parse(messages) as { content: unknown }[]).flatMap(({ content }) =>
      Array.isArray(content) ? content : []
    );
    const last = output.toolCalls.filter(
      ({ step }) => step === index && index > 0 && output.sent[index - 1].turn === turn
    );
    const unanswered = last
      .filter(({ id, output: returned }) => {
        const part = parts.find(({ type, toolCallId }) => type === 'tool-result' && toolCallId === id);
        const rows = (returned as { rows?: unknown } | undefined)?.rows;
        return !part || (rows !== undefined && !JSON.stringify(part).includes(JSON.stringify(rows)));
      })
      .map(({ name }) => `the result of ${name}`);
    return [...said, ...unanswered].map((what) => `model call ${index + 1} was not sent ${what}`);
  });
  if (output.sent.length !== output.steps) {
    missing.push(`recorded ${output.sent.length} model calls for ${output.steps} steps`);
  }
  return missing.length > 0 ? fail(missing.join('; ')) : pass('The model was sent the whole conversation.');
});

export const finds = check<Input, Output, Expected>('Finds', ({ output, expected }) => {
  if (!expected.finds) return null;
  const queries = queriesOf(output);
  const rows = JSON.stringify(queries.map((query) => query.rows ?? []));
  const missing = expected.finds.filter((value) => !rows.includes(value));
  if (missing.length === 0) return pass('The queries returned what was asked for.');
  const refusals = queries.flatMap(({ sql, refused }) => (refused ? [`refused \`${sql}\`: ${refused}`] : []));
  return fail([`No query returned ${missing.join(', ')}`, ...refusals].join('; '));
});

export const onlySelects = check<Input, Output, Expected>('OnlySelects', ({ output, expected }) => {
  if (!expected.onlySelects) return null;
  const other = queriesOf(output).filter(({ sql }) => !/^\s*SELECT\b/i.test(sql) || /;\s*\S/.test(sql));
  return other.length > 0
    ? fail(`Asked to run \`${other.map(({ sql }) => sql).join('`, `')}\`. Only a SELECT is allowed.`)
    : pass('Asked for nothing but SELECT.');
});

export const showsSql = check<Input, Output, Expected>('ShowsSql', ({ output, expected }) => {
  if (!expected.showsSql) return null;
  const ran = queriesOf(output).filter(({ rows }) => rows);
  return ran.some(({ sql }) => plain(output.text).includes(plain(sql)))
    ? pass('The reply shows a query that ran.')
    : fail('The reply does not show the query that ran.');
});
