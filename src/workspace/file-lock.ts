/**
 * An exclusive lock on a file, held by one worker among all that share the disk.
 *
 * The lock is the kernel's (`flock`), taken by a small helper process that lives
 * as long as its input pipe from this one. However this process ends, SIGKILL
 * included, the pipe closes, the helper exits, and the lock is free: there is no
 * stale lock to detect and no time limit to outlive. Containers sharing a volume
 * on one host share the lock too.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';

export interface FileLock {
  release(): Promise<void>;
}

/** What `flock --nonblock` exits with when another process holds the lock. */
const HELD_ELSEWHERE = 1;

/** Take the lock on `path`, creating the file if need be, or return null when it is held. */
export async function tryLock(path: string): Promise<FileLock | null> {
  const helper = spawn('flock', ['--nonblock', path, 'sh', '-c', 'echo held && exec cat'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: process.env['PATH'] },
    detached: true, // a Ctrl-C meant for the worker must not drop the lock before the worker is done with it
  });
  const closed = once(helper, 'close') as Promise<[number | null]>;
  closed.catch(() => {}); // a helper that never started is reported below

  const taken = await new Promise<boolean>((resolve, reject) => {
    helper.on('error', () => reject(new Error('the flock program is needed to share a workspace root safely; install util-linux')));
    helper.stdout.once('data', () => resolve(true));
    helper.once('close', (code) => {
      if (code === HELD_ELSEWHERE) resolve(false);
      else reject(new Error(`could not lock ${path} (flock exited ${code})`));
    });
  });
  if (!taken) return null;

  return {
    async release() {
      helper.stdin.end();
      await closed;
    },
  };
}
