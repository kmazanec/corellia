/**
 * Runs one program for a managed workspace: no shell, a time limit, and a stop
 * signal that takes everything the program started down with it.
 */

import { spawn } from 'node:child_process';

export interface CommandOptions {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeLimitMs: number;
  /** Aborted when the worker is shutting down. */
  signal?: AbortSignal;
}

export interface CommandResult {
  /** Null when the program was stopped before it ended. */
  code: number | null;
  stdout: string;
  stderr: string;
}

/** How much of each output stream is kept, from its end. */
const KEPT_CHARS = 64 * 1024;

/** Rejects only when the program cannot be started. */
export function runCommand(command: string, args: readonly string[], opts: CommandOptions): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      env: opts.env,
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // its own process group, so its children can be stopped with it
    });
    const stop = (): void => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(stop, opts.timeLimitMs);
    opts.signal?.addEventListener('abort', stop, { once: true });
    if (opts.signal?.aborted) stop();
    const settle = (): void => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
    };

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout = (stdout + text).slice(-KEPT_CHARS)));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr = (stderr + text).slice(-KEPT_CHARS)));
    child.on('error', (err) => {
      settle();
      reject(err);
    });
    child.on('close', (code) => {
      settle();
      resolve({ code, stdout, stderr });
    });
  });
}
