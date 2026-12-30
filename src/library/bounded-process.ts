/**
 * Runs one child process within bounds: a time limit, a stop signal, and an end
 * that takes what it started down with it. It gets a process group of its own,
 * killed when its time is up, when it is stopped, and when it has exited, so a
 * server or watcher it left in the background does not outlive it.
 *
 * A process that calls `setsid` leaves the group and is not killed. It may hold
 * the output pipes open too, so the run ends without waiting for those: what is
 * bounded is how long the caller waits, not how long such a process lives.
 */

import { spawn } from 'node:child_process';

export interface BoundedProcess {
  command: string;
  args?: readonly string[];
  cwd?: string;
  /** Omitted, the process gets the environment of this one. */
  env?: NodeJS.ProcessEnv;
  shell?: boolean;
  timeLimitMs: number;
  /** Aborted to stop the process early. */
  signal?: AbortSignal;
  onStdout: (chunk: Buffer) => void;
  onStderr: (chunk: Buffer) => void;
}

export interface BoundedEnd {
  /** Null when the process was stopped, or ended by a signal. */
  code: number | null;
  timedOut: boolean;
}

/** How long to read on for what a process wrote before it ended, while its pipes stay open. */
const DRAIN_MS = 250;

/** The groups now running, so that none is left behind when this process exits. */
const running = new Set<number>();
process.on('exit', () => running.forEach(killGroup));

/** Rejects only when the process cannot be started. */
export function runBounded(opts: BoundedProcess): Promise<BoundedEnd> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.command, [...(opts.args ?? [])], {
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      shell: opts.shell ?? false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // a process group of its own
    });
    const { pid } = child;
    if (pid !== undefined) running.add(pid);

    let end: BoundedEnd | null = null;
    let drain: NodeJS.Timeout | undefined;
    const finish = (how: BoundedEnd): void => {
      if (end !== null) return;
      end = how;
      if (pid !== undefined) killGroup(pid);
      // The turn of the event loop after the timer reads what is waiting in the pipes.
      drain = setTimeout(() => setImmediate(settle), DRAIN_MS);
    };
    const stop = (): void => finish({ code: null, timedOut: false });
    const limit = setTimeout(() => finish({ code: null, timedOut: true }), opts.timeLimitMs);
    const release = (): void => {
      clearTimeout(limit);
      clearTimeout(drain);
      opts.signal?.removeEventListener('abort', stop);
      if (pid !== undefined) running.delete(pid);
    };
    const settle = (): void => {
      release();
      child.stdout.destroy();
      child.stderr.destroy();
      resolve(end!);
    };

    child.stdout.on('data', opts.onStdout);
    child.stderr.on('data', opts.onStderr);
    child.on('exit', (code) => finish({ code, timedOut: false }));
    child.on('close', settle);
    child.on('error', (err) => {
      release();
      reject(err);
    });
    opts.signal?.addEventListener('abort', stop, { once: true });
    if (opts.signal?.aborted) stop();
  });
}

function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}
