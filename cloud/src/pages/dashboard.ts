/** The project at a glance, and the list of one day. */
import type { Project } from '../store.js';
import type { Day, Line, RuleReport } from '../traces.js';
import { ago, home, html, type Html, main, page, type Place, plural, problem } from './html.js';

const MOST_BROKEN = 12;

export const shortDay = (day: string) => new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const longDay = (day: string) => new Date(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const percent = (share: number) => `${Math.floor(share * 1000) / 10}%`;

/** Orange means wrong, here too, and everything else has no color. A shape says the same as the color. */
const STYLE = `
.figures { display: flex; flex-wrap: wrap; gap: 1rem 3.5rem; margin: 1.5rem 0 2.25rem; }
.figures dt { color: var(--soft); font-size: .875rem; }
.figures dd { margin: 0; font-size: 1.9rem; line-height: 1.2; letter-spacing: -.02em; }
.figures dd small { font-size: .875rem; letter-spacing: 0; color: var(--soft); }
section.part { margin: 0 0 3rem; }
.chart { display: block; width: 100%; height: auto; min-width: 42rem; }
.chart text { font: 12px Overpass, 'Helvetica Neue', Arial, sans-serif; fill: var(--soft); }
.chart .held { fill: light-dark(#b9b2a7, #5d564e); } .chart .broke { fill: var(--wrong); }
.chart a:hover .hit, .chart a:focus-visible .hit { fill: var(--ink); fill-opacity: .07; } .chart .hit { fill: transparent; }
.key { display: flex; flex-wrap: wrap; gap: .25rem 1.25rem; color: var(--soft); font-size: .875rem; margin: .75rem 0 0; }
.key span { display: inline-flex; gap: .4rem; align-items: center; }
.key i { width: .7rem; height: .7rem; border-radius: 2px; flex: none; }
.rules { width: 100%; } .rules th, .rules td { vertical-align: middle; padding: .45rem 1rem .45rem 0; }
.rules tbody th { color: var(--ink); font-size: 1rem; font-weight: 400; min-width: 13rem; overflow-wrap: anywhere; }
.rules .agent th { font-weight: 600; padding-top: 1.5rem; }
.strip { display: grid; grid-template-columns: repeat(30, minmax(6px, 1fr)); gap: 2px; min-width: 15rem; }
.strip > * { height: 1.5rem; border-radius: 2px; }
.ok { background: light-dark(#cfc8bd, #4a443d); } .bad { background: var(--wrong); } .none { background: var(--raised); }
.quiet { border: 1px solid light-dark(#cfc8bd, #4a443d); }
.strip a:hover { outline: 2px solid var(--ink); outline-offset: 1px; }
.now { white-space: nowrap; }
.list td { vertical-align: baseline; } .list a.title { text-decoration: none; } .list a.title:hover { text-decoration: underline; }
.list .num, .list th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.why { display: block; font-size: .875rem; color: var(--soft); overflow-wrap: anywhere; max-width: 100ch; }
.filter { display: inline-flex; gap: .6rem; align-items: baseline; border: 1px solid var(--field); border-radius: 4px; padding: .15rem .6rem; margin: 0 0 1rem; }
@media (max-width: 44rem) { .rules .strip { min-width: 12rem; gap: 1px; } .wide { display: none; } }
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

const linkTo = (project: Project, day: string, filter: { agent?: string; rule?: string } = {}) => {
  const query = new URLSearchParams(Object.entries(filter).filter((one): one is [string, string] => one[1] !== undefined)).toString();
  return `${home(project)}/day/${day}${query && `?${query}`}`;
};

/** A round number at or above the highest. */
function ceiling(most: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, most)));
  return [1, 2, 5, 10].map((step) => step * power).find((step) => step >= most)!;
}

function chart(project: Project, all: string[], days: Map<string, Day>): Html {
  const [width, height, left, bottom] = [960, 190, 36, 22];
  const counts = all.map((day) => {
    const found = days.get(day);
    const total = found?.lines?.length ?? 0;
    return { day, total, broke: found ? Math.min(total, brokenIn(found).size) : 0, isChecked: (found?.reports.length ?? 0) > 0 };
  });
  const top = Math.max(4, ceiling(Math.max(...counts.map(({ total }) => total))));
  const slot = (width - left) / all.length;
  const bar = Math.min(22, slot - 4);
  const y = (count: number) => (height - bottom - 8) * (1 - count / top) + 8;
  const ground = y(0);
  return html`<div class="scroll"><svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Conversations on each of the last ${all.length} days. The numbers are in the table of days below.">
${[0, top / 2, top].map((count) => html`<line x1="${left}" x2="${width}" y1="${y(count)}" y2="${y(count)}" stroke="var(--line)"/><text x="${left - 8}" y="${y(count) + 4}" text-anchor="end">${count}</text>`)}
${counts.map(({ day, total, broke, isChecked }, index) => {
    const x = left + index * slot + (slot - bar) / 2;
    const label = index % 7 === (all.length - 1) % 7 && html`<text x="${x + bar / 2}" y="${height - 4}" text-anchor="${index === all.length - 1 ? 'end' : 'middle'}"${index === all.length - 1 && html` dx="${bar / 2}"`}>${shortDay(day)}</text>`;
    if (total === 0) return label;
    const held = total - broke;
    // Apart from each other by the color of the page.
    const gap = broke > 0 && held > 0 ? 2 : 0;
    return html`<a href="${linkTo(project, day)}"><title>${shortDay(day)}: ${plural(total, 'conversation')}, ${broke > 0 ? `${broke} broke a rule` : isChecked ? 'every rule held' : 'not checked'}</title>
<rect class="hit" x="${left + index * slot}" y="8" width="${slot}" height="${ground - 8}"/>
${held > 0 && html`<rect class="held" x="${x}" y="${y(total)}" width="${bar}" height="${y(broke) - y(total) - gap}" rx="2"/>`}
${broke > 0 && html`<rect class="broke" x="${x}" y="${y(broke)}" width="${bar}" height="${ground - y(broke)}" rx="2"/>`}</a>${label}`;
  })}
</svg></div>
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
    return html`<tr class="agent"><th colspan="3" scope="colgroup">${agent}</th></tr>${now.map(([name, byDay]) => {
      const last = byDay.get(latest)!;
      return html`<tr><th scope="row">${name}${last.kind === 'judge' && html` <span class="label">judge</span>`}</th>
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

const row = (project: Project, line: Line, broke: Broke[], { day, hasAgent }: { day?: string; hasAgent: boolean }) => html`<tr>
<td class="any"><a class="title" href="${home(project)}/c/${line.traceId}">${line.title}</a>${broke.map(({ rule, reason }) => html`<span class="why"><span class="wrong">✗ ${rule}.</span> ${reason.slice(0, 240)}</span>`)}</td>
${hasAgent && html`<td class="wide">${line.agent}</td>`}${day && html`<td class="nowrap">${shortDay(day)}</td>`}
<td class="num wide">${line.messages}</td><td class="num wide">${line.calls}</td><td class="num wide">${duration(line.ms)}</td></tr>`;

const list = (rows: Html[], { hasDay, hasAgent }: { hasDay: boolean; hasAgent: boolean }) => html`<div class="scroll"><table class="list"><thead><tr><th>Conversation</th>${hasAgent && html`<th class="wide">Agent</th>`}${hasDay && html`<th>Day</th>`}<th class="num wide">Messages</th><th class="num wide">Tool calls</th><th class="num wide">Time</th></tr></thead><tbody>${rows}</tbody></table></div>`;

export function dashboardPage(place: Place, project: Project, all: string[], found: Day[]): string {
  const days = new Map(found.map((day) => [day.day, day]));
  const lines = found.flatMap((day) => (day.lines ?? []).map((line) => ({ day: day.day, line })));
  const broken = found.flatMap((day) => {
    const broke = brokenIn(day);
    return (day.lines ?? []).filter(({ traceId }) => broke.has(traceId)).map((line) => ({ day: day.day, line, broke: broke.get(line.traceId)! })).reverse();
  });
  const checked = found.find(({ reports }) => reports.length > 0);
  const latest = checked?.reports.flatMap(({ rules }) => rules) ?? [];
  const held = latest.filter((rule) => rule.held).length;
  const hasAgent = new Set(lines.map(({ line }) => line.agent)).size > 1;
  const waiting = found.some((day) => day.lines === undefined);

  return page('plain', project.name, { ...place, style: STYLE }, main(html`<h1>${project.name}</h1>
${waiting && html`<p class="soft">Some days are still being put together. Reload the page in a moment.</p>`}
<dl class="figures">
<div><dt>Conversations, ${all.length} days</dt><dd>${lines.length.toLocaleString('en')}</dd></div>
<div><dt>Broke a rule</dt><dd${broken.length > 0 && html` class="wrong"`}>${broken.length.toLocaleString('en')}${lines.length > 0 && html` <small>${percent(broken.length / lines.length)}</small>`}</dd></div>
${checked && html`<div><dt>Rules that held on ${shortDay(checked.day)}</dt><dd>${held} <small>of ${latest.length}, checked ${ago(checked.reports[0]!.checkedAt)}</small></dd></div>`}
</dl>
<section class="part" aria-label="Conversations by day">${chart(project, all, days)}</section>
<section class="part"><h2>Rules</h2>${checked ? ruleTable(project, all, days) : html`<p>No check yet. Rules are in your repository, and run on your machine or in your CI. <a href="${home(project)}/connect#rules">Write the first ones</a></p>`}</section>
<section class="part"><h2>What broke last</h2>${broken.length > 0 ? list(broken.slice(0, MOST_BROKEN).map(({ day, line, broke }) => row(project, line, broke, { day, hasAgent })), { hasDay: true, hasAgent }) : html`<p class="soft">${checked ? 'Nothing. Every rule held in every conversation that was checked.' : 'Nothing that is known. Rules will tell more.'}</p>`}</section>
<section class="part"><h2>Days</h2><div class="scroll"><table class="list" style="max-width:40rem"><thead><tr><th>Day</th><th class="num">Conversations</th><th class="num">Broke a rule</th><th>Checked</th></tr></thead><tbody>
${found.map((day) => html`<tr><td><a href="${linkTo(project, day.day)}">${shortDay(day.day)}</a></td><td class="num">${day.lines?.length ?? '…'}</td><td class="num">${brokenIn(day).size}</td><td>${day.reports[0] ? ago(day.reports[0].checkedAt) : html`<span class="soft">no</span>`}</td></tr>`)}
</tbody></table></div></section>`));
}

export function dayPage(place: Place, project: Project, day: Day, filter: { agent?: string; rule?: string }): string {
  const broke = brokenIn(day);
  const mine = (day.lines ?? []).filter(({ agent }) => filter.agent === undefined || agent === filter.agent);
  const shown = mine.filter(({ traceId }) => filter.rule === undefined || broke.get(traceId)?.some(({ rule }) => rule === filter.rule));
  // What broke comes first. The rest is in the order it happened.
  const sorted = [...shown].sort((a, b) => Number(broke.has(b.traceId)) - Number(broke.has(a.traceId)));
  const hasAgent = filter.agent === undefined && new Set(shown.map(({ agent }) => agent)).size > 1;
  const notes = day.reports.flatMap(({ agent, rules }) => rules.filter(({ note }) => note !== '').map(({ name, note }) => `${agent}, ${name}: ${note}`));
  const what = [filter.agent, filter.rule].filter(Boolean).join(': ');
  return page('plain', shortDay(day.day), { ...place, here: shortDay(day.day), style: STYLE }, main(html`<h1>${longDay(day.day)}</h1>
<p>${plural(mine.length, 'conversation')}, ${mine.filter(({ traceId }) => broke.has(traceId)).length} broke a rule. ${day.reports[0] ? html`<span class="soft">Checked ${ago(day.reports[0].checkedAt)}.</span>` : html`<span class="soft">Not checked. To do it now: <code>npx wrongturn check --day ${day.day} --report</code></span>`}</p>
${[...day.warnings, ...notes].map(problem)}
${what && html`<p class="filter">${what} <a href="${linkTo(project, day.day)}">Show all</a></p>`}
${shown.length > 0 ? list(sorted.map((line) => row(project, line, broke.get(line.traceId) ?? [], { hasAgent })), { hasDay: false, hasAgent }) : html`<p class="soft">${day.lines ? 'No conversation.' : 'This day is still being put together. Reload the page in a moment.'}</p>`}
${day.lines && day.lines.length > 0 && html`<details style="margin-top:3rem"><summary>Delete this day</summary><div><p>Every conversation of ${shortDay(day.day)}, and what was said about them. This cannot be undone. Only owners can.</p><form method="post" action="${home(project)}/day/${day.day}/delete"><button>Delete it for good</button></form></div></details>`}`));
}
