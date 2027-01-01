/** The project at a glance, and the list of one day. */
import type { Project } from '../store.js';
import type { Day, Line, RuleReport } from '../traces.js';
import { ago, home, html, type Html, main, page, type Place, plural, problem, sure } from './html.js';

/** Before someone asks for all of them. */
const MOST_BROKEN = 8;
const MOST_LINES = 100;

export const shortDay = (day: string) => new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const longDay = (day: string) => new Date(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const percent = (share: number) => `${Math.floor(share * 1000) / 10}%`;

/** A shape or a word says the same as the color. */
const STYLE = `
section.part { margin: 2.25rem 0 0; }
.bars { display: grid; grid-template-columns: repeat(30, minmax(0, 1fr)); gap: clamp(2px, .5vw, 8px); height: 8rem; margin: 1.5rem 0 1.75rem; border: solid var(--line); border-width: 1px 0; position: relative; }
.bars > .most { position: absolute; top: -1.5rem; right: 0; }
.bars > div { position: relative; min-width: 0; }
.bars a { display: flex; flex-direction: column; justify-content: end; gap: 2px; height: 100%; }
.bars a:hover { background: var(--raised); }
.bars i { display: block; border-radius: 2px; }
.bars .bad { min-height: 3px; }
.bars span { color: var(--soft); font-size: .8125rem; white-space: nowrap; }
.bars div > span { position: absolute; top: calc(100% + .25rem); left: 50%; transform: translateX(-50%); }
.bars div:last-of-type > span { left: auto; right: 0; transform: none; }
.key { display: flex; flex-wrap: wrap; gap: .25rem 1.25rem; color: var(--soft); font-size: .875rem; margin: .75rem 0 0; max-width: none; }
.key span { display: inline-flex; gap: .4rem; align-items: center; }
.key i { width: .7rem; height: .7rem; border-radius: 2px; flex: none; }
.rules th, .rules td { vertical-align: middle; padding-block: .45rem; }
.rules tbody th { color: var(--ink); font-size: 1rem; font-weight: 400; overflow-wrap: anywhere; }
.rules .agent th { font-weight: 600; padding-top: 1.5rem; }
.strip { display: grid; grid-template-columns: repeat(30, minmax(0, 1fr)); gap: 2px; min-width: 15rem; }
.strip > * { height: 1.5rem; border-radius: 2px; }
.ok { background: light-dark(#cfc8bd, #4a443d); } .bad { background: var(--wrong); } .none { background: var(--raised); }
.quiet { border: 1px solid light-dark(#cfc8bd, #4a443d); }
.strip a:hover { outline: 2px solid var(--ink); outline-offset: 1px; }
.now { white-space: nowrap; }
/* The link fills its cell, which takes all the width that is left. */
.list { --pad: .6rem; }
.list td { vertical-align: baseline; }
.list td.any { padding: 0; width: 100%; }
.list a.title { display: block; padding: var(--pad) 1.25rem var(--pad) 0; text-decoration: none; }
.list a.title b { font-weight: 400; text-decoration: underline; text-decoration-color: var(--field); }
.list tr:has(a.title:hover) { background: var(--raised); } .list a.title:hover b { text-decoration-color: currentColor; }
.list .num, .list th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.why { display: block; font-size: .875rem; color: var(--soft); overflow-wrap: anywhere; max-width: 100ch; }
.meta { display: none; }
.more { margin: .9rem 0 0; }
.by-day { max-width: 40rem; }
.filter { display: inline-flex; gap: .6rem; align-items: baseline; border: 1px solid var(--field); border-radius: 4px; padding: .15rem .6rem; margin: 0 0 1rem; }
@media (max-width: 44rem), (pointer: coarse) {
  /* A day is narrow, so its square is taller, and the gap beside it counts too. */
  .strip > * { height: 2.25rem; } .strip a, .bars a { position: relative; } .strip a::after, .bars a::after { content: ''; position: absolute; inset: 0 -1px; }
  .now a, .more > a, .by-day a { display: inline-block; padding: .6rem 0; } .now a { margin: -.6rem 0; } .by-day td { vertical-align: middle; padding-block: .1rem; }
  .list { --pad: .75rem; }
}
@media (max-width: 44rem) {
  .list.by-day th.num { white-space: normal; vertical-align: bottom; }
  .meta { display: block; font-size: .875rem; color: var(--soft); }
  .filter { display: flex; width: fit-content; max-width: 100%; overflow-wrap: anywhere; } .filter a { flex: none; }
  /* The days go below the rule, so that the newest are on the screen. */
  .rules thead { display: none; } .rules tr { display: grid; grid-template-columns: 1fr auto; column-gap: 1rem; border-bottom: 1px solid var(--line); padding: .3rem 0 .6rem; }
  .rules th, .rules td { border: 0; padding: .3rem 0; } .rules td:last-child { grid-column: 1 / -1; } .rules .now { white-space: normal; text-align: right; max-width: 11rem; }
  .rules .agent th { padding-top: .9rem; } .strip { min-width: 0; }
}
`;

interface Broke {
  rule: string;
  reason: string;
}

/** What broke in each conversation of a day, by trace. */
function brokenIn({ lines = [], reports }: Pick<Day, 'lines' | 'reports'>): Map<string, Broke[]> {
  const found = new Map<string, Broke[]>();
  const add = (id: string, one: Broke) => found.set(id, [...(found.get(id) ?? []), one]);
  for (const { rules } of reports) for (const { name, broken } of rules) for (const { traceId, reason } of broken) add(traceId, { rule: name, reason });
  // Known without a check.
  for (const { traceId, failed } of lines) if (failed && !found.has(traceId)) add(traceId, { rule: 'Ran without an error', reason: 'It ended in an error' });
  return found;
}

const linkTo = (project: Project, day: string, filter: { agent?: string; rule?: string; all?: string } = {}) => {
  const query = new URLSearchParams(Object.entries(filter).filter((one): one is [string, string] => one[1] !== undefined)).toString();
  return `${home(project)}/day/${day}${query && `?${query}`}`;
};

/** A round number at or above the highest. */
function ceiling(most: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, most)));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((step) => step * power).find((step) => step >= most && Number.isInteger(step))!;
}

