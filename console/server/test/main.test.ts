/** The control plane as its own process, as the deployment runs it. Needs DATABASE_URL. */

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];
const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

describe.skipIf(!DB_URL)('the control plane process', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let child: ChildProcess;

  beforeEach(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'main'));
  });
  afterEach(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    await drop();
  });

  it('outlives every connection to its database being cut', async () => {
    const { rows } = await pool.query<{ schema: string }>('SELECT current_schema() AS schema');
    const name = rows[0]!.schema;
    const url = new URL(DB_URL!);
    url.searchParams.set('options', `-c search_path=${name}`);
    url.searchParams.set('application_name', name);
    child = spawn(process.execPath, ['--import', 'tsx', MAIN], {
      env: { PATH: process.env['PATH'], DATABASE_URL: url.href, FRONT_DOOR_TOKEN: 't', CONSOLE_PORT: '0', CONSOLE_WEB_DIST: '/nonexistent' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const port = await new Promise<string>((resolve, reject) => {
      let said = '';
      const listen = (chunk: Buffer) => {
        said += String(chunk);
        const found = /control plane on :(\d+)/.exec(said);
        if (found) resolve(found[1]!);
      };
      child.stdout!.on('data', listen);
      child.stderr!.on('data', listen);
      child.once('exit', (code) => reject(new Error(`exited with ${code}: ${said}`)));
    });
    const jobs = () => fetch(`http://127.0.0.1:${port}/api/jobs`, { headers: { authorization: 'Bearer t' } }).then((r) => r.status);
    expect(await jobs()).toBe(200);

    const cut = await pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [name]);
    expect(cut.rowCount).toBeGreaterThan(0);
    // Its connections come back by themselves, and with them its answers.
    await expect.poll(async () => (await pool.query('SELECT FROM pg_stat_activity WHERE application_name = $1', [name])).rowCount, { timeout: 20_000 }).toBeGreaterThan(0);
    expect(child.exitCode).toBeNull();
    expect(await jobs()).toBe(200);
  });
});
