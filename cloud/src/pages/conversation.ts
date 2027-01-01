/** One conversation as a road: what was asked, what the agent did, what it answered, and where it took the wrong turn. */
import type { CaseResult, Conversation, PathStop } from 'wrongturn/spans';

import type { Project } from '../store.js';
import { type Day, titleOf } from '../traces.js';
import { type Broke, duration, type Filter, linkToBroken, linkToTalk, shortDay } from './dashboard.js';
import { copyable, home, html, type Html, main, page, type Place, plural, raw } from './html.js';
import { type Turn, turnIn } from './turn.js';

/** Of one input or answer of a tool. */
const MOST_TEXT = 50_000;
/** Of them on one line. */
const MOST_SHORT = 160;

const textOf = (value: unknown) => {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '');
  return text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}\n… and ${(text.length - MOST_TEXT).toLocaleString('en')} characters more` : text;
};
const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
/** `order: A-1182, amount: 64`, which more people can read than JSON. */
function inShort(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'object') return cut(String(value).replace(/\s+/g, ' '), MOST_SHORT);
  const one = (inner: unknown) => (typeof inner === 'string' ? cut(inner.replace(/\s+/g, ' '), 60) : cut(JSON.stringify(inner) ?? '', 60));
  return cut(Array.isArray(value) ? value.slice(0, 20).map(one).join(', ') : Object.entries(value).slice(0, 20).map(([key, inner]) => `${key}: ${one(inner)}`).join(', '), MOST_SHORT);
}

/** From the straight road to the wrong one. */
const LEAVES = raw('<svg viewBox="0 0 36 44" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0L36 34V44"/></svg>');

interface Found extends Broke {
  turn?: Turn;
}
const plate = ({ rule, reason, kind }: Broke) => html`<p class="plate"><b>${rule}${kind === 'judge' && html` <span class="soft small">judge</span>`}</b>${reason}</p>`;

function callOf({ name, input, output, error, durationMs }: PathStop): Html {
  const gave = error !== undefined ? `failed: ${inShort(error)}` : inShort(output);
  return html`<details class="call"><summary><span class="does"><code>${name}</code><span>${inShort(input)}</span></span><span class="ms">${durationMs !== undefined && duration(durationMs)}</span>${gave && html`<span class="gave${error !== undefined && ' wrong'}">${gave}</span>`}</summary><div class="full">
