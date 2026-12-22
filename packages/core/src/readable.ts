/** A `JSON.stringify` replacer. Expectations hold functions and patterns, which JSON would drop without a trace. */
export function readable(_key: string, value: unknown): unknown {
  if (typeof value === 'function') return '[function]';
  if (typeof value === 'bigint' || value instanceof RegExp) return String(value);
  return value;
}
