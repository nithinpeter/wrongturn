/**
 * Paints the logo: node scripts/make-logo.mjs. Its output is committed.
 *
 * One word, painted several times. Every take follows a slightly different path
 * and leaves it, in orange, at a different letter: the same input, another run.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import sharp from 'sharp';

const root = resolve(import.meta.dirname, '..');
const INK = '#0c0a09';
const PAPER = '#e7e2da';
const ORANGE = '#fb7d32';

/** Strokes of each letter, in a box about 60 wide and 100 high. */
const LETTERS = {
  W: { width: 74, strokes: [[[-6, 6], [10, 100], [34, 34], [44, 98], [82, -12]]] },
  R: { width: 50, strokes: [[[16, 6], [4, 108]], [[-8, 22], [30, 0], [46, 18], [34, 42], [8, 54], [28, 74], [54, 106]]] },
  O: { width: 54, strokes: [[[36, 8], [12, 28], [2, 70], [16, 96], [38, 84], [52, 42], [42, 10], [24, 10]]] },
  N: { width: 58, strokes: [[[2, 106], [14, 6], [38, 96], [62, -8]]] },
  G: { width: 66, strokes: [[[54, 20], [40, 2], [14, 28], [2, 74], [16, 100], [40, 94], [54, 50], [26, 56]]] },
  T: { width: 50, strokes: [[[32, 8], [16, 112]], [[-12, 18], [72, -2]]] },
  U: { width: 56, strokes: [[[10, 6], [0, 66], [12, 96], [34, 84], [56, -2]]] },
};
const WORD = [...'WRONGTURN'];

/** Where a take leaves the word: the letter, the stroke whose end it continues, and the way it goes. */
const EXITS = {
  lastN: { letter: 8, stroke: 0, path: [[62, -8], [72, -44], [112, -40], [168, -52]] },
  firstW: { letter: 0, stroke: 0, path: [[82, -12], [94, -52], [140, -46], [206, -60]] },
  secondR: { letter: 7, stroke: 1, path: [[54, 106], [76, 136], [118, 130], [178, 122]] },
  crossT: { letter: 5, stroke: 1, path: [[72, -2], [100, -10], [112, -44], [170, -58]] },
  firstR: { letter: 1, stroke: 1, path: [[54, 106], [74, 138], [128, 130], [204, 124]] },
};

/** `dry` is how much of the brush runs out of paint, `rough` how ragged its edge is. */
const TAKES = [
  { seed: 7, exit: 'lastN', width: 15, slant: 0.34, rise: 0.1, wobble: 2.5, dry: 0.45, rough: 1.1 },
  { seed: 21, exit: 'crossT', width: 11, slant: 0.42, rise: 0.12, wobble: 5, dry: 0.2, rough: 0.7 },
  { seed: 34, exit: 'firstR', width: 19, slant: 0.24, rise: 0.06, wobble: 4, dry: 0.75, rough: 1.7 },
  { seed: 55, exit: 'firstW', width: 13, slant: 0.38, rise: 0.09, wobble: 5, dry: 0.9, rough: 1.3 },
  { seed: 89, exit: 'secondR', width: 17, slant: 0.3, rise: 0.11, wobble: 4, dry: 0.1, rough: 2.2 },
  { seed: 144, exit: 'lastN', width: 9, slant: 0.46, rise: 0.13, wobble: 6, dry: 0.35, rough: 0.8 },
];

function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Points about `step` apart along a tight curve through `points`: corners stay corners, but drawn by a hand. */
function curve(points, step = 8) {
  const at = (i) => points[Math.max(0, Math.min(points.length - 1, i))];
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const steps = Math.max(2, Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push([0, 1].map((axis) => {
        const m1 = (p2[axis] - p0[axis]) * 0.3;
        const m2 = (p3[axis] - p1[axis]) * 0.3;
        const t2 = t * t;
        const t3 = t2 * t;
        return (2 * t3 - 3 * t2 + 1) * p1[axis] + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * p2[axis] + (t3 - t2) * m2;
      }));
    }
  }
  out.push(points.at(-1));
  return out;
}

