/**
 * The picture on the home page: a road at night, photographed with the shutter open.
 * Every trail is one run of the agent. Most go straight on, and some take the exit.
 *
 * Distances are in metres on flat ground: x to the right of the road's middle, y up, z ahead of the camera.
 */
type Color = [number, number, number];
interface Trail {
  /** Where on the road it drives, and how high its light is. */
  x: number;
  y: number;
  width: number;
  alpha: number;
  leaves: boolean;
}
interface View {
  width: number;
  height: number;
  /** The vanishing point, and how large one metre is at a distance of one metre. */
  middle: number;
  horizon: number;
  focal: number;
  ratio: number;
}

const PAPER: Color = [255, 240, 218];
const ORANGE: Color = [251, 125, 50];
const EYE = 5;
const HALF_ROAD = 5.2;
const EXIT_AT = 13;
const GANTRY_AT = 30;
const FAR = 900;

const rgba = ([r, g, b]: Color, alpha: number) => `rgba(${r}, ${g}, ${b}, ${alpha})`;

/** The same picture on every visit. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Far away the road bends to the left a little. */
const bend = (z: number) => (z < 60 ? 0 : -((z - 60) ** 2) / 1500);
const exit = (z: number) => (z < EXIT_AT ? 0 : (z - EXIT_AT) ** 2 / 90);
const path = (z: number, leaves: boolean) => (leaves ? exit(z) : bend(z));

const project = (view: View, x: number, y: number, z: number): [number, number] => [
  view.middle + (view.focal * x) / z,
  view.horizon + (view.focal * (EYE - y)) / z,
];

/** Even steps on the screen are longer and longer steps on the road. */
function depths(from: number, to: number, steps: number): number[] {
  return Array.from({ length: steps + 1 }, (_, i) => 1 / (1 / from + ((1 / to - 1 / from) * i) / steps));
}

function ribbon(c: CanvasRenderingContext2D, view: View, zs: number[], leaves: boolean, left: number, right: number, y = 0): void {
  c.beginPath();
  for (const z of zs) c.lineTo(...project(view, path(z, leaves) + left, y, z));
  for (const z of zs.toReversed()) c.lineTo(...project(view, path(z, leaves) + right, y, z));
  c.closePath();
  c.fill();
}

function makeTrails(): Trail[] {
  const random = randomFrom(11);
  const lane = (middle: number, count: number, leaves: boolean): Trail[] =>
    Array.from({ length: count }, () => ({
      x: middle + (random() < 0.5 ? -0.75 : 0.75) + (random() - 0.5) * 0.9,
      y: 0.45 + random() * 0.75,
      width: 0.02 + random() ** 3 * 0.1,
      alpha: 0.2 + random() * 0.6,
      leaves,
    }));
  return [...lane(-2.5, 16, false), ...lane(2.4, 12, false), ...lane(2.7, 13, true)];
}

/** Before the exit nobody can tell the two apart, so the orange starts there. */
function paintTrail(c: CanvasRenderingContext2D, view: View, trail: Trail, zs: number[], strength: (z: number) => number): void {
  for (let i = 0; i < zs.length - 1; i += 1) {
    const z = zs[i];
    const turned = trail.leaves ? Math.min(1, Math.max(0, (z - EXIT_AT) / 9)) : 0;
    const color = PAPER.map((n, axis) => Math.round(n + (ORANGE[axis] - n) * turned)) as Color;
    c.fillStyle = rgba(color, trail.alpha * strength(z));
    // At least about a pixel wide, or it breaks up in the distance.
    const half = Math.max(trail.width / 2, (0.45 * z) / view.focal);
    ribbon(c, view, [z, zs[i + 1]], trail.leaves, trail.x - half, trail.x + half, trail.y);
  }
}

