/** A rule over a month, as a road. It needs nothing else, because the website draws the same one. */

/** `some`: a judge found some, and still held. `quiet`: nothing it is about happened. `unsure`: it could not be checked. `none`: nobody checked. */
export type DayState = 'held' | 'broke' | 'some' | 'quiet' | 'unsure' | 'none';

/** In pixels, from the top. One day is one unit wide, and the browser stretches them. */
const HEIGHT = 40;
const ROAD = 32;
/** How far a turn goes, by the share that broke. The smallest still looks like one, and one of seven is not two of seven. */
const turnAt = (share: number) => Math.round((25 - 21 * Math.sqrt(Math.min(1, share))) * 10) / 10;

function runs(states: DayState[], within: (state: DayState) => boolean): [from: number, to: number][] {
  const found: [number, number][] = [];
  states.forEach((state, index) => {
    if (!within(state)) return;
    const last = found.at(-1);
    if (last?.[1] === index) last[1] = index + 1;
    else found.push([index, index + 1]);
  });
  return found;
}

/**
 * The road goes straight on while the rule holds. On a day that broke it, one leaves it, and stays away until it holds
 * again. `shares` says how much broke on each day, from 0 to 1.
 */
export function road(states: DayState[], shares: number[] = []): string {
  const turnOf = (index: number) => turnAt(shares[index] ?? 0.5);
  const path = (kind: string, d: string) => d && `<path class="${kind}" d="${d}"/>`;
  const dots = (state: DayState, y: (index: number) => number = () => ROAD) => states.map((one, index) => (one === state ? `M${index + 0.5} ${y(index)}h.001` : '')).join('');
  return `<svg class="road" viewBox="0 0 ${states.length} ${HEIGHT}" preserveAspectRatio="none" aria-hidden="true">${
    path('held', runs(states, (state) => state === 'held' || state === 'broke' || state === 'some').map(([from, to]) => `M${from} ${ROAD}H${to}`).join(''))}${
    path('quiet', runs(states, (state) => state === 'quiet').map(([from, to]) => `M${from} ${ROAD}H${to}`).join(''))}${
    path('turn', runs(states, (state) => state === 'broke').map(([from, to]) => `M${from + 0.1} ${ROAD}${Array.from({ length: to - from }, (_, index) => `L${from + index + 0.5} ${turnOf(from + index)}`).join('')}`).join(''))}${
    path('dots', dots('broke', turnOf))}${path('ring', dots('some'))}${path('ring unsure', dots('unsure'))}${path('hole', dots('some') + dots('unsure'))}</svg>`;
}
