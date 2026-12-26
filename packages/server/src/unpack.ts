/** Reads a sent run without letting a small upload take all the memory. */

/** `[]` is two bytes to send and many times that to hold. A run of 1000 repeats has about a million of these. */
const MAX_PARTS = 2_000_000;

const [QUOTE, BACKSLASH, COMMA, LIST, OBJECT] = ['"', '\\', ',', '[', '{'].map((character) => character.charCodeAt(0));

/** Whether JSON holds more lists, objects and items than any run would. Text does not count, whatever is in it. */
export function hasTooManyParts(json: Uint8Array, most = MAX_PARTS): boolean {
  let parts = 0;
  let inText = false;
  for (let at = 0; at < json.length; at++) {
    const byte = json[at];
    if (inText) {
      if (byte === BACKSLASH) at += 1;
      else if (byte === QUOTE) inText = false;
    } else if (byte === QUOTE) inText = true;
    else if ((byte === COMMA || byte === LIST || byte === OBJECT) && ++parts > most) return true;
  }
  return false;
}

/** Runs one piece of work after another. Each may need several hundred MB for a moment, and together too much. */
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work, work);
    last = mine.catch(() => {});
    return mine;
  };
}
