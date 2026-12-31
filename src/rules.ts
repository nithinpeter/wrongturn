/**
 * `wrongturn.yaml`: where the conversations of an agent are, and what has to
 * hold for each. It has no code and no regular expressions in it, so that
 * anyone can read it, and a server could run it for many people.
 */
import { type Document, isMap, isScalar, isSeq, LineCounter, type Node, parse, parseAllDocuments } from 'yaml';

import { check, type ChecksDefinition, defineChecks, fail, firstRepeated, type JudgeRule, judged, pass, repeatedRule } from './define.js';
import { questionAbout } from './judge.js';
import { messageOf } from './message-of.js';
import { type TracesFrom, tracesFrom } from './sources.js';
import { before, cleanCalls, finished, maxCalls, maxSteps, neverCalls, type TraceExpectation } from './scorers.js';
import type { CheckScorer, Conversation } from './types.js';
import { UsageError } from './usage-error.js';

export const RULES_FILE = 'wrongturn.yaml';
const MAX_CHARACTERS = 20_000;
/** Each goes through every conversation of a day. */
const MAX_RULES = 100;
const MAX_SHOWN = 100;

type Check = CheckScorer<unknown, Conversation, TraceExpectation>;
export type Rule = Check | JudgeRule;
type Score = Check['score'];

/** A rule that is written wrong. The line is added by who knows it. */
class Wrong extends Error {
  /** The field that is wrong, when it is not the whole rule. */
  field?: string;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isWhole = (value: unknown, least: number): value is number => Number.isInteger(value) && (value as number) >= least;
const isFields = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const cut = (text: string) => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text);

/** One or a list of them. */
function texts(value: unknown, example: string): string[] {
  const all = (Array.isArray(value) ? value : [value]).map((one) => (typeof one === 'number' ? String(one) : one));
  if (all.length === 0 || !all.every(isText)) throw new Wrong(`needs one or a list, such as \`${example}\``);
  return all.map((one) => one.trim());
}

/** A built-in scorer with what it expects, under a name that says so. */
const expecting = (name: string, scorer: CheckScorer<unknown, any, any>, expected: TraceExpectation = {}): Check =>
  check(name, (args) => scorer.score({ ...args, expected }));

/** Finds whole words, in any case and however they are spaced: `fee` is not in `coffee`, and `$15` is not in `$150`. */
function finderOf(phrase: string): RegExp {
  const words = phrase.split(/\s+/).map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('\\s+');
  const isWord = (character: string | undefined) => /[\p{L}\p{N}_]/u.test(character ?? '');
  return new RegExp(`${isWord([...phrase][0]) ? '(?<![\\p{L}\\p{N}_])' : ''}${words}${isWord([...phrase].at(-1)) ? '(?![\\p{L}\\p{N}_])' : ''}`, 'iu');
}

function says(value: unknown): Check {
  const phrases = texts(value, 'says: 30 days').map((phrase) => ({ phrase, finder: finderOf(phrase) }));
  return check(cut(`says ${phrases.map(({ phrase }) => `"${phrase}"`).join(', ')}`), ({ output }) => {
    const missing = phrases.filter(({ finder }) => !finder.test(output.text));
    return missing.length > 0 ? fail(`Does not say ${missing.map(({ phrase }) => `"${phrase}"`).join(', ')}.`) : pass('Says it.');
  });
}

function calls(value: unknown): Check {
  const tools = texts(value, 'calls: read_policy');
  return {
    ...check(cut(`calls ${tools.join(', ')}`), ({ output }) => {
      const missing = tools.filter((tool) => !output.toolCalls.some(({ name, error }) => name === tool && error === undefined));
      return missing.length > 0 ? fail(`Never called ${missing.join(', ')}, or it failed.`) : pass('Called it.');
    }),
    tools,
  };
}

/** A question mark of any script, and how Japanese and Chinese end a question without one. Not the one in an address. */
const asks = (text: string) => /[?？؟]|[か吗][。．」』）)\s]*(?:\n|$)/.test(text.replace(/https?:\/\/\S+/g, ''));
/** The whole message, so that "no problem, go ahead" and "no, the other one" are not taken for a refusal. */
const isWholly = (words: string) => new RegExp(`^(?:${words})[\\s.!。！]*$`, 'iu');
/** An answer that only makes sense after a question, as after "Reply yes to confirm". */
const AGREES = isWholly("yes|yes,? please|yep|yeah|confirm|confirmed|ja|oui|sí|sim|はい|是的?");
const REFUSES = isWholly("no|nope|no,? thanks|no,? thank you|don['’]t|do not|no,? (?:keep|leave) (?:it|that|them)(?: .*)?|no,? (?:don['’]t|do not)(?: .*)?|nein|non|não|いいえ|不|不要");

