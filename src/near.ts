/** The least letters to add, drop or change to make one word of the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row.at(-1)!;
}

const bare = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The name that was probably meant. `getUser` for `get_user`, and never `set_user`. */
export function nearest(name: string, known: Iterable<string>): string | undefined {
  const wanted = bare(name).slice(0, 100);
  return [...known].find((one) => {
    const other = bare(one).slice(0, 100);
    if (wanted === other) return true;
    return wanted.length >= 4 && wanted[0] === other[0] && distance(wanted, other) <= (wanted.length >= 10 ? 2 : 1);
  });
}
