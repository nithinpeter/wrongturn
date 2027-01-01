import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://wrongturn.westringia.com',
  integrations: [
    starlight({
      title: 'wrongturn',
      description: 'Evals for your AI agent, as code. Rules over its real conversations, and a golden dataset.',
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/nithinpeter/wrongturn' },
        { icon: 'npm', label: 'npm', href: 'https://www.npmjs.com/package/wrongturn' },
      ],
      logo: { dark: './src/assets/logo-dark.svg', light: './src/assets/logo-light.svg', alt: 'wrongturn', replacesTitle: true },
      head: [
        { tag: 'meta', attrs: { property: 'og:image', content: 'https://wrongturn.westringia.com/og.png' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
      ],
      // No picture of a window around a command.
      expressiveCode: { defaultProps: { overridesByLang: { bash: { frame: 'none' } } } },
      customCss: ['@fontsource-variable/overpass', '@fontsource-variable/overpass-mono', './src/styles/theme.css'],
      sidebar: ['quickstart', 'send', 'rules', 'every-night', 'golden-dataset', 'your-own-tests', 'langfuse'],
    }),
  ],
});