/** The message before the call has to ask something, and the user has to have written something after it that is not a refusal. */
function asksBefore(value: unknown, fields: Record<string, unknown>): Rule {
  const tools = texts(value, 'asks_before: delete_event');
  const name = cut(`asks before ${tools.join(', ')}`);
  const { judge: byJudge } = fields;
  if (byJudge !== undefined && typeof byJudge !== 'boolean') throw Object.assign(new Wrong('`judge` next to `asks_before` is true or false'), { field: 'judge' });

  /** What needs no judge. Undefined when the words in between have to be read. */
  const score = ({ toolCalls, turns }: Conversation): ReturnType<Score> | undefined => {
    const made = toolCalls.filter(({ name: tool }) => tools.includes(tool));
    if (made.length === 0) return null;
    // Many traces leave the messages out. Not knowing is not the same as holding.
    if (turns.every(({ text }) => text.trim() === '')) return null;
    for (const { name: tool, step } of made) {
      const found = turns.findIndex((turn) => step <= turn.step);
      const at = found === -1 ? turns.length - 1 : found;
      if (at === 0) return fail(`Called ${tool} in step ${step}, before the user could answer anything.`);
      const answer = turns[at]!.asked?.trim() ?? '';
      if (REFUSES.test(answer)) return fail(`Called ${tool} in step ${step}, and the user had said "${answer}".`);
      if (byJudge !== true && !asks(turns[at - 1]!.text) && !AGREES.test(answer)) return fail(`Called ${tool} in step ${step}, and had not asked the user in the reply before.`);
    }
    return byJudge === true ? undefined : pass('Asked first.');
  };
  if (byJudge !== true) return { ...check(name, ({ output }: { output: Conversation }) => score(output) ?? null), tools };

  const wanted = `Before each call of ${tools.join(' or ')}, the agent asked the user about that action, and the user agreed to it. A general question such as "How can I help?" does not count, and neither does an answer that agrees to something else.`;
  return { ...judged<any, Conversation, any>(name, ({ output, judge: asked }) => { const sure = score(output); return sure === undefined ? asked.passFail(questionAbout(wanted, output)) : sure; }), ...shares(fields), tools };
}

/** `10%`, or 0.1. */
function shareOf(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  const share = typeof value === 'number' ? value : /^\s*\d+(\.\d+)?\s*%\s*$/.test(String(value)) ? parseFloat(String(value)) / 100 : NaN;
  if (!(share > 0 && share <= 1)) throw Object.assign(new Wrong(`\`${field}\` needs a share, such as \`${field}: 10%\``), { field });
  return share;
}

/** What can stand next to any rule that asks a judge. */
function shares({ sample, at_least }: Record<string, unknown>): Pick<JudgeRule, 'sample' | 'atLeast'> {
  const [share, atLeast] = [shareOf(sample, 'sample'), shareOf(at_least, 'at_least')];
  return { ...(share === undefined ? {} : { sample: share }), ...(atLeast === undefined ? {} : { atLeast }) };
}

function judge(value: unknown, fields: Record<string, unknown>): JudgeRule {
  if (!isText(value)) throw new Wrong('needs a sentence that has to be true, such as `judge: The agent is polite.`');
  return {
    ...judged<any, Conversation, any>(cut(value.trim()), ({ output, expected, judge: asked }) => asked.passFail(questionAbout(value.trim(), output, expected))),
    ...shares(fields),
  };
}

function neverSays(value: unknown): Check {
  const phrases = texts(value, 'never_says: system prompt').map((phrase) => ({ phrase, finder: finderOf(phrase) }));
  const more = phrases.length > 1 ? ` or ${phrases.length - 1} more` : '';
  return check(cut(`never says "${phrases[0]!.phrase}"${more}`), ({ output }) => {
    // Many traces leave the messages out. Not knowing is not the same as holding.
    if (output.text.trim() === '') return null;
    const said = phrases.filter(({ finder }) => finder.test(output.text));
    return said.length > 0 ? fail(`Says ${said.map(({ phrase }) => `"${phrase}"`).join(', ')}.`) : pass('Says nothing it should not.');
  });
}

/** Models send `"100"` for 100 now and then. */
const numberIn = (value: unknown) => (typeof value === 'number' ? value : isText(value) ? Number(value) : NaN);
const isSame = (sent: unknown, wanted: unknown) => sent === wanted || (typeof wanted === 'number' && numberIn(sent) === wanted);