<p>Sent</p><pre tabindex="0">${textOf(input ?? 'nothing')}</pre>
${error !== undefined ? html`<p>Error</p><pre tabindex="0">${textOf(error)}</pre>` : html`<p>Returned</p><pre tabindex="0">${output === undefined ? 'The trace does not say.' : textOf(output)}</pre>`}</div></details>`;
}

export interface Shown {
  agent: string;
  day: string;
  one: CaseResult;
  reports: Day['reports'];
  /** How many of this agent came after the check of that day. */
  late: number;
  link: string;
  /** Its place among those that broke the same rule, or any. */
  walk?: { filter: Filter; at: number; of: number; before?: string; after?: string };
}

export function conversationPage(place: Place, project: Project, { agent, day, one, reports, late, link, walk }: Shown): string {
  const [run] = one.runs;
  const turns = ((run?.output ?? {}) as Partial<Conversation>).turns ?? [];
  const calls = run?.trace?.calls ?? [];
  const usage = run?.trace?.usage;
  const report = reports.find((found) => found.agent === agent);
  const unsure = report?.rules.filter(({ held, broke }) => !held && broke === 0).length ?? 0;
  const broke: Found[] = (report?.rules ?? []).flatMap(({ name, kind, broken }) => broken.filter(({ traceId }) => traceId === one.traceId).map(({ reason }) => ({ rule: name, kind, reason, turn: kind === 'check' ? turnIn(reason, calls) : undefined })));
  if (run?.error !== undefined && broke.length === 0) broke.push({ rule: 'Ran without an error', kind: 'check', reason: run.error });
  const several = turns.filter(({ asked }) => asked).length > 1;

  // The first wrong call is where the road turns. What comes later is on the wrong road, and may break more.
  const first = calls.find((call) => broke.some(({ turn }) => turn?.call === call));
  const idOf = (call: PathStop) => `call-${calls.indexOf(call) + 1}`;
  let isOff = false;
  const stops: Html[] = [];
  const stop = (body: Html, { dot, id, kind = '' }: { dot?: number; id?: string; kind?: string } = {}) =>
    stops.push(html`<li class="${[kind, isOff && 'off'].filter(Boolean).join(' ')}"${id && html` id="${id}"`}><span class="stop"${dot === undefined ? html` aria-hidden="true"` : html` title="Step ${dot}"`}>${dot}</span>${body}</li>`);

  let before = 0;
  turns.forEach(({ asked, step, text }, index) => {
    if (asked) stop(html`<h2 class="who">User</h2><div class="said">${asked}</div>`);
    // Calls after the last answer belong to the last message too.
    for (const call of calls.filter((one) => one.step > before && (one.step <= step || index === turns.length - 1))) {
      const here = broke.filter(({ turn }) => turn?.call === call);
      if (call === first) {
        const missed = here.find(({ turn }) => turn?.missed)?.turn?.missed;
        if (missed) stop(html`<p><code>${missed.what}</code><span class="small">${missed.note}</span></p>`, { kind: 'missed' });
        isOff = true;
      }
      stop(html`${call === first && LEAVES}${callOf(call)}${here.map(plate)}`, { dot: call.step, id: idOf(call), kind: call === first ? 'turn' : '' });
    }
    before = step;
    stop(html`<h2 class="who">${agent}</h2><div class="said">${text || html`<span class="soft">No reply.</span>`}</div>`);
  });

  const go = (to: string | undefined, name: string, rel: string, key: string) => (to
    ? html`<a class="button outline" rel="${rel}" href="${linkToTalk(project, to, walk!.filter)}">${name}<kbd class="sr">, or the ${key} arrow key</kbd></a>`
    : html`<button class="outline" disabled>${name}</button>`);
  return page('talk', titleOf(one), place, main(html`<div class="head"><h1>${titleOf(one)}</h1>${walk && html`<nav class="pager" aria-label="What broke"><a class="count" href="${linkToBroken(project, walk.filter)}">${walk.at} of ${walk.of.toLocaleString('en')}<span class="wide"> broken</span><span class="sr">, back to the list</span></a>${go(walk.before, 'Previous', 'prev', 'left')}${go(walk.after, 'Next', 'next', 'right')}</nav>`}</div>
<p class="facts-line"><a href="${home(project)}/day/${day}">${shortDay(day)}</a><span>${agent}</span><span>${plural(calls.length, 'tool call')}</span><span>${duration(run?.durationMs ?? 0)}</span>${run?.trace?.modelId && html`<span>${run.trace.modelId}</span>`}${usage && usage.inputTokens + usage.outputTokens > 0 && html`<span>${(usage.inputTokens + usage.outputTokens).toLocaleString('en')} tokens</span>`}${walk?.filter.rule && html`<span>Only ${walk.filter.rule}. <a href="${linkToTalk(project, one.traceId!)}">Show every rule</a></span>`}</p>
${broke.length > 0 ? html`<ul class="verdict" aria-label="What broke">${broke.map((found) => (found.turn ? html`<li><a href="#${idOf(found.turn.call)}"><b>${found.rule}</b><span>at step ${found.turn.call.step}</span></a></li>` : html`<li>${plate(found)}</li>`))}</ul>` : html`<p class="facts-line">${!report ? 'Not checked yet.' : report.rules.some(({ broke, broken }) => broke > broken.length) ? 'It is not among those that the check listed. A check lists the first 500 of each rule.' : `${late > 0 ? `Not listed as broken. ${plural(late, 'conversation')} of this day came after the check.` : 'No rule was found broken.'}${unsure > 0 ? ` ${plural(unsure, 'rule')} could not be checked that day.` : ''}`}</p>`}
<div class="with-aside"><ol class="trip">${stops}</ol>
<aside aria-labelledby="golden"><h2 id="golden">Add it to your golden dataset</h2><p>Run this in your repository, then write what the answer should have been.</p>
${copyable(`npx wrongturn add-case ${link}${several ? ' --turn 1' : ''}`, 'command')}
${several && html`<p><code>--turn</code> says which message to add.</p>`}</aside></div>`));
}
