/** Loaded into every Node process under `wrongturn catch`, before the program. It must stay small and never throw. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { listen } from './channel.js';
import { readable } from './readable.js';
import { outcomeOfTest } from './vitest-outcome.js';

const directory = process.env.WRONGTURN_CATCH;

if (directory) {
  const write = (name: string, value: unknown) => {
    try {
      writeFileSync(join(directory, name), JSON.stringify(value, readable));
    } catch {
      // The program under test must not notice.
    }
  };
  const stop = listen({
    started: ({ id }) => void outcomeOfTest((outcome) => write(`${id}.outcome.json`, outcome)),
    ended: (loop) => write(`${loop.id}.loop.json`, loop),
  });
  process.on('exit', stop);
}
