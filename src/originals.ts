/**
 * What the CLI prints and sends with, taken before any eval is loaded. An eval
 * may stub `fetch` for its tools or silence `console` for a noisy agent.
 */
export const print: (line: string) => void = console.log.bind(console);
export const printError: (line: unknown) => void = console.error.bind(console);
export const originalFetch: typeof fetch = globalThis.fetch;
