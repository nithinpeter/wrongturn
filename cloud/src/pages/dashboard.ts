/** The project at a glance, and the list of one day. */
import type { Project } from '../store.js';
import type { Day, Line, RuleReport } from '../traces.js';
import { ago, dates, home, html, type Html, main, page, type Place, plural, problem, raw, sure } from './html.js';
import { type DayState, road } from './road.js';

/** Before someone asks for more. */
const MOST_BROKEN = 10;
const MOST_LINES = 100;
const MOST_LATEST = 10;
/** With each press. */
const MORE = 100;
/** Rules that always held, in a row each. */
const MOST_STEADY = 5;

export const shortDay = dates({ day: 'numeric', month: 'short' });
const longDay = dates({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const number = (count: number) => count.toLocaleString('en');
/** One of a thousand that broke is not none, and one that held less than it needs did not hold. */
const shareOf = (part: number, whole: number) => (whole === 0 ? 0 : part < whole ? Math.min(99.9, Math.round((part / whole) * 1000) / 10) : 100);
const heldShare = (share: number) => `${Math.floor(share * 1000 + 1e-6) / 10}%`;
const percent = (part: number, whole: number) => (part > 0 && shareOf(part, whole) === 0 ? 'under 0.1%' : `${shareOf(part, whole)}%`);
const sum = <T>(all: T[], of: (one: T) => number) => all.reduce((total, one) => total + of(one), 0);

export interface Broke {
  rule: string;
  reason: string;
  kind: RuleReport['kind'];
}
/** One rule of one agent, or all of them. */
export interface Filter {
  agent?: string;
  rule?: string;
}
type Talk = Line & { day: string; broke: Broke[] };

const seen = new WeakMap<Day, Map<string, Broke[]>>();
/** What broke in each conversation of a day, by trace. */
function brokenIn(day: Day): Map<string, Broke[]> {
  const before = seen.get(day);
  if (before) return before;
  const { lines = [], reports } = day;
  const found = new Map<string, Broke[]>();
  const add = (id: string, one: Broke) => found.set(id, [...(found.get(id) ?? []), one]);
  for (const { rules } of reports) for (const { name, kind, broken } of rules) for (const { traceId, reason } of broken) add(traceId, { rule: name, reason, kind });
  // Known without a check.
  for (const { traceId, failed } of lines) if (failed && !found.has(traceId)) add(traceId, { rule: FAILED, reason: 'It ended in an error', kind: 'check' });
  seen.set(day, found);
  return found;
}

const fits = ({ agent, broke }: Talk, filter: Filter) => (filter.agent === undefined || agent === filter.agent) && (filter.rule === undefined || broke.some(({ rule }) => rule === filter.rule));

/** Every conversation that broke a rule, the newest first. The same order everywhere, so that Next leads to what the list shows. */
export const brokenOf = (days: Day[], filter: Filter = {}): Talk[] =>
  days.flatMap((day) => {
    const broke = brokenIn(day);
    return (day.lines ?? []).filter(({ traceId }) => broke.has(traceId)).map((line) => ({ ...line, day: day.day, broke: broke.get(line.traceId)! })).reverse();
  }).filter((talk) => fits(talk, filter));

interface Count {
  broke: number;
  /** A check lists the first 500 of each rule. With several rules, nobody knows how many of the others are the same. */
  isLeast: boolean;
  /** Of these. What nobody checked may have broken a rule too, and is not among them. */
  of: number;
}
const totalOf = ({ lines = [], left = {} }: Day) => lines.length + sum(Object.values(left), (count) => count);
/** Whether a check looked at this agent on that day. */
const isCheckedIn = ({ reports }: Day, agent: string) => reports.some((report) => report.agent === agent);
const totalIn = ({ lines = [], left = {} }: Day, only: string) => lines.filter(({ agent }) => agent === only).length + (left[only] ?? 0);
/** Conversations that came after the check of their agent. Nobody knows which they are. */
export function lateIn(day: Day, agent?: string): number {
  return sum(day.reports.filter((report) => agent === undefined || report.agent === agent), (report) => Math.max(0, totalIn(day, report.agent) - report.conversations));
}
const FAILED = 'Ran without an error';
/** How many broke a rule on a day, those that are not in the list included. */
function countOf(day: Day, { agent, rule }: Filter = {}): Count {
  const reports = day.reports.filter((report) => agent === undefined || report.agent === agent);
  const failed = (day.lines ?? []).filter((line) => line.failed && (agent === undefined || line.agent === agent) && (rule === undefined || rule === FAILED));
  let isLeast = false;
  const ofAgents = reports.map(({ agent, rules }) => {
    const mine = rules.filter(({ name }) => rule === undefined || name === rule);
    // What failed is known without a check.
    const ids = new Set([...mine.flatMap(({ broken }) => broken.map(({ traceId }) => traceId)), ...failed.filter((line) => line.agent === agent).map(({ traceId }) => traceId)]);
    isLeast ||= rule === undefined && mine.some(({ broke, broken }) => broke > broken.length);
    return Math.max(ids.size, ...mine.map(({ broke }) => broke));
  });
  const others = failed.filter((line) => !isCheckedIn(day, line.agent)).length;
  const total = agent === undefined ? totalOf(day) : totalIn(day, agent);
  const checked = sum(reports, (report) => Math.min(totalIn(day, report.agent), report.conversations));
  const broke = sum(ofAgents, (count) => count) + others;
  return { broke, isLeast, of: day.reports.length === 0 ? total : Math.max(broke, checked + others) };
}
const sayCount = ({ broke, isLeast }: Pick<Count, 'broke' | 'isLeast'>) => `${isLeast ? 'at least ' : ''}${number(broke)}`;
/** Above a list that is shorter than the number beside it. */
const listed = (count: number, of: Pick<Count, 'broke' | 'isLeast'>) => of.broke > count && html`<p class="soft">${number(count)} of ${sayCount(of)} are listed here. A check lists at most 500 of each rule, and a day shows at most 2,000 conversations.</p>`;

const queryOf = (filter: Filter & { show?: string }) => {
  const query = new URLSearchParams(Object.entries(filter).filter((one): one is [string, string] => one[1] !== undefined)).toString();
  return query && `?${query}`;
};
const linkTo = (project: Project, day: string, filter: Filter & { show?: string } = {}) => `${home(project)}/day/${day}${queryOf(filter)}`;
export const linkToTalk = (project: Project, traceId: string, { agent, rule }: Filter = {}) => `${home(project)}/c/${traceId}${queryOf({ agent, rule })}`;
export const linkToBroken = (project: Project, filter: Filter = {}) => `${home(project)}${queryOf(filter)}#broken`;

// ---- The board

/** A round number at or above the highest. */
function ceiling(most: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, most)));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((step) => step * power).find((step) => step >= most && Number.isInteger(step))!;
}

