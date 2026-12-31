/** The two runners built on the bounded process: neither waits for, or leaves behind, what its program started. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCapturedProcess } from '../../src/library/process-runner.js';
import { runCommand } from '../../src/workspace/command.js';

let cwd: string;
beforeAll(() => void (cwd = mkdtempSync(join(tmpdir(), 'corellia-bounded-'))));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A killed process stays visible until whoever adopted it collects it. */
async function gone(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 100 && alive(pid); tries++) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
}

interface Ended {
  code: number | null;
  stdout: string;
}

const RUNNERS: [string, (script: string, timeLimitMs: number) => Promise<Ended>][] = [
  ['runCommand', (script, timeLimitMs) => runCommand('sh', ['-c', script], { env: process.env, cwd, timeLimitMs })],
  [
    'runCapturedProcess',
    async (script, timeLimitMs) => {
      const { exitStatus, fullOutput } = await runCapturedProcess({ command: script, shell: true, cwd, timeLimitMs });
      return { code: exitStatus, stdout: fullOutput };
    },
  ],
];

describe.each(RUNNERS)('%s', (_name, run) => {
  it('settles when its program exits, though a process that left the group holds the output open', async () => {
    const started = Date.now();
    const { code, stdout } = await run('echo ready; setsid sleep 4 & exit 0', 1_000);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(code).toBe(0);
    expect(stdout).toBe('ready\n');
  });

  it('settles at its time limit in the same case', async () => {
    const started = Date.now();
    const { code } = await run('setsid sleep 4 & sleep 4', 300);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(code).toBeNull();
  });

  it.each([
    ['exits', 'sleep 30 & echo $!; exit 3', 10_000, 3],
    ['runs out of time', 'sleep 30 & echo $!; wait', 500, null],
  ])('stops what its program started when that %s', async (_when, script, timeLimitMs, expected) => {
    const { code, stdout } = await run(script, timeLimitMs);
    expect(code).toBe(expected);
    expect(await gone(Number(stdout))).toBe(true);
  });

  it('keeps all a program wrote just before it exited', async () => {
    const { stdout } = await run('head -c 60000 /dev/zero | tr "\\0" x; echo end', 10_000);
    expect(stdout).toHaveLength(60_004);
    expect(stdout.endsWith('end\n')).toBe(true);
  });
});