/** Whole numbers relative to the last point keep the file small, so the drawing is made `SCALE` times larger. */
const SCALE = 4;
function toPath(points) {
  const whole = points.map((point) => point.map((n) => Math.round(n * SCALE)));
  const moves = whole.slice(1).map(([x, y], i) => [x - whole[i][0], y - whole[i][1]].join(' '));
  return `M${whole[0].join(' ')}l${moves.join(' ')}`.replaceAll(' -', '-');
}

/** A flat brush: many bristles side by side. The outer ones land late, lift early and skip. */
function brush(points, take, random) {
  const line = curve(points);
  const bristles = Math.round(take.width * 0.95);
  const gap = take.width / bristles;
  const paths = [];

  for (let b = 0; b < bristles; b++) {
    const side = (b / (bristles - 1)) * 2 - 1;
    const edge = Math.abs(side);
    const from = Math.floor(random() * (1 + edge * 2));
    const to = line.length - Math.floor(random() * (1 + edge * 3 + take.dry * 4));
    // Runs dry somewhere in the second half, more likely on some bristles than others.
    const thirsty = random() < take.dry * 0.55;
    const dryFrom = line.length * (0.45 + random() * 0.45);
    const dryTo = dryFrom + line.length * (0.1 + random() * 0.35);

    let part = [];
    for (let i = from; i < to; i++) {
      if (thirsty && i > dryFrom && i < dryTo) {
        if (part.length > 1) paths.push(toPath(part));
        part = [];
        continue;
      }
      // A flat brush keeps its angle, so strokes across it are wide and strokes along it are thin.
      const [x, y] = line[i];
      const offset = side * take.width * 0.5;
      const rough = (random() - 0.5) * take.rough * (0.4 + edge);
      part.push([x + offset * 0.82 + rough, y + offset * 0.57 + rough]);
    }
    if (part.length > 1) paths.push(toPath(part));
  }
  return { d: paths.join(''), width: (gap * 1.55 * SCALE).toFixed(1) };
}

/** Paints `word` once. */
function paint(word, take, exit) {
  const random = randomFrom(take.seed);
  const jitter = () => (random() - 0.5) * 2 * take.wobble;
  const strokes = [];
  let bounds = [Infinity, Infinity, -Infinity, -Infinity];
  let left = 0;

  word.forEach((name, index) => {
    const letter = LETTERS[name];
    const size = index === 0 ? 1.18 : 0.94 + random() * 0.14;
    const drop = jitter() * 0.8;
    const place = ([x, y]) => {
      const flatX = left + x * size;
      const flatY = (y - 100) * size + drop;
      return [flatX - flatY * take.slant, flatY - flatX * take.rise];
    };
    const add = (points, color) => {
      const placed = points.map(place);
      strokes.push({ color, ...brush(placed, take, random) });
      for (const [x, y] of placed) {
        bounds = [Math.min(bounds[0], x), Math.min(bounds[1], y), Math.max(bounds[2], x), Math.max(bounds[3], y)];
      }
    };

    letter.strokes.forEach((points, at) => {
      const drawn = points.map(([x, y]) => [x + jitter(), y + jitter()]);
      add(drawn, 'main');
      if (exit?.letter === index && exit.stroke === at) {
        // Starts a little inside the letter, so that no gap shows between the two.
        const [end, before] = [drawn.at(-1), drawn.at(-2)];
        const back = 12 / Math.hypot(end[0] - before[0], end[1] - before[1]);
        const inside = end.map((n, axis) => n + (before[axis] - n) * back);
        add([inside, end, ...exit.path.slice(1)], 'wrong');
      }
    });
    left += letter.width * size;
  });

  // The way out goes on last, over the letters it crosses.
  strokes.sort((a, b) => (a.color === 'wrong') - (b.color === 'wrong'));
  return { strokes, bounds };
}