/** It did not hold, and yet nothing broke it: a judge that gave no answer, or a tool that no conversation has. */
const isUnsure = ({ held, broke }: RuleReport) => !held && broke === 0;
const unsureIn = ({ reports }: Day) => sum(reports, ({ rules }) => rules.filter(isUnsure).length);
const stateOf = (rule: RuleReport | undefined): DayState => (!rule ? 'none' : isUnsure(rule) ? 'unsure' : !rule.held ? 'broke' : rule.applied === 0 ? 'quiet' : rule.broke > 0 ? 'some' : 'held');

const sayRule = ({ held, applied, broke, atLeast }: RuleReport) =>
  !held && broke === 0 ? 'could not be checked' : applied === 0 ? 'did not come up' : broke === 0 ? `held in ${number(applied)}` : atLeast === undefined ? `broken in ${number(broke)} of ${number(applied)}` : `held in ${heldShare((applied - broke) / applied)}, needs ${heldShare(atLeast)}`;
/** Names can be a sentence. Where one is cut, it can still be read. */
const named = (name: string) => html`<span${name.length > 40 && html` title="${name}"`}>${name}</span>`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A row for each rule and a column for each day. What broke last comes first, and what never broke is folded when it is much. */
function ruleRows(project: Project, all: string[], days: Map<string, Day>): Html[] {
  const agents = new Map<string, Map<string, Map<string, RuleReport>>>();
  for (const [day, { reports }] of days) for (const { agent, rules } of reports) for (const rule of rules) {
    const ofAgent = agents.get(agent) ?? agents.set(agent, new Map()).get(agent)!;
    (ofAgent.get(rule.name) ?? ofAgent.set(rule.name, new Map()).get(rule.name)!).set(day, rule);
  }
  const lastDay = all.findLast((day) => (days.get(day)?.reports.length ?? 0) > 0);
  const found = [...agents].map(([agent, rules]) => {
    const latest = all.findLast((day) => days.get(day)?.reports.some((report) => report.agent === agent))!;
    // A rule that was taken out of the file is history, and only its days show it.
    const now = [...rules].filter(([, byDay]) => byDay.has(latest)).map(([name, byDay]) => ({ name, byDay, last: byDay.get(latest)!, broke: sum([...byDay.values()], ({ broke }) => broke), applied: sum([...byDay.values()], ({ applied }) => applied) }));
    now.sort((a, b) => Number(a.last.held) - Number(b.last.held) || b.broke - a.broke);
    return { agent, latest, now, wrong: now.filter(({ last }) => !last.held).length };
  }).sort((a, b) => b.wrong - a.wrong || a.agent.localeCompare(b.agent));
  const isCalm = found.every(({ now }) => now.every(({ broke, last }) => broke === 0 && last.held));
  return found.map(({ agent, latest, now }) => {
    const rowOf = ({ name, byDay, last, broke, applied }: (typeof now)[number]) => {
      const of = all.map((day) => byDay.get(day));
      const said = `${capital(sayRule(last))}${latest === lastDay ? '' : `, ${shortDay(latest)}`}`;
      const states = of.map(stateOf);
      const wrongDays = all.map((day, index) => ({ day, index, rule: of[index] })).filter(({ rule }) => rule && rule.broke > 0);
      return html`<li class="line${!states.includes('broke') && ' calm'}" data-wrong="${states.map((state) => (state === 'broke' ? 1 : 0)).join('')}" data-days="${of.map((rule) => (rule ? sayRule(rule) : 'not checked')).join('|')}">
<div class="name">${broke > 0 ? html`<a href="${linkToBroken(project, { agent, rule: name })}">${named(name)}</a>` : named(name)}${last.kind === 'judge' && html` <small>judge</small>`}</div>
<div class="days">${raw(road(states, of.map((rule) => (rule?.applied ? rule.broke / rule.applied : 1))))}${wrongDays.map(({ day, index }) => html`<a class="day" href="${linkTo(project, day, { agent, rule: name })}" style="left:${((index / all.length) * 100).toFixed(3)}%" tabindex="-1" aria-hidden="true"></a>`)}</div>
<div class="now${last.broke > 0 && !last.held && latest === lastDay && ' wrong'}"><a href="${linkTo(project, latest, last.broke > 0 ? { agent, rule: name } : { agent })}">${said}</a></div>
<div class="sum">${broke > 0 ? html`<span class="sr">In ${all.length} days broken in </span>${number(broke)} <span class="soft">of ${number(applied)}</span>` : html`<span class="soft">0 of ${number(applied)}</span>`}</div></li>`;
    };
    const steady = now.filter(({ byDay }) => [...byDay.values()].every(({ held, broke }) => held && broke === 0));
    const idle = steady.filter(({ applied }) => applied === 0).length;
    const isFolded = steady.length > MOST_STEADY;
    return html`${agents.size > 1 && html`<li class="line agent"><span class="name"><span>${agent}</span></span></li>`}${now.filter((rule) => !isFolded || !steady.includes(rule)).map(rowOf)}${isFolded && html`<li class="fold"><details${isCalm && html` open`}><summary>${steady.length} ${steady.length < now.length ? 'other ' : ''}rules never broke${idle > 0 && `, ${idle === steady.length ? 'and' : `${idle} of them`} never came up`}</summary><ul class="talks">${steady.map(rowOf)}</ul></details></li>`}`;
  });
}

