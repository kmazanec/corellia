/** Runs one program for a managed workspace: no shell, a time limit, and a stop signal. */

import { StringDecoder } from 'node:string_decoder';

import { runBounded } from '../library/bounded-process.js';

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
export async function runCommand(command: string, args: readonly string[], opts: CommandOptions): Promise<CommandResult> {
  const stdout = new Tail();
  const stderr = new Tail();
  const { code } = await runBounded({
    command,
    args,
    ...opts,
    onStdout: (chunk) => stdout.add(chunk),
    onStderr: (chunk) => stderr.add(chunk),
  });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

/** The end of a stream's text. */
class Tail {
  readonly #decoder = new StringDecoder('utf8');
  text = '';

  add(chunk: Buffer): void {
    this.text = (this.text + this.#decoder.write(chunk)).slice(-KEPT_CHARS);
  }
}