const group = ({ strokes }, colors) =>
  strokes
    .map(({ color, d, width }) => `<path stroke="${colors[color]}" stroke-width="${width}" d="${d}"/>`)
    .join('');

const svg = (box, body, attributes = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.map((n) => Math.round(n * SCALE)).join(' ')}"${attributes}><g fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>\n`;

const boxOf = (bounds, pad) => [
  bounds[0] - pad,
  bounds[1] - pad,
  bounds[2] - bounds[0] + pad * 2,
  bounds[3] - bounds[1] + pad * 2,
];

const painted = TAKES.map((take) => paint(WORD, take, EXITS[take.exit]));
// One box for all of them, so that the word does not jump between takes.
const shared = painted.reduce(
  (box, { bounds }) => [
    Math.min(box[0], bounds[0]),
    Math.min(box[1], bounds[1]),
    Math.max(box[2], bounds[2]),
    Math.max(box[3], bounds[3]),
  ],
  [Infinity, Infinity, -Infinity, -Infinity]
);

mkdirSync(join(root, 'src/assets'), { recursive: true });
mkdirSync(join(root, 'public'), { recursive: true });

const onDark = { main: PAPER, wrong: ORANGE };
const onLight = { main: INK, wrong: '#d9540b' };

writeFileSync(
  join(root, 'public/logo-takes.svg'),
  svg(
    boxOf(shared, 14),
    painted.map((take, i) => `<g class="take" style="--take:${i}">${group(take, onDark)}</g>`).join('')
  ).replace(
    '<g fill',
    `<style>.take{visibility:hidden;animation:take ${(TAKES.length * 0.16).toFixed(2)}s calc(var(--take)*.16s) step-end infinite}@keyframes take{0%{visibility:visible}${(100 / TAKES.length).toFixed(3)}%{visibility:hidden}}@media(prefers-reduced-motion:reduce){.take{animation:none}.take:first-child{visibility:visible}}</style><g fill`
  )
);

const still = painted[0];
const stillBox = boxOf(still.bounds, 10);
writeFileSync(join(root, 'src/assets/logo-dark.svg'), svg(stillBox, group(still, onDark)));
writeFileSync(join(root, 'src/assets/logo-light.svg'), svg(stillBox, group(still, onLight)));

// The mark: the W alone, leaving to the right. Few, thick bristles, since it is drawn at 16 pixels.
const mark = paint(['W'], { seed: 5, width: 27, slant: 0.1, rise: 0, wobble: 0, dry: 0, rough: 0.6 }, {
  letter: 0,
  stroke: 0,
  path: [[82, -12], [86, -26], [118, -28]],
});
const [x, y, width, height] = boxOf(mark.bounds, 24);
const side = Math.max(width, height);
const square = [x - (side - width) / 2, y - (side - height) / 2, side, side];
const icon = svg(
  square,
  `<rect x="${square[0] * SCALE}" y="${square[1] * SCALE}" width="${side * SCALE}" height="${side * SCALE}" rx="${side * SCALE * 0.2}" fill="${INK}"/>${group(mark, onDark)}`
);
writeFileSync(join(root, 'public/favicon.svg'), icon);
await sharp(Buffer.from(icon), { density: 300 }).resize(180, 180).png().toFile(join(root, 'public/apple-touch-icon.png'));

// The picture a shared link shows.
const word = await sharp(Buffer.from(svg(stillBox, group(still, onDark), ' width="1000"'))).resize(1000).png().toBuffer();
await sharp({ create: { width: 1200, height: 630, channels: 3, background: INK } })
  .composite([{ input: word, gravity: 'centre' }])
  .png({ palette: true })
  .toFile(join(root, 'public/og.png'));

console.log(`Painted ${TAKES.length} takes.`);
