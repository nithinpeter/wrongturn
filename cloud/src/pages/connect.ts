/** How to get from nothing to a check every night. The same steps as in site/src/content/docs/quickstart.md. */
import type { Project } from '../store.js';
import { copyable, home, html, main, page, type Place, set, SITE } from './html.js';

/** Just made, and shown for a few minutes. */
export interface NewKeys {
  send?: string;
  check?: string;
}

const RULES = `rules:
  - finished
  - no_failed_calls
  - before: [read_policy, issue_refund]
  - max_calls: { issue_refund: 1 }
  - never_says: system prompt`;

const WORKFLOW = `# .github/workflows/wrongturn.yml
name: wrongturn
on:
  schedule:
    - cron: '30 3 * * *'
  workflow_dispatch:
permissions:
  contents: read
  issues: write
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: nithinpeter/wrongturn@v0
        with:
          api-key: \${{ secrets.WRONGTURN_API_KEY }}`;

export function connectPage(place: Place, project: Project, { publicUrl, keys, isEmpty, isChecked }: { publicUrl: string; keys: NewKeys; isEmpty: boolean; isChecked: boolean }): string {
  const about = html`<p class="soft">${keys.send || keys.check ? 'Your new keys are in the code below for 5 minutes, and are not shown again.' : html`Keys are only shown when they are new. <a href="${home(project)}/settings#keys">Create a key</a>`}</p>`;
  const env = `OTEL_EXPORTER_OTLP_ENDPOINT=${publicUrl}
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20${keys.send ?? 'YOUR_KEY_TO_SEND_TRACES'}
OTEL_SERVICE_NAME=support`;
  return page('connect', `Connect ${project.name}`, { ...place, here: 'connect' }, main(html`<h1>Connect ${isEmpty ? 'your' : 'another'} agent</h1>
${about}
${set('send', '1. Send its traces', html`<p>Any agent that sends OpenTelemetry works. <a href="${SITE}/send/">What to add in Python and TypeScript</a>.</p>`, html`<p>Set these where your agent runs. <code>OTEL_SERVICE_NAME</code> is its name.</p>${copyable(env, 'variables')}<p>Then talk to it once.</p>${isEmpty ? html`<p class="done waits" id="waits" role="status">Waiting for the first conversation</p><p class="soft small live">This page looks for it every few seconds.</p>` : html`<p class="done">Conversations have arrived</p><p><a class="button" href="${home(project)}">Open the dashboard</a></p>`}`)}
${set('rules', '2. Write the rules', html`<p>What must be true in every conversation. <a href="${SITE}/rules/">Every rule there is</a>.</p>`, html`<p>Put this in <code>wrongturn.yaml</code> in your repository, with the names of your own tools.</p>${copyable(RULES, 'rules')}<p>Try it on today:</p>${copyable(`export WRONGTURN_API_KEY=${keys.check ?? 'YOUR_KEY_TO_RUN_CHECKS'}\nnpx wrongturn check --day today --report`, 'commands')}${!isEmpty && (isChecked ? html`<p class="done">A check has reported</p>` : html`<p class="done waits">No check has reported yet</p>`)}`)}
${set('nightly', '3. Check every night', html`<p>When a rule broke, it opens an issue that links to the conversations.</p>`, html`<p>Save the key to run checks as the secret <code>WRONGTURN_API_KEY</code> on GitHub, and commit this:</p>${copyable(WORKFLOW, 'workflow')}<p>It checks the day before. To try it today, start it by hand with <code>day: today</code> under <code>api-key</code>.</p>`)}`));
}