/** What the marks mean. The one that is rare is only there when it is needed. */
function key(hasUnsure: boolean): Html {
  const one = (state: DayState, text: string) => html`<span>${raw(road([state]))}${text}</span>`;
  return html`<p class="key">${one('held', 'Held')}${html`<span class="steps">${raw(road(['broke', 'broke', 'broke'], [0.02, 0.3, 1]))}Broke. Higher means a larger share</span>`}${one('some', 'Some broke, within its limit')}${one('quiet', 'Did not come up')}${hasUnsure && one('unsure', 'Could not be checked')}<span>No line: not checked</span></p>`;
}

function board(project: Project, all: string[], days: Map<string, Day>, isChecked: boolean): Html {
  const counts = all.map((day) => {
    const found = days.get(day);
    const total = found ? totalOf(found) : 0;
    const count = found ? countOf(found) : { broke: 0, isLeast: false, of: 0 };
    const unsure = found ? unsureIn(found) : 0;
    const rest = total - count.of;
    const broke = Math.min(total, count.broke);
    const hasCheck = (found?.reports.length ?? 0) > 0;
    return { day, total, broke, hasCheck, said: `${shortDay(day)}: ${plural(total, 'conversation')}${total === 0 ? '' : broke > 0 ? `, ${sayCount({ ...count, broke })} broke a rule` : !hasCheck ? ', not checked' : unsure > 0 ? `, none broke a rule, ${plural(unsure, 'rule')} could not be checked` : ', every rule held'}${hasCheck && rest > 0 ? `, ${number(rest)} not checked` : ''}` };
  });
  const top = ceiling(Math.max(4, ...counts.map(({ total }) => total)));
  const part = (count: number, whole: number) => `${((count / whole) * 100).toFixed(1)}%`;
  const picked = counts.findLast(({ hasCheck }) => hasCheck) ?? counts.findLast(({ total }) => total > 0);
  const last = all.length - 1;
  // The table below says the same to who cannot see or point at this.
  return html`<div class="board" id="board">
<div class="line top"><div class="name">Conversations <small>busiest day ${number(Math.max(...counts.map(({ total }) => total)))}</small></div>
<div class="days bars" aria-hidden="true">${counts.map(({ day, total, broke, said }) => html`<a${total > 0 && html` href="${linkTo(project, day)}"`} ${day === picked?.day && html` class="on"`} tabindex="-1" data-say="${said}">${total > 0 && html`<i style="height:${part(total, top)}">${broke > 0 && html`<i class="x" style="height:${part(broke, total)}"></i>`}</i>`}</a>`)}</div></div>
<div class="line axis" aria-hidden="true"><span></span><div class="days">${all.map((day, index) => html`<span>${index % 7 === last % 7 && shortDay(day)}</span>`)}</div>${isChecked && html`<span>Last check</span><span class="sum">${all.length} days</span>`}</div>
${picked && html`<a class="pick" href="${linkTo(project, picked.day)}"><span>${picked.said}</span></a>`}
${isChecked && html`<ul class="talks" aria-label="Rules">${ruleRows(project, all, days)}</ul>`}
<div class="at" aria-hidden="true"><b></b></div></div>
${isChecked && key([...days.values()].some((day) => unsureIn(day) > 0))}
<details class="more"><summary>Days as a table</summary><div class="scroll">${/* On a phone it is drawn as a list, and the roles keep it a table. */ ''}<table class="by-day" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Day</th><th role="columnheader" class="num">Conversations</th><th role="columnheader" class="num">Broke a rule</th><th role="columnheader" class="num">Share</th><th role="columnheader">By rule</th><th role="columnheader">Checked</th></tr></thead><tbody role="rowgroup">
${[...days.values()].map((day) => html`<tr role="row"><td role="cell" class="nowrap"><a href="${linkTo(project, day.day)}">${shortDay(day.day)}</a></td><td role="cell" class="num">${day.lines ? number(totalOf(day)) : '…'}${day.reports.length > 0 && countOf(day).of < totalOf(day) && html`<br><span class="soft small">${number(countOf(day).of)} checked</span>`}</td>${day.reports.length === 0 && countOf(day).broke === 0 ? html`<td role="cell" class="num soft"><span aria-hidden="true">–</span><span class="sr">not checked</span></td><td role="cell"></td>` : html`<td role="cell" class="num">${sayCount(countOf(day))}</td><td role="cell" class="num">${percent(countOf(day).broke, countOf(day).of)}</td>`}<td role="cell">${day.reports.flatMap(({ agent, rules }) => rules.filter(({ broke }) => broke > 0).map(({ name, broke, applied }) => html`<div><a href="${linkTo(project, day.day, { agent, rule: name })}">${day.reports.length > 1 && `${agent}: `}${name}</a> <span class="soft nowrap">${number(broke)} of ${number(applied)}</span></div>`))}</td><td role="cell">${day.reports[0] ? ago(day.reports[0].checkedAt) : html`<span class="soft">not yet</span>`}</td></tr>`)}
</tbody></table></div></details>`;
}

