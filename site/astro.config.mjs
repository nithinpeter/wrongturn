import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

/** Code in ink. Color means something here, so what is only grammar has none: names are strong, values are plain, comments are soft. */
const ink = (type) => {
  const [paper, ink, soft] = type === 'dark' ? ['#1a1714', '#f4efe7', '#aaa298'] : ['#f3f0ea', '#14110f', '#5f5850'];
  return {
    name: `wrongturn-${type}`,
    type,
    colors: { 'editor.background': paper, 'editor.foreground': ink, 'editorGroupHeader.tabsBackground': paper, 'tab.activeBackground': paper, 'tab.activeForeground': soft, 'tab.activeBorderTop': paper, 'titleBar.activeBackground': paper },
    settings: [
      { settings: { foreground: ink, background: paper } },
      { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: soft, fontStyle: '' } },
      { scope: ['punctuation', 'keyword.operator'], settings: { foreground: soft } },
      { scope: ['entity.name.tag.yaml', 'support.type.property-name', 'keyword', 'storage', 'entity.name.function'], settings: { foreground: ink, fontStyle: 'bold' } },
    ],
  };
};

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
      expressiveCode: { themes: [ink('dark'), ink('light')], styleOverrides: { borderRadius: '8px', frames: { shadowColor: 'transparent' } }, defaultProps: { overridesByLang: { bash: { frame: 'none' } } } },
      components: { Search: './src/components/Search.astro', SocialIcons: './src/components/SocialIcons.astro' },
      customCss: ['@fontsource-variable/overpass', '@fontsource-variable/overpass-mono', './src/styles/theme.css'],
      sidebar: ['quickstart', 'send', 'rules', 'every-night', 'golden-dataset', 'your-own-tests', 'langfuse'],
    }),
  ],
});
