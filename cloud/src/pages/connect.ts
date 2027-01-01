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

export function connectPage(place: Place, project: Project, { publicUrl, keys, isEmpty }: { publicUrl: string; keys: NewKeys; isEmpty: boolean }): string {
  const about = html`<p class="soft">${isEmpty && 'Nothing has arrived yet. '}${keys.send || keys.check ? 'Your keys are in the code below. Copy them now, as they are not shown again.' : html`Keys are only shown when they are new. <a href="${home(project)}/settings#keys">Create a key</a>`}</p>`;
  const env = `OTEL_EXPORTER_OTLP_ENDPOINT=${publicUrl}
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20${keys.send ?? 'YOUR_KEY_TO_SEND_TRACES'}
OTEL_SERVICE_NAME=support`;
  return page('copy', `Connect ${project.name}`, { ...place, here: 'connect' }, main(html`<h1>Connect ${isEmpty ? 'your' : 'another'} agent</h1>
${about}
${set('send', '1. Send its traces', html`<p>Any agent that sends OpenTelemetry works. <a href="${SITE}/send/">What to add in Python and TypeScript</a>.</p>`, html`<p>Set these where your agent runs. <code>OTEL_SERVICE_NAME</code> is its name.</p>${copyable(env, 'variables')}<p>Then talk to it once, and <a href="${home(project)}">open the dashboard</a>.</p>`)}
${set('rules', '2. Write the rules', html`<p>What must be true in every conversation. <a href="${SITE}/rules/">Every rule there is</a>.</p>`, html`<p>Put this in <code>wrongturn.yaml</code> in your repository, with the names of your own tools.</p>${copyable(RULES, 'rules')}<p>Try it on today:</p>${copyable(`export WRONGTURN_API_KEY=${keys.check ?? 'YOUR_KEY_TO_RUN_CHECKS'}\nnpx wrongturn check --day today --report`, 'commands')}`)}
${set('nightly', '3. Check every night', html`<p>When a rule broke, it opens an issue that links to the conversations.</p>`, html`<p>Save the key to run checks as the secret <code>WRONGTURN_API_KEY</code> on GitHub, and commit this:</p>${copyable(WORKFLOW, 'workflow')}`)}`));
}