// ---- Lists of conversations

/** In a list of one rule, its name is above, and only the reasons differ. */
const whyOf = (broke: Broke[], { rule: only }: Filter) => broke.length > 0 && html`<span class="why">${broke.filter(({ rule }) => only === undefined || rule === only).map(({ rule, reason }) => html`<span>${only === undefined && html`<b${rule.length > 40 && html` title="${rule}"`}>${rule}</b> `}${reason.slice(0, 240)}</span>`)}</span>`;

const row = (project: Project, line: Line, broke: Broke[], filter: Filter, { agent, facts, isFirst }: { agent?: boolean; facts?: boolean; isFirst?: boolean }) => html`<li${isFirst && html` id="more"`}><a class="talk${facts && ' facts'}" href="${linkToTalk(project, line.traceId, broke.length > 0 ? filter : {})}"><span><b>${line.title}</b>${agent && html`<span class="who">${line.agent}</span>`}</span>${whyOf(broke, filter) || (facts && html`<span></span>`)}${facts && html`<span class="meta"><span>${plural(line.messages, 'message')}</span><span>${plural(line.calls, 'tool call')}</span><span>${duration(line.ms)}</span></span>`}</a></li>`;

/** To see one rule only. */
const chips = (all: { name: string; count: number; link: string; isHere: boolean }[]) =>
  all.length > 2 && html`<ul class="chips" aria-label="Show">${all.map(({ name, count, link, isHere }) => html`<li><a href="${link}"${isHere && html` aria-current="true"`}>${named(name)} <span class="n">${number(count)}</span></a></li>`)}</ul>`;