function chart(project: Project, all: string[], days: Map<string, Day>): Html {
  const counts = all.map((day) => {
    const found = days.get(day);
    const total = found?.lines?.length ?? 0;
    return { day, total, broke: found ? Math.min(total, brokenIn(found).size) : 0, isChecked: (found?.reports.length ?? 0) > 0 };
  });
  const top = ceiling(Math.max(4, ...counts.map(({ total }) => total)));
  const bar = (kind: 'ok' | 'bad', count: number) => count > 0 && html`<i class="${kind}" style="height:${(count / top) * 100}%"></i>`;
  return html`<div class="bars"><span class="most">${top}</span>${counts.map(({ day, total, broke, isChecked }, index) => {
    const said = `${shortDay(day)}: ${plural(total, 'conversation')}, ${broke > 0 ? `${broke} broke a rule` : isChecked ? 'every rule held' : 'not checked'}`;
    return html`<div>${total > 0 && html`<a href="${linkTo(project, day)}" title="${said}" aria-label="${said}">${bar('ok', total - broke)}${bar('bad', broke)}</a>`}${index % 7 === (all.length - 1) % 7 && html`<span>${shortDay(day)}</span>`}</div>`;
  })}</div>
<p class="key"><span><i class="ok"></i>Conversations</span><span><i class="bad"></i>Broke a rule</span></p>`;
}

const sayRule = ({ held, applied, broke, atLeast, note }: RuleReport) =>
  applied === 0 ? (held ? 'did not come up' : note || 'could not be checked') : broke === 0 && held ? `held in ${applied}` : atLeast === undefined ? `broken in ${broke} of ${applied}` : `held in ${percent((applied - broke) / applied)}, needs ${percent(atLeast)}`;

