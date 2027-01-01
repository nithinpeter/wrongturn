/** The look and the letters. The style is in every page, which was faster than a file of its own. The fonts are files that a browser keeps for good. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = (name: string) => readFileSync(new URL(`files/${name}`, import.meta.url));
const FONTS = ['overpass.woff2', 'overpass-mono.woff2'];

export interface File {
  body: Buffer;
  type: string;
}
export const FILES = new Map<string, File>();

function put(name: string, body: Buffer, type: string): string {
  const [stem, end] = name.split('.');
  const path = `/files/${stem}-${createHash('sha256').update(body).digest('hex').slice(0, 10)}.${end}`;
  FILES.set(path, { body, type });
  return path;
}

const fonts = new Map(FONTS.map((name) => [name, put(name, read(name), 'font/woff2')]));
/** Without what only people who read the source need. */
const small = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*/g, '\n').replace(/\n+/g, '\n').trim();
/** The only style that a page may have, by its content. */
export const STYLE = small(`${read('style.css')}\n${read('board.css')}`).replace(/url\((overpass[\w-]*\.woff2)\)/g, (_, name: string) => `url(${fonts.get(name)})`);

/** Asked for before the style says that it is needed. The other one can wait. */
export const FONT_FILE = fonts.get('overpass.woff2')!;