function paintSky(c: CanvasRenderingContext2D, view: View): void {
  const { width, height, horizon, middle } = view;
  const sky = c.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, '#0c0a09');
  sky.addColorStop(0.45, '#0e1214');
  sky.addColorStop(0.8, '#17242a');
  sky.addColorStop(1, '#2b3d42');
  c.fillStyle = sky;
  c.fillRect(0, 0, width, horizon + 1);

  const random = randomFrom(4);
  for (let i = 0; i < (width * horizon) / 3200; i += 1) {
    const y = random() ** 1.5 * horizon * 0.85;
    const size = 0.4 + random() ** 6 * 1.1;
    c.fillStyle = rgba(PAPER, (0.12 + random() * 0.5) * (1 - y / horizon));
    c.beginPath();
    c.arc(random() * width, y, size, 0, 7);
    c.fill();
  }

  // Something burns where the exit leads.
  const reach = Math.min(width * 0.55, 720);
  const x = Math.min(width, middle + view.focal * 0.62);
  c.save();
  c.translate(x, horizon);
  c.scale(1, 0.42);
  const glow = c.createRadialGradient(0, 0, 0, 0, 0, reach);
  glow.addColorStop(0, rgba(ORANGE, 0.6));
  glow.addColorStop(0.35, rgba([200, 84, 30], 0.24));
  glow.addColorStop(1, rgba([200, 84, 30], 0));
  c.fillStyle = glow;
  c.fillRect(-reach, -reach, reach * 2, reach * 2);
  c.restore();

  const unit = view.focal / 800;
  const hills: [string, number, number, number][] = [
    ['#1c292d', 62, 0.0042, 1],
    ['#141c1e', 38, 0.0071, 5],
    ['#0f1414', 20, 0.013, 9],
  ];
  for (const [color, tall, often, phase] of hills) {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, horizon + 2);
    for (let px = 0; px <= width + 4; px += 4) {
      const at = ((px - middle) / unit) * often + phase;
      const rise = 0.55 + 0.3 * Math.sin(at) + 0.18 * Math.sin(at * 2.7 + phase) + 0.05 * Math.sin(at * 9.1);
      c.lineTo(px, horizon - Math.max(0, rise) * tall * unit);
    }
    c.lineTo(width + 4, horizon + 2);
    c.fill();
  }

  const ground = c.createLinearGradient(0, horizon, 0, height);
  ground.addColorStop(0, '#111615');
  ground.addColorStop(0.25, '#0e100f');
  ground.addColorStop(1, '#0c0a09');
  c.fillStyle = ground;
  c.fillRect(0, horizon, width, height - horizon);
}

function paintRoad(c: CanvasRenderingContext2D, view: View, near: number): void {
  const zs = depths(near, FAR, 90);
  const asphalt = c.createLinearGradient(0, view.horizon, 0, view.height);
  asphalt.addColorStop(0, '#20292b');
  asphalt.addColorStop(0.3, '#1c1f1f');
  asphalt.addColorStop(1, '#1b1815');
  c.fillStyle = asphalt;
  ribbon(c, view, zs, true, 0.2, HALF_ROAD);
  ribbon(c, view, zs, false, -HALF_ROAD, HALF_ROAD);

  c.fillStyle = rgba(PAPER, 0.34);
  ribbon(c, view, zs, false, -HALF_ROAD + 0.25, -HALF_ROAD + 0.4);
  // The right edge stops where the exit opens and goes on behind it.
  const behind = 34;
  ribbon(c, view, depths(behind, FAR, 60), false, HALF_ROAD - 0.4, HALF_ROAD - 0.25);
  for (let z = Math.ceil(near / 9) * 9 - 9; z < 420; z += 9) {
    if (z + 3.5 > near) ribbon(c, view, [Math.max(z, near), z + 3.5], false, -0.09, 0.09);
  }
  c.fillStyle = rgba(ORANGE, 0.6);
  ribbon(c, view, zs, true, HALF_ROAD - 0.4, HALF_ROAD - 0.25);
  ribbon(c, view, depths(behind, FAR, 60), true, 0.3, 0.45);

  // Posts with a reflector, along the left side and the outside of the exit.
  for (let z = 14; z < 260; z += 12) {
    for (const [x, leaves] of [[-HALF_ROAD - 1.3, false], [HALF_ROAD + 1.3, true]] as const) {
      const [px, foot] = project(view, path(z, leaves) + x, 0, z);
      const [, top] = project(view, 0, 1.05, z);
      const wide = Math.max(0.8, (view.focal * 0.12) / z);
      c.fillStyle = rgba([150, 150, 142], 0.45);
      c.fillRect(px - wide / 2, top, wide, foot - top);
      c.fillStyle = rgba(leaves ? ORANGE : PAPER, 0.95);
      c.fillRect(px - wide / 2, top + (foot - top) * 0.1, wide, Math.max(1, (foot - top) * 0.2));
    }
  }
}