/** A row for each rule, a cell for each day. */
function ruleTable(project: Project, all: string[], days: Map<string, Day>): Html {
  const agents = new Map<string, Map<string, Map<string, RuleReport>>>();
  for (const [day, { reports }] of days) for (const { agent, rules } of reports) for (const rule of rules) {
    const ofAgent = agents.get(agent) ?? agents.set(agent, new Map()).get(agent)!;
    (ofAgent.get(rule.name) ?? ofAgent.set(rule.name, new Map()).get(rule.name)!).set(day, rule);
  }
  const sections = [...agents].sort(([a], [b]) => a.localeCompare(b)).map(([agent, rules]) => {
    const latest = all.findLast((day) => days.get(day)?.reports.some((report) => report.agent === agent))!;
    // A rule that was taken out of the file is history, and only its days show it.
    const now = [...rules].filter(([, byDay]) => byDay.has(latest));
    return html`${agents.size > 1 && html`<tr class="agent"><th colspan="3" scope="colgroup">${agent}</th></tr>`}${now.map(([name, byDay]) => {
      const last = byDay.get(latest)!;
      return html`<tr><th scope="row">${name}${last.kind === 'judge' && html` <span class="soft small">judge</span>`}</th>
<td class="now ${last.held ? 'soft' : 'wrong'}"><a href="${linkTo(project, latest, last.broke > 0 ? { agent, rule: name } : { agent })}">${last.held ? '✓' : '✗'} ${sayRule(last)}</a></td>
<td><div class="strip">${all.map((day) => {
        const rule = byDay.get(day);
        if (!rule) return html`<span class="none" title="${shortDay(day)}: not checked"></span>`;
        return html`<a class="${!rule.held ? 'bad' : rule.applied === 0 ? 'quiet' : 'ok'}" href="${linkTo(project, day, rule.broke > 0 ? { agent, rule: name } : { agent })}" title="${shortDay(day)}: ${sayRule(rule)}" aria-label="${shortDay(day)}: ${sayRule(rule)}"></a>`;
      })}</div></td></tr>`;
    })}`;
  });
  return html`<div class="scroll"><table class="rules"><thead><tr><th>Rule</th><th>Last check</th><th>${shortDay(all[0]!)} to ${shortDay(all.at(-1)!)}</th></tr></thead><tbody>${sections}</tbody></table></div>
<p class="key"><span><i class="ok"></i>Held</span><span><i class="bad"></i>Broke</span><span><i class="quiet"></i>Did not come up</span><span><i class="none"></i>Not checked</span></p>`;
}

/** `about` is what the columns say that a small screen has no room for. */
const row = (project: Project, line: Line, broke: Broke[], about: string, more: Html) => html`<tr>
<td class="any"><a class="title" href="${home(project)}/c/${line.traceId}"><b>${line.title}</b>${broke.map(({ rule, reason }) => html`<span class="why"><span class="wrong">✗ ${rule}.</span> ${reason.slice(0, 240)}</span>`)}${about && html`<span class="meta">${about}</span>`}</a></td>${more}</tr>`;

const list = (heads: Html, rows: Html[]) => html`<div class="scroll"><table class="list"><thead><tr><th>Conversation</th>${heads}</tr></thead><tbody>${rows}</tbody></table></div>`;

const reload = 'Some conversations are still being read. Reload the page in a moment.';

export function dashboardPage(place: Place, project: Project, all: string[], found: Day[], showAll: boolean): string {
  const days = new Map(found.map((day) => [day.day, day]));
  const lines = found.flatMap((day) => day.lines ?? []);
  const broken = found.flatMap((day) => {
    const broke = brokenIn(day);
    return (day.lines ?? []).filter(({ traceId }) => broke.has(traceId)).map((line) => ({ day: day.day, line, broke: broke.get(line.traceId)! })).reverse();
  });
  const checkedAt = found.find(({ reports }) => reports.length > 0)?.reports[0]!.checkedAt;
  const hasAgent = new Set(lines.map(({ agent }) => agent)).size > 1;
  const waiting = found.some((day) => day.lines === undefined);
  const count = plural(lines.length, 'conversation');
  const shown = showAll ? broken : broken.slice(0, MOST_BROKEN);

  return page('plain', project.name, { ...place, style: STYLE }, main(html`<h1>${
    waiting && broken.length === 0 || lines.length === 0 ? count
    : broken.length > 0 || checkedAt ? html`<span${broken.length > 0 && html` class="wrong"`}>${broken.length.toLocaleString('en')}</span> of ${count} broke a rule`
    : `${count}, not checked yet`}</h1>
<p class="soft">The last ${all.length} days.${checkedAt && html` Checked ${ago(checkedAt)}.`}${waiting && ` ${reload}`}</p>
<section class="part"><h2>Rules</h2>${checkedAt ? ruleTable(project, all, days) : html`<p>They are in your repository, and run on your machine or in your CI.</p><p><a class="button" href="${home(project)}/connect#rules">Write the first rules</a></p>`}</section>
${(broken.length > 0 || (checkedAt && !waiting)) && html`<section class="part" id="broken"><h2>What broke last</h2>${
    broken.length > 0
      ? list(html`${hasAgent && html`<th class="wide">Agent</th>`}<th>Day</th>`, shown.map(({ day, line, broke }) => row(project, line, broke, hasAgent ? line.agent : '', html`${hasAgent && html`<td class="wide nowrap">${line.agent}</td>`}<td class="nowrap">${shortDay(day)}</td>`)))
      : html`<p class="soft">No conversation broke a rule in the last ${all.length} days.</p>`}
${shown.length < broken.length && html`<p class="more"><a href="${home(project)}?broken=all#broken">Show all ${broken.length}</a></p>`}</section>`}
<section class="part"><h2>Days</h2>${chart(project, all, days)}
<details class="more"><summary>Show as a table</summary><div class="scroll"><table class="list by-day"><thead><tr><th>Day</th><th class="num">Conversations</th><th class="num">Broke a rule</th><th>Checked</th></tr></thead><tbody>
${found.map((day) => html`<tr><td class="nowrap"><a href="${linkTo(project, day.day)}">${shortDay(day.day)}</a></td><td class="num">${day.lines?.length ?? '…'}</td><td class="num">${brokenIn(day).size}</td><td>${day.reports[0] ? ago(day.reports[0].checkedAt) : html`<span class="soft">no</span>`}</td></tr>`)}
</tbody></table></div></details></section>`));
}