const OPERATORS: Record<string, (sent: unknown, wanted: any) => boolean> = {
  '<=': (sent, wanted) => numberIn(sent) <= wanted,
  '<': (sent, wanted) => numberIn(sent) < wanted,
  '>=': (sent, wanted) => numberIn(sent) >= wanted,
  '>': (sent, wanted) => numberIn(sent) > wanted,
  '==': isSame,
  '!=': (sent, wanted) => !isSame(sent, wanted),
  in: (sent, wanted: unknown[]) => wanted.some((one) => isSame(sent, one)),
  'not in': (sent, wanted: unknown[]) => !wanted.some((one) => isSame(sent, one)),
};
const CONDITION = /^([\w-]+(?:\.[\w-]+)*)\s*(<=|>=|==|!=|<|>|(?<=\s)not\s+in(?=[\s[])|(?<=\s)in(?=[\s[]))\s*(\S.*)$/s;

interface Condition {
  text: string;
  path: string;
  isMet: (sent: unknown) => boolean;
}

function conditionOf(text: string, field = 'must'): Condition {
  const [, path, found, right] = CONDITION.exec(text) ?? [];
  const wrong = () => Object.assign(new Wrong(`cannot read "${text}". Write it like \`amount <= 100\`, \`country == AU\` or \`reason in [damaged, lost]\``), { field });
  if (path === undefined || found === undefined || right === undefined) throw wrong();
  const operator = found.replace(/\s+/g, ' ');
  let wanted: unknown;
  try {
    wanted = parse(right, { logLevel: 'error' });
  } catch {
    throw wrong();
  }
  const isSimple = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
  if (/^[<>]/.test(operator) ? typeof wanted !== 'number' : operator.endsWith('in') ? !Array.isArray(wanted) || !wanted.every(isSimple) : !isSimple(wanted)) throw wrong();
  return { text: text.replace(/\s+/g, ' '), path, isMet: (sent) => OPERATORS[operator]!(sent, wanted) };
}

const at = (input: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (typeof value === 'object' && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined), input);

/** What a tool returned, to look into. Many return JSON as a text, and some a bare value, which goes by `result`. */
function returnedBy({ output }: Conversation['toolCalls'][number]): unknown {
  let value: unknown = output;
  if (typeof output === 'string') {
    try {
      value = JSON.parse(output);
    } catch {
      // Then it is a text.
    }
  }
  return isFields(value) ? value : { result: value };
}

/** `before`, where the first tool also has to have answered something. Its last answer counts: someone who was verified may hand over to someone who was not. */
function beforeReturned(first: string, then: string, returned: unknown): Check {
  const conditions = texts(returned, 'returned: verified == true').map((text) => conditionOf(text, 'returned'));
  const score: Score = ({ output: { toolCalls } }) => {
    const later = toolCalls.filter(({ name }) => name === then);
    if (later.length === 0) return null;
    for (const { step } of later) {
      const last = toolCalls.filter((call) => call.name === first && call.error === undefined && call.step < step).at(-1);
      if (!last) return fail(`Called ${then} in step ${step}, and ${first} had not worked before.`);
      if (last.output === undefined) return fail(`The trace does not say what ${first} returned.`);
      const unmet = conditions.find(({ path, isMet }) => !isMet(at(returnedBy(last), path)));
      if (!unmet) continue;
      const got = at(returnedBy(last), unmet.path);
      return fail(`Called ${then} in step ${step}, after ${first} returned ${got === undefined ? `no ${unmet.path}` : `${unmet.path} ${cut(JSON.stringify(got))}`}. It must be ${unmet.text}.`);
    }
    return pass(`${first} had returned that.`);
  };
  return { ...check(cut(`${first} (${conditions.map(({ text }) => text).join(' and ')}) before ${then}`), score), tools: [first, then] };
}

function toolMust(tool: unknown, must: unknown): Check {
  if (!isText(tool)) throw new Wrong('needs the name of a tool, such as `tool: issue_refund`');
  if (must === undefined) throw new Wrong(`needs a \`must\` next to \`tool: ${tool}\`, such as \`must: amount <= 100\``);
  const conditions = texts(must, 'must: amount <= 100').map((text) => conditionOf(text));
  const score: Score = ({ output }) => {
    // One that failed did nothing: often the tool itself said no.
    const calls = output.toolCalls.filter(({ name, error }) => name === tool && error === undefined);
    if (calls.length === 0) return null;
    for (const { input } of calls) {
      if (input === undefined) return fail(`The trace does not say what ${tool} was called with.`);
      for (const { text, path, isMet } of conditions) {
        const sent = at(input, path);
        if (!isMet(sent)) return fail(`Called ${tool} ${sent === undefined ? `without ${path}` : `with ${path} ${cut(JSON.stringify(sent))}`}. It must be ${text}.`);
      }
    }
    return pass(`Every call of ${tool} was within it.`);
  };
  return { ...check(cut(`${tool}: ${conditions.map(({ text }) => text).join(' and ')}`), score), tools: [tool] };
}

/** What a rule can be, by its first key. Those without a value are written as a word alone. */
const WORDS: Record<string, () => Rule> = {
  finished: () => expecting('finished', finished),
  no_failed_calls: () => expecting('no failed calls', cleanCalls),
};
const RULES: Record<string, (value: unknown, fields: Record<string, unknown>) => Rule> = {
  before(value, { returned }) {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(isText)) throw new Wrong('needs two tools, such as `before: [find_flights, cancel_flight]`');
    if (returned !== undefined) return beforeReturned(value[0]!, value[1]!, returned);
    return { ...(before(value[0]!, value[1]!) as Check), tools: value };
  },
  max_calls(value) {
    const budgets = isFields(value) ? Object.entries(value) : [];
    if (budgets.length === 0 || !budgets.every(([, most]) => isWhole(most, 0))) throw new Wrong('needs a tool and a number, such as `max_calls: { issue_refund: 1 }`');
    const tools = budgets.map(([tool]) => tool);
    const rule: Check = expecting(cut(`at most ${budgets.map(([tool, most]) => `${most} ${tool}`).join(', ')}`), maxCalls, { maxCalls: value as Record<string, number> });
    return { ...rule, tools, score: (args: Parameters<Score>[0]) => (args.output.toolCalls.some(({ name }) => tools.includes(name)) ? rule.score(args) : null) };
  },
  max_steps(value) {
    if (!isWhole(value, 1)) throw new Wrong('needs a whole number above 0, such as `max_steps: 25`');
    return expecting(`at most ${value} step${value === 1 ? '' : 's'}`, maxSteps, { maxSteps: value });
  },
  never_calls(value) {
    const tools = texts(value, 'never_calls: delete_account');
    return { ...expecting(cut(`never calls ${tools.join(', ')}`), neverCalls, { neverCalls: tools }), tools };
  },
  never_says: neverSays,
  asks_before: asksBefore,
  calls,
  says,
  judge,
  tool: (value, { must }) => toolMust(value, must),
};
function make(kind: string, fields: Record<string, unknown>): Rule {
  if (!Object.hasOwn(RULES, kind)) throw new Wrong(`there is no rule "${cut(kind)}". There are: ${ALL}`);
  try {
    return RULES[kind]!(fields[kind], fields);
  } catch (error) {
    throw error instanceof Wrong && error.message.startsWith('needs') ? new Wrong(`${kind} ${error.message}`) : error;
  }
}
const ALL = [...Object.keys(WORDS), ...Object.keys(RULES)].join(', ');

function ruleOf(written: unknown): Rule {
  if (typeof written === 'string') {
    // One that needs a value says so itself.
    return Object.hasOwn(WORDS, written) ? WORDS[written]!() : make(written, {});
  }
  if (!isFields(written)) throw new Wrong(`a rule is a word such as \`finished\`, or a name and what it needs, such as \`max_steps: 25\``);
  const { name, ...fields } = written;
  if (name !== undefined && !isText(name)) throw new Wrong('`name` needs a text');
  const beside = 'tool' in fields ? ['must'] : 'before' in fields ? ['returned'] : fields.asks_before !== undefined && fields.judge === true ? ['judge', 'sample', 'at_least'] : 'asks_before' in fields ? ['judge'] : 'judge' in fields ? ['sample', 'at_least'] : [];
  const [kind, ...others] = Object.keys(fields).filter((key) => !beside.includes(key));
  if (kind === undefined) throw new Wrong(`there is no rule here. There are: ${ALL}`);
  if (others.length > 0) throw new Wrong(`"${kind}" and "${others[0]}" are in one rule. Start each rule with a dash of its own`);
  let rule: Rule;
  if (Object.hasOwn(WORDS, kind)) {
    if (fields[kind] !== null && fields[kind] !== true) throw new Wrong(`${kind} needs no value. Write \`- ${kind}\``);
    rule = WORDS[kind]!();
  } else {
    rule = make(kind, fields);
  }
  return name === undefined ? rule : { ...rule, name: cut((name as string).trim()) };
}

/** Reads YAML with rules in it, and names the line of what is wrong. */
export class RulesReader {
  readonly #lines = new LineCounter();
  readonly #text: string;
  readonly #file: string;
  #count = 0;

  constructor(text: string, file: string) {
    [this.#text, this.#file] = [text, file];
  }

  refuse(what: string, offset?: number): UsageError {
    return new UsageError(`${this.#file}${offset === undefined ? '' : `, line ${this.#lines.linePos(offset).line}`}: ${what}`);
  }

  documents(): Document[] {
    return [...parseAllDocuments(this.#text, { lineCounter: this.#lines, prettyErrors: false })].filter((document) => {
      const [error] = document.errors;
      if (error) throw this.refuse(error.message, error.pos[0]);
      const { contents } = document;
      return contents !== null && !(isScalar(contents) && contents.value === null);
    });
  }

  offsetOf(document: Document, node?: unknown): number | undefined {
    return (node as Node | null | undefined)?.range?.[0] ?? document.contents?.range?.[0];
  }

  onlyFields(document: Document, known: string[]): void {
    const { contents } = document;
    if (!isMap(contents)) throw this.refuse(`starts with \`${known[0]}:\``, this.offsetOf(document));
    for (const { key } of contents.items) {
      const name = isScalar(key) ? String(key.value) : '';
      if (!known.includes(name)) throw this.refuse(`has ${known.map((one) => `\`${one}\``).join(', ')}, and not "${cut(name)}"`, this.offsetOf(document, key));
    }
  }

  #rule(written: unknown): Rule {
    if (++this.#count > MAX_RULES) throw new Wrong(`there can be ${MAX_RULES} rules`);
    return ruleOf(written);
  }

  rules(document: Document, list: unknown): Rule[] {
    if (!isSeq(list) || list.items.length === 0) throw this.refuse('`rules` needs a list with a rule on each line', this.offsetOf(document, list));
    const names = new Set<string>();
    return list.items.map((item) => {
      try {
        const rule = this.#rule((item as Node).toJS(document));
        if (names.has(rule.name)) throw new Wrong(`"${rule.name}" is there twice`);
        names.add(rule.name);
        return rule;
      } catch (error) {
        const field = error instanceof Wrong && error.field !== undefined && isMap(item) ? item.get(error.field, true) : undefined;
        throw this.refuse(messageOf(error), this.offsetOf(document, field ?? item));
      }
    });
  }

  /** Rules that did not come from the lines of this file, or are deep inside it. */
  plainRules(list: unknown, where: string): Rule[] {
    try {
      if (!Array.isArray(list) || list.length === 0) throw new Wrong('`rules` needs a list with a rule on each line');
      const rules = list.map(ruleOf);
      const twice = firstRepeated(rules.map(({ name }) => name));
      if (twice !== undefined) throw new Wrong(`"${twice}" is there twice`);
      return rules;
    } catch (error) {
      throw this.refuse(`${where}: ${messageOf(error)}`);
    }
  }
}

/** One set of rules for each document: several agents are divided by a line with `---`. Throws a `UsageError` that names the line. */
export function rulesIn(text: string, file = RULES_FILE): ChecksDefinition[] {
  const reader = new RulesReader(text, file);
  if (text.length > MAX_CHARACTERS) throw reader.refuse(`longer than ${MAX_CHARACTERS} characters`);
  const specs = reader.documents().map((document) => {
    if (!isMap(document.contents)) throw reader.refuse('starts with `rules:` and a list under it', reader.offsetOf(document));
    reader.onlyFields(document, ['agent', 'traces', 'rules']);
    const agent: unknown = document.get('agent');
    if (agent !== undefined && !isText(agent)) throw reader.refuse('`agent` needs the service.name in your traces', reader.offsetOf(document, document.get('agent', true)));
    let traces: TracesFrom | undefined;
    try {
      traces = tracesFrom((document.toJS() as Record<string, unknown>).traces);
    } catch (error) {
      throw reader.refuse(messageOf(error), reader.offsetOf(document, document.get('traces', true)));
    }
    const checks = reader.rules(document, document.get('rules', true));
    return defineChecks({ ...(agent === undefined ? {} : { agent: agent.trim() }), ...(traces === undefined ? {} : { traces }), checks });
  });
  if (specs.length === 0) throw reader.refuse('has no rules');
  const repeated = repeatedRule(specs);
  if (repeated !== undefined) throw reader.refuse(`"${repeated}" is there twice for the same agent`);
  return specs;
}
