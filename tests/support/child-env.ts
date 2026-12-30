/** Record the environment a child process is given, to prove what does not reach it. */

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Put a wrapper for `command` first on PATH that appends its environment to a
 * file and then runs the real one, with `vars` set in this process. Returns the
 * file's path. Pushes the undo onto `cleanups`.
 */
export function recordChildEnv(
  command: string,
  vars: Record<string, string>,
  cleanups: Array<() => void>,
): string {
  const dir = mkdtempSync(join(tmpdir(), 'corellia-child-env-'));
  const real = execFileSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf-8' }).trim();
  const log = join(dir, 'env.log');
  writeFileSync(join(dir, command), `#!/bin/sh\nenv >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(join(dir, command), 0o755);

  const set = { ...vars, PATH: `${dir}:${process.env['PATH'] ?? ''}` };
  const saved = Object.fromEntries(Object.keys(set).map((name) => [name, process.env[name]]));
  Object.assign(process.env, set);
  cleanups.push(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return log;
}