export function dayPage(place: Place, project: Project, day: Day, filter: { agent?: string; rule?: string; all?: string }, isOwner: boolean): string {
  const broke = brokenIn(day);
  const mine = (day.lines ?? []).filter(({ agent }) => filter.agent === undefined || agent === filter.agent);
  const found = mine.filter(({ traceId }) => filter.rule === undefined || broke.get(traceId)?.some(({ rule }) => rule === filter.rule));
  // What broke comes first, and is never left out. The rest is in the order it happened.
  const sorted = [...found].sort((a, b) => Number(broke.has(b.traceId)) - Number(broke.has(a.traceId)));
  const shown = filter.all ? sorted : sorted.slice(0, Math.max(MOST_LINES, sorted.filter(({ traceId }) => broke.has(traceId)).length));
  const hasAgent = filter.agent === undefined && new Set(found.map(({ agent }) => agent)).size > 1;
  const notes = day.reports.flatMap(({ agent, rules }) => rules.filter(({ note }) => note !== '').map(({ name, note }) => `${agent}, ${name}: ${note}`));
  const what = [filter.agent, filter.rule].filter(Boolean).join(': ');
  return page('plain', shortDay(day.day), { ...place, style: STYLE }, main(html`<h1>${longDay(day.day)}</h1>
${mine.length > 0 && html`<p>${plural(mine.length, 'conversation')}, ${mine.filter(({ traceId }) => broke.has(traceId)).length} broke a rule. ${day.reports[0] ? html`<span class="soft">Checked ${ago(day.reports[0].checkedAt)}.</span>` : html`<span class="soft">Not checked. To do it now: <code>npx wrongturn check --day ${day.day} --report</code></span>`}</p>`}
${[...day.warnings, ...notes].map(problem)}
${what && html`<p class="filter">${what} <a href="${linkTo(project, day.day)}">Show all</a></p>`}
${shown.length > 0
    ? list(html`${hasAgent && html`<th class="wide">Agent</th>`}<th class="num wide">Messages</th><th class="num wide">Tool calls</th><th class="num wide">Time</th>`, shown.map((line) => row(project, line, broke.get(line.traceId) ?? [], [hasAgent && line.agent, plural(line.messages, 'message'), plural(line.calls, 'tool call'), duration(line.ms)].filter(Boolean).join(' · '), html`${hasAgent && html`<td class="wide nowrap">${line.agent}</td>`}<td class="num wide">${line.messages}</td><td class="num wide">${line.calls}</td><td class="num wide">${duration(line.ms)}</td>`)))
    : html`<p class="soft">${day.lines ? 'No conversations.' : reload}</p>`}
${shown.length < sorted.length && html`<p class="more"><a href="${linkTo(project, day.day, { agent: filter.agent, rule: filter.rule, all: '1' })}">Show all ${sorted.length.toLocaleString('en')}</a></p>`}
${isOwner && day.lines && day.lines.length > 0 && html`<p style="margin-top:2.5rem">${sure({ id: 'delete-day', name: 'Delete this day', kind: 'danger', text: `This deletes every conversation of ${shortDay(day.day)}, and what the checks found in them. It cannot be undone.`, action: `${home(project)}/day/${day.day}/delete`, does: 'Delete for good' })}</p>`}`));
}