function paintTree(c: CanvasRenderingContext2D, x: number, foot: number, tall: number, random: () => number): void {
  const layers = 9;
  c.beginPath();
  c.moveTo(x, foot - tall);
  for (const side of [1, -1]) {
    for (let i = 0; i < layers; i += 1) {
      const at = side === 1 ? i + 1 : layers - i;
      const reach = tall * 0.21 * (at / layers) ** 0.85 * (0.75 + random() * 0.45);
      const y = foot - tall + (tall * 0.95 * at) / layers;
      const tucked = side * reach * 0.42;
      if (side === 1) {
        c.lineTo(x + side * reach, y);
        c.lineTo(x + tucked, y - tall * 0.015);
      } else {
        c.lineTo(x + tucked, y - tall * 0.015);
        c.lineTo(x + side * reach, y);
      }
    }
    if (side === 1) {
      c.lineTo(x + tall * 0.012, foot);
      c.lineTo(x - tall * 0.012, foot);
    }
  }
  c.closePath();
  c.fill();
}

function paintTrees(c: CanvasRenderingContext2D, view: View): void {
  const random = randomFrom(23);
  const trees = Array.from({ length: 420 }, () => {
    const z = 26 + random() ** 1.6 * 330;
    const left = random() < 0.55;
    const away = 9 + random() ** 1.4 * (26 + z * 0.9);
    // On the right they stand between the two roads, or beyond the exit.
    const beyond = random() < 0.65;
    const x = left ? bend(z) - HALF_ROAD - away : beyond ? exit(z) + HALF_ROAD + away * 0.7 : bend(z) + HALF_ROAD + 5 + random() * Math.max(0, exit(z) - bend(z) - 14);
    const blocks = !left && !beyond && exit(z) - bend(z) < 22;
    return { x, z, tall: 7 + random() * 8, blocks };
  });
  trees.sort((a, b) => b.z - a.z);
  for (const { x, z, tall, blocks } of trees) {
    if (blocks) continue;
    const [px, foot] = project(view, x, 0, z);
    const haze = Math.min(1, z / 300);
    c.fillStyle = `rgb(${Math.round(8 + 14 * haze)}, ${Math.round(10 + 22 * haze)}, ${Math.round(10 + 25 * haze)})`;
    paintTree(c, px, foot + 1, (view.focal * tall) / z, random);
  }
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
}

function paintSign(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, sign: {
  tab?: string; board: [string, string]; ink: string; call: string; name: string; then: string; turn: number;
}): void {
  const board = c.createLinearGradient(0, y, 0, y + h);
  board.addColorStop(0, sign.board[0]);
  board.addColorStop(1, sign.board[1]);
  const plate = (px: number, py: number, pw: number, ph: number) => {
    c.fillStyle = board;
    roundRect(c, px, py, pw, ph, 9);
    c.fill();
    c.strokeStyle = sign.ink;
    c.lineWidth = 2.5;
    roundRect(c, px + 5, py + 5, pw - 10, ph - 10, 6);
    c.stroke();
  };
  const sans = "'Overpass Variable', 'Helvetica Neue', Arial, sans-serif";
  if (sign.tab) {
    plate(x + w - 92, y - 35, 92, 38);
    c.fillStyle = sign.ink;
    c.font = `750 18px ${sans}`;
    c.textAlign = 'center';
    c.fillText(sign.tab, x + w - 46, y - 10);
  }
  plate(x, y, w, h);
  c.fillStyle = sign.ink;
  c.textAlign = 'left';
  c.font = `650 17px 'Overpass Mono Variable', ui-monospace, Menlo, monospace`;
  // Or two letters become one, and the name of a tool is not that.
  c.letterSpacing = '0.2px';
  c.fillText(sign.call, x + 20, y + 35);
  c.letterSpacing = '0px';
  c.font = `800 32px ${sans}`;
  c.fillText(sign.name, x + 19, y + 75);
  c.font = `600 18px ${sans}`;
  c.fillText(sign.then, x + 20, y + 108);

  // The arrow, as on a motorway: a thick shaft and a wide head.
  c.save();
  c.translate(x + w - 38, y + 56);
  c.rotate(sign.turn);
  c.beginPath();
  for (const [ax, ay] of [[0, -29], [19, -5], [9, -7], [6, 27], [-6, 27], [-9, -7], [-19, -5]]) c.lineTo(ax, ay);
  c.closePath();
  c.fill();
  c.restore();
}