/** All of them, and then each rule with how many broke it. */
function byRule(talks: Talk[], last: Day | undefined, filter: Filter, hasAgents: boolean, link: (filter: Filter) => string) {
  const counts = new Map<string, { agent: string; rule: string; count: number }>();
  for (const { agent, broke } of talks) for (const rule of new Set(broke.map(({ rule }) => rule))) {
    const key = JSON.stringify([agent, rule]);
    counts.set(key, { agent, rule, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  const isWrong = ({ agent, rule }: { agent: string; rule: string }) => last?.reports.some((report) => report.agent === agent && report.rules.some(({ name, held }) => name === rule && !held)) ?? false;
  return chips([
    { name: 'All', count: talks.length, link: link({}), isHere: filter.rule === undefined && filter.agent === undefined },
    // The chosen one comes first, where a phone shows it, and then what did not hold.
    ...[...counts.values()].sort((a, b) => Number(isWrong(b)) - Number(isWrong(a)) || b.count - a.count).map(({ agent, rule, count }) => ({ name: hasAgents ? `${agent}: ${rule}` : rule, count, link: link({ agent, rule }), isHere: filter.rule === rule && (filter.agent === undefined || filter.agent === agent) }))
      .sort((a, b) => Number(b.isHere) - Number(a.isHere)),
  ]);
}

const mostOf = (show: string | undefined, most: number) => (show === 'all' ? Infinity : Math.max(most, Math.floor(Number(show)) || 0));
/** The first of those that a press added, where the page goes on. */
const firstNew = (show: string | undefined, most: number) => (show === undefined || show === 'all' ? -1 : mostOf(show, most) - MORE);
const moreOf = (shown: number, most: number, all: number, link: (show: string) => string) => shown < all && html`<p class="more">${all - shown > MORE && html`<a class="button outline" href="${link(String(most + MORE))}#more">Show ${MORE} more</a> `}<a class="button outline" href="${link('all')}">Show all ${number(all)}</a></p>`;

const reload = 'Some conversations are still being read. Reload the page in a moment.';

/** One number, what it is compared with, and what it is made of. */
const figure = (name: string, big: unknown, beside: unknown, sub: unknown) => html`<div><dt>${name}</dt><dd class="big">${big} <small>${beside}</small></dd><dd class="sub">${sub}</dd></div>`;

function figures(days: Day[], last: Day, today: string): Html {
  const checked = days.filter(({ reports }) => reports.length > 0);
  const count = (some: Day[]) => {
    const counts = some.map((day) => countOf(day));
    const [broke, total] = [sum(counts, ({ broke }) => broke), sum(counts, ({ of }) => of)];
    return { size: shareOf(broke, total), share: percent(broke, total), of: `${sayCount({ broke, isLeast: counts.some(({ isLeast }) => isLeast) })} of ${number(total)}` };
  };
  const [week, before, month] = [count(checked.slice(0, 7)), count(checked.slice(7, 14)), count(checked)];
  const [now7, then7] = [week.size, before.size];
  const rules = last.reports.flatMap(({ rules }) => rules);
  const unsure = unsureIn(last);
  const within = rules.filter(({ held, broke }) => held && broke > 0).length;
  const wrong = rules.filter((rule) => !rule.held && !isUnsure(rule));
  const now = days.find(({ day }) => day === today);
  return html`<dl class="nums">
${checked.length > 7 && figure('Broke, last 7 checked days', week.share, checked.length >= 14 && (now7 === then7 ? 'as before' : html`<span${now7 > then7 && html` class="wrong"`}>${now7 > then7 ? 'up' : 'down'} from ${before.share}</span>`), `${week.of} conversations`)}
${figure(`Broke, ${checked.length > 7 ? '30 days' : plural(checked.length, 'checked day')}`, month.share, '', `${month.of} conversations`)}
${figure(`Rules held, ${shortDay(last.day)}`, rules.length - wrong.length - unsure, `of ${rules.length}`, [wrong.length > 0 && `${wrong.length === 1 && wrong[0]!.name.length <= 40 ? wrong[0]!.name : number(wrong.length)} broke`, within > 0 && `${within} held within ${within === 1 ? 'its' : 'their'} limit`, unsure > 0 && `${unsure} could not be checked`].filter(Boolean).join(', ') || (countOf(last).of < totalOf(last) ? 'All that were checked' : 'All of them'))}
${figure('Today', number(now ? totalOf(now) : 0), 'so far', !now?.reports.length ? 'Not checked yet' : countOf(now).of < totalOf(now) ? `${number(countOf(now).of)} checked, ${number(totalOf(now) - countOf(now).of)} not yet` : 'Checked')}</dl>`;
}

export function dashboardPage(place: Place, project: Project, all: string[], found: Day[], filter: Filter & { show?: string }): string {
  const days = new Map(found.map((day) => [day.day, day]));
  const lines = found.flatMap((day) => [...(day.lines ?? [])].reverse());
  const hasAgents = new Set(lines.map(({ agent }) => agent)).size > 1;
  const waiting = found.some((day) => day.lines === undefined);
  const last = found.find(({ reports }) => reports.length > 0);
  const broken = brokenOf(found);
  const mine = broken.filter((talk) => fits(talk, filter));
  const isFiltered = mine.length < broken.length;
  const most = mostOf(filter.show, MOST_BROKEN);
  const shown = mine.slice(0, most);
  const firstOne = mine[firstNew(filter.show, MOST_BROKEN)];

  const ofLast = last && { ...countOf(last), when: shortDay(last.day), unsure: unsureIn(last) };
  const title = !ofLast ? `${plural(lines.length, 'conversation')}, not checked yet`
    : ofLast.broke > 0 ? html`<span class="wrong">${capital(sayCount(ofLast))} of ${number(ofLast.of)}</span> conversations broke a rule on ${ofLast.when}`
    : ofLast.unsure === 0 ? `Every rule held ${ofLast.of < totalOf(last!) ? `in the ${number(ofLast.of)} checked ` : ''}on ${ofLast.when}` : `${plural(ofLast.unsure, 'rule')} could not be checked on ${ofLast.when}`;

  const groups = [...Map.groupBy(shown, ({ day }) => day)].map(([day, talks]) => html`<div class="group"><h3><a href="${linkTo(project, day)}">${shortDay(day)}</a>${sayCount(countOf(days.get(day)!, filter))} of ${number(countOf(days.get(day)!).of)}</h3><ul class="talks">${talks.map((talk) => row(project, talk, talk.broke, filter, { agent: hasAgents, isFirst: talk === firstOne }))}</ul></div>`);
  const ofAll = { broke: sum(found, (day) => countOf(day, filter).broke), isLeast: found.some((day) => countOf(day, filter).isLeast) };

  const month = html`<section class="part" aria-labelledby="month"><h2 class="sr" id="month">The last ${all.length} days</h2>${board(project, all, days, last !== undefined)}</section>`;
  return page('board', project.name, place, main(html`<div class="head"><h1>${title}</h1>${last && html`<p class="soft">Checked ${ago(last.reports[0]!.checkedAt)}</p>`}</div>
${waiting && html`<p class="soft">${reload}</p>`}
${last ? figures(found, last, all.at(-1)!) : html`<p style="margin-top:.75rem">The rules are in your repository, and run on your machine or in your CI.</p><p><a class="button" href="${home(project)}/connect#rules">Write the first rules</a></p>`}
${last && month}
${last || broken.length > 0
    ? html`<section class="part" id="broken"><div class="head"><h2>What broke last</h2></div>
${byRule(broken, last, filter, hasAgents, (one) => linkToBroken(project, one))}
${listed(mine.length, ofAll)}
${groups.length > 0 ? groups : html`<p class="soft">${isFiltered ? 'No conversation broke that rule' : 'No conversation broke a rule'} in the last ${all.length} days.</p>`}
${moreOf(shown.length, most === MOST_BROKEN ? 0 : most, mine.length, (show) => `${home(project)}${queryOf({ agent: filter.agent, rule: filter.rule, show })}${show === 'all' ? '#broken' : ''}`)}</section>`
    : lines.length > 0 && html`<section class="part"><div class="head"><h2>The latest</h2></div><ul class="talks long">${lines.slice(0, MOST_LATEST).map((line) => row(project, line, [], {}, { agent: hasAgents, facts: true }))}</ul></section>`}
${!last && month}`));
}

export function dayPage(place: Place, project: Project, day: Day, near: { before?: string; after?: string }, filter: Filter & { show?: string }, isOwner: boolean): string {
  const broke = brokenIn(day);
  const broken = brokenOf([day]);
  const mine = (day.lines ?? []).filter(({ agent }) => filter.agent === undefined || agent === filter.agent);
  const wrong = broken.filter((talk) => fits(talk, filter));
  // With a rule, only what broke it. What broke is never left out. The rest is in the order it happened.
  const others = filter.rule === undefined ? mine.filter(({ traceId }) => !broke.has(traceId)) : [];
  const [held, unchecked] = [others.filter(({ agent }) => isCheckedIn(day, agent)), others.filter(({ agent }) => !isCheckedIn(day, agent))];
  const most = mostOf(filter.show, MOST_LINES);
  const shown = wrong.slice(0, most);
  const rest = held.slice(0, Math.max(10, most - wrong.length));
  const notChecked = unchecked.slice(0, Math.max(10, most - wrong.length - held.length));
  const from = firstNew(filter.show, MOST_LINES);
  const firstOne = wrong[from] ?? held[Math.max(10, from - wrong.length)] ?? unchecked[Math.max(10, from - wrong.length - held.length)];
  const count = countOf(day, filter);
  const total = filter.agent === undefined ? totalOf(day) : mine.length + (day.left?.[filter.agent] ?? 0);
  const unlisted = count.broke - wrong.length;
  const late = lateIn(day, filter.agent);
  const more = moreOf(shown.length + rest.length + notChecked.length, most, wrong.length + others.length, (show) => linkTo(project, day.day, { agent: filter.agent, rule: filter.rule, show }));
  const hasAgents = new Set((day.lines ?? []).map(({ agent }) => agent)).size > 1;
  const notes = day.reports.flatMap(({ agent, rules }) => rules.filter(({ note }) => note !== '').map(({ name, note }) => `${agent}, ${name}: ${note}`));
  const [report] = day.reports;
  const turn = (to: string | undefined, name: string, rel: string) => (to ? html`<a class="button outline" rel="${rel}" href="${linkTo(project, to)}">${name}</a>` : html`<button class="outline" disabled>${name}</button>`);
  const list = (lines: Line[]) => html`<ul class="talks long">${lines.map((line) => row(project, line, broke.get(line.traceId) ?? [], filter, { agent: hasAgents, facts: true, isFirst: from > 0 && line.traceId === firstOne?.traceId }))}</ul>`;

  return page('plain', filter.rule ? `${filter.rule}, ${shortDay(day.day)}` : shortDay(day.day), place, main(html`<div class="head"><h1>${longDay(day.day)}</h1>${(near.before ?? near.after) && html`<nav class="pager" aria-label="Days">${turn(near.before, 'Day before', 'prev')}${turn(near.after, 'Day after', 'next')}</nav>`}</div>
${mine.length > 0 && html`<p class="facts-line"><span>${plural(total, 'conversation')}${filter.agent !== undefined && hasAgents && ` of ${filter.agent}`}</span>${report ? html`<span${wrong.length > 0 && html` class="wrong"`}>${capital(sayCount(count))} broke ${filter.rule ?? 'a rule'}${wrong.length > 0 && `, ${percent(count.broke, count.of)}`}</span>${total > count.of && html`<span>${number(total - count.of)} not checked</span>`}<span>Checked ${ago(report.checkedAt)}</span>` : html`<span>Not checked. To do it now: <code>npx wrongturn check --day ${day.day} --report</code></span>`}</p>`}
${[...day.warnings, ...notes].map(problem)}
<div style="margin-top:1.25rem">${byRule(broken, day, filter, hasAgents, (one) => linkTo(project, day.day, one)) || (filter.rule !== undefined || filter.agent !== undefined) && html`<ul class="chips"><li><a href="${linkTo(project, day.day)}" aria-label="Show all, not only ${filter.rule ?? filter.agent}">${filter.rule ?? filter.agent} <span aria-hidden="true">×</span></a></li></ul>`}</div>
${wrong.length > 0 && html`<section><h2 class="sr">Broke a rule</h2>${listed(wrong.length, count)}${list(shown)}${shown.length < wrong.length && more}</section>`}
${rest.length > 0 && html`<section class="${wrong.length > 0 && 'part'}"><div class="head"><h2>${unlisted > 0 || late > 0 || count.isLeast ? 'Not listed as broken' : 'No broken rule found'} <span class="soft n">${number(held.length)}</span></h2></div>${unlisted > 0 && html`<p class="soft">${count.isLeast ? 'At least ' : ''}${number(unlisted)} more of this day broke a rule, and are not listed here.</p>`}${unlisted === 0 && count.isLeast && html`<p class="soft">More may have broken a rule. A check lists at most 500 of each rule.</p>`}${late > 0 && html`<p class="soft">${number(late)} came after the check. Another check of this day would include ${late === 1 ? 'it' : 'them'}.</p>`}${list(rest)}</section>`}
${notChecked.length > 0 && html`<section class="${wrong.length + held.length > 0 && 'part'}"><div class="head"><h2>${report ? 'Not checked' : 'Conversations'} <span class="soft n">${number(unchecked.length)}</span></h2></div>${list(notChecked)}</section>`}
${total > mine.length && html`<p class="soft">${number(mine.length)} of ${number(total)} are listed.</p>`}
${wrong.length + others.length === 0 && html`<p class="soft">${!day.lines ? reload : filter.rule !== undefined && total > 0 ? 'None broke this rule.' : 'No conversations.'}</p>`}
${shown.length === wrong.length && more}
${isOwner && day.lines && day.lines.length > 0 && html`<p style="margin-top:2.5rem">${sure({ id: 'delete-day', name: 'Delete this day', side: 'left', text: `This deletes every conversation of ${shortDay(day.day)}, and what the checks found in them. It cannot be undone.`, action: `${home(project)}/day/${day.day}/delete`, does: 'Delete for good' })}</p>`}`));
}
