import { readFileSync } from 'node:fs';

import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

/** The order of the pages, shared with scripts/check-docs.mjs. */
const nav = JSON.parse(readFileSync(new URL('../docs/nav.json', import.meta.url), 'utf8'));

export default defineConfig({
  site: 'https://wrongturn.westringia.com',
  integrations: [
    starlight({
      title: 'wrongturn',
      description: 'Offline evals for LLM agents: run the harness you ship and score the path it took.',
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/nithinpeter/wrongturn' },
        { icon: 'npm', label: 'npm', href: 'https://www.npmjs.com/package/wrongturn' },
      ],
      customCss: ['./src/styles/theme.css'],
      sidebar: nav.map(({ group, pages }) => ({ label: group, items: pages })),
    }),
  ],
});