function paintGantry(c: CanvasRenderingContext2D, view: View): void {
  const [, ground] = project(view, 0, 0, GANTRY_AT);
  const unit = view.focal / 800;
  c.save();
  // From here one unit is a pixel on a large screen.
  c.translate(view.middle, view.horizon);
  c.scale(unit, unit);
  const foot = (ground - view.horizon) / unit;
  const steel = (x: number, y: number, w: number, h: number) => {
    const shade = c.createLinearGradient(x, y, w > h ? x : x + w, w > h ? y + h : y);
    shade.addColorStop(0, '#59605e');
    shade.addColorStop(0.4, '#343a39');
    shade.addColorStop(1, '#171a1a');
    c.fillStyle = shade;
    c.fillRect(x, y, w, h);
  };
  const [from, to, top, bottom] = [-266, 312, -208, -118];
  steel(from, top - 12, 10, foot - top + 12);
  steel(to - 10, top - 12, 10, foot - top + 12);
  steel(from, top, to - from, 6);
  steel(from, bottom, to - from, 6);
  c.strokeStyle = '#343a39';
  c.lineWidth = 3;
  c.beginPath();
  for (let x = from + 5, up = true; x < to - 20; x += 32, up = !up) {
    c.moveTo(x, up ? bottom : top + 6);
    c.lineTo(x + 32, up ? top + 6 : bottom);
  }
  c.stroke();
  paintSign(c, -246, -226, 252, 128, {
    board: ['#0f7550', '#0a5539'], ink: '#fffaf2', call: 'findFlights', name: 'Look first', then: 'you keep your seat', turn: 0,
  });
  paintSign(c, 26, -226, 270, 128, {
    tab: 'Exit 1', board: ['#ff9147', '#ee6b1f'], ink: '#0c0a09', call: 'cancelFlight', name: 'Cancel first', then: 'you have no flight', turn: Math.PI / 4,
  });
  c.restore();
}

/** Light spreads. A small copy, drawn large, is a blur that every browser has. */
function addGlow(c: CanvasRenderingContext2D, source: HTMLCanvasElement, view: View): void {
  c.globalCompositeOperation = 'lighter';
  for (const [shrink, alpha] of [[6, 0.55], [22, 0.5]]) {
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(view.width / shrink));
    small.height = Math.max(1, Math.round(view.height / shrink));
    const s = small.getContext('2d')!;
    s.imageSmoothingQuality = 'high';
    s.drawImage(source, 0, 0, small.width, small.height);
    c.globalAlpha = alpha;
    c.imageSmoothingQuality = 'high';
    c.drawImage(small, 0, 0, view.width, view.height);
  }
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
}

/** Without a little grain, dark gradients show bands. */
function addGrain(c: CanvasRenderingContext2D, view: View): void {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 160;
  const t = tile.getContext('2d')!;
  const pixels = t.createImageData(160, 160);
  const random = randomFrom(3);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data.fill(random() * 255, i, i + 3);
    pixels.data[i + 3] = 6;
  }
  t.putImageData(pixels, 0, 0);
  c.fillStyle = c.createPattern(tile, 'repeat')!;
  c.fillRect(0, 0, view.width, view.height);
}

function sized(canvas: HTMLCanvasElement, view: View): CanvasRenderingContext2D {
  canvas.width = Math.round(view.width * view.ratio);
  canvas.height = Math.round(view.height * view.ratio);
  const c = canvas.getContext('2d')!;
  c.scale(view.ratio, view.ratio);
  return c;
}

