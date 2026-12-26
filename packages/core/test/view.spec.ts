import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { check, defineEval, fail, pass } from '../src/define.js';
import { runEval } from '../src/runner.js';
import { describeRun, writeRun } from '../src/saved-run.js';
import { viewServer } from '../src/view.js';

let close = () => {};
afterEach(() => close());

async function serve(directory: string) {
  const server = viewServer(directory);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () => server.close();
  const { port } = server.address() as AddressInfo;

  return (path: string, host = 'localhost') =>
    new Promise<{ status?: number; body: string }>((resolve, reject) => {
      request({ port, path, host: '127.0.0.1', headers: { host: `${host}:${port}` } }, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode, body }));
      })
        .on('error', reject)
        .end();
    });
}

async function save(directory: string, holds: boolean): Promise<string> {
  const result = await runEval(
    defineEval({
      name: 'shop',
      cases: [{ id: 'refund', input: 'hi', expected: undefined }],
      task: async () => 'done',
      scorers: [check('Holds', () => (holds ? pass('held') : fail('did not')))],
    })
  );
  const info = describeRun([]);
  writeRun(join(directory, `${info.id}.json`), info, [result]);
  return info.id;
}

it('lists the runs newest first, and one bad file does not hide the others', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'runs-'));
  const first = await save(directory, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await save(directory, false);
  writeFileSync(join(directory, 'broken.json'), '{');

  const get = await serve(directory);
  const { runs, unreadable } = JSON.parse((await get('/api/runs')).body);
  expect(runs.map(({ id }: { id: string }) => id)).toEqual([second, first]);
  expect(runs[0].evals[0]).toMatchObject({ name: 'shop', cases: 1, failedCases: 1 });
  expect(unreadable).toEqual(['broken.json']);

  const compared = JSON.parse((await get(`/api/compare?before=${first}&after=${second}`)).body);
  expect(compared.after.evals[0].failedCases).toBe(1);
  expect(compared.evals[0].changes).toMatchObject([{ caseId: 'refund', scorer: 'Holds', before: 1, after: 0 }]);
  expect(JSON.parse((await get(`/api/run?id=${first}`)).body).results[0].name).toBe('shop');
});

it('serves the page, also before the first run', async () => {
  const get = await serve(join(tmpdir(), 'no-such-directory'));
  expect(await get('/')).toMatchObject({ status: 200, body: expect.stringContaining('wrongturn') });
  expect(JSON.parse((await get('/api/runs')).body)).toEqual({ runs: [], unreadable: [] });
});

it('serves only saved runs, and only to this machine', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'store-'));
  const directory = join(parent, 'runs');
  mkdirSync(directory);
  writeFileSync(join(parent, 'secret.json'), JSON.stringify({ version: 1, results: [] }));

  const get = await serve(directory);
  expect((await get('/api/run?id=..%2Fsecret')).status).toBe(404);
  expect((await get('/api/runs', 'attacker.example')).status).toBe(403);
});