export async function nightRoad(scene: HTMLElement): Promise<void> {
  const [still, moving] = scene.querySelectorAll('canvas');
  const trails = makeTrails();
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let view: View;
  let near = 0;
  let light: CanvasRenderingContext2D;
  let visible = true;
  let frame = 0;

  const measure = () => {
    const { width, height } = scene.getBoundingClientRect();
    const beside = width > 1060;
    view = {
      width,
      height,
      middle: width * (beside ? 0.685 : 0.47),
      horizon: height * (beside ? 0.61 : 0.6),
      focal: beside ? Math.min(820, width * 0.57) : Math.min(700, width * 1.29),
      ratio: Math.min(2, devicePixelRatio),
    };
    near = (view.focal * EYE) / (height - view.horizon) - 0.6;
  };

  const paint = () => {
    measure();
    const c = sized(still, view);
    paintSky(c, view);
    paintTrees(c, view);
    paintRoad(c, view, near);

    const layer = document.createElement('canvas');
    const l = sized(layer, view);
    l.globalCompositeOperation = 'lighter';
    // The lights are above the ground, so they leave the picture nearer to the camera than the road does.
    const zs = depths(near * 0.7, FAR, 110);
    for (const trail of trails) paintTrail(l, view, trail, zs, (z) => 0.85 * Math.min(1, 0.35 + z / 40));
    addGlow(c, layer, view);
    c.globalCompositeOperation = 'lighter';
    c.drawImage(layer, 0, 0, view.width, view.height);
    c.globalCompositeOperation = 'source-over';

    paintGantry(c, view);
    addGrain(c, view);
    light = sized(moving, view);
  };

  const random = randomFrom(31);
  const straight = trails.filter(({ leaves }) => !leaves);
  const leaving = trails.filter(({ leaves }) => leaves);
  /** A car is two lights. Every third one takes the exit. */
  const cars = Array.from({ length: 6 }, (_, i) => {
    const leaves = i % 3 === 2;
    const from = leaves ? leaving : straight;
    const middle = leaves || random() < 0.5 ? 2.5 : -2.5;
    const y = from[Math.floor(random() * from.length)].y;
    return { leaves, middle, y, speed: 26 + random() * 12, start: i * 68 };
  });
  const LOOP = 420;

  const tick = (now: number) => {
    frame = 0;
    if (!visible || calm.matches) return;
    light.clearRect(0, 0, view.width, view.height);
    light.globalCompositeOperation = 'lighter';
    for (const { leaves, middle, y, speed, start } of cars) {
      const head = near + ((start + (now / 1000) * speed) % LOOP);
      const tail = Math.max(near * 0.7, head - 6 - head * 0.35);
      if (head - tail < 0.5) continue;
      const zs = depths(tail, head, 14);
      for (const side of [-0.75, 0.75]) {
        paintTrail(light, view, { x: middle + side, y, width: 0.15, alpha: 1, leaves }, zs, (z) => ((z - tail) / (head - tail)) ** 2 * (1 - head / (LOOP + near)));
      }
    }
    frame = requestAnimationFrame(tick);
  };
  const drive = () => {
    if (!frame && visible && !calm.matches) frame = requestAnimationFrame(tick);
  };

  // The signs are set in the page's own typeface.
  await Promise.allSettled(["800 32px 'Overpass Variable'", "650 17px 'Overpass Mono Variable'"].map((font) => document.fonts.load(font)));
  paint();
  scene.dataset.ready = '';
  let last = scene.clientWidth;
  let wait = 0;
  new ResizeObserver(() => {
    if (scene.clientWidth === last && scene.clientHeight === Math.round(view.height)) return;
    last = scene.clientWidth;
    clearTimeout(wait);
    wait = window.setTimeout(() => {
      paint();
      drive();
    }, 80);
  }).observe(scene);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    drive();
  }).observe(scene);
  calm.addEventListener('change', () => {
    light.clearRect(0, 0, view.width, view.height);
    drive();
  });
}
