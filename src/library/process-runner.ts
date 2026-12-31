import type { ScriptResult } from '../contract/tool.js';
import { runBounded } from './bounded-process.js';

/** Truncation cap for model-facing process output. */
export const OUTPUT_TRUNCATION_CAP = 4096;
/** Hard cap for retained child-process output before the child is killed. */
export const FULL_OUTPUT_CAPTURE_CAP = 256 * 1024;

export interface CapturedProcessOptions {
  command: string;
  args?: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  shell: boolean;
  timeLimitMs: number;
  /** Aborted to stop the process early. */
  signal?: AbortSignal;
}

export function instantScriptFailure(message: string): ScriptResult {
  return Object.freeze({
    ok: false,
    exitStatus: null,
    output: message,
    fullOutput: message,
    durationMs: 0,
    timedOut: false,
  });
}

export function truncateOutput(output: string): string {
  if (output.length <= OUTPUT_TRUNCATION_CAP) return output;
  return output.slice(output.length - OUTPUT_TRUNCATION_CAP);
}

export async function runCapturedProcess({ signal, ...options }: CapturedProcessOptions): Promise<ScriptResult> {
  const started = Date.now();
  const output = new BoundedOutputCapture(FULL_OUTPUT_CAPTURE_CAP);
  const full = new AbortController();
  const capture = (chunk: Buffer): void => {
    if (output.append(chunk) === 'truncated') full.abort();
  };
  try {
    const { code, timedOut } = await runBounded({
      ...options,
      signal: signal === undefined ? full.signal : AbortSignal.any([signal, full.signal]),
      onStdout: capture,
      onStderr: capture,
    });
    const exitStatus = output.truncated ? null : code;
    return freezeProcessResult(started, output, { ok: exitStatus === 0, exitStatus, timedOut });
  } catch (err) {
    return freezeProcessError(started, err as Error);
  }
}

class BoundedOutputCapture {
  readonly #chunks: Buffer[] = [];
  #capturedBytes = 0;
  #truncated = false;

  constructor(readonly limitBytes: number) {}

  append(chunk: Buffer): 'captured' | 'truncated' {
    const remaining = this.limitBytes - this.#capturedBytes;
    if (remaining > 0) {
      const captured = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      this.#chunks.push(captured);
      this.#capturedBytes += captured.byteLength;
    }
    if (chunk.byteLength <= remaining) return 'captured';
    this.#truncated = true;
    return 'truncated';
  }

  toString(): string {
    return Buffer.concat(this.#chunks).toString('utf8');
  }

  get truncated(): boolean {
    return this.#truncated;
  }
}

function freezeProcessResult(
  started: number,
  capturedOutput: BoundedOutputCapture,
  status: Pick<ScriptResult, 'ok' | 'exitStatus' | 'timedOut'>,
): ScriptResult {
  const fullOutput = capturedOutput.toString();
  return Object.freeze({
    ...status,
    output: truncateOutput(fullOutput),
    fullOutput,
    durationMs: Date.now() - started,
    ...(capturedOutput.truncated ? { outputTruncated: true } : {}),
  });
}

function freezeProcessError(started: number, err: Error): ScriptResult {
  return Object.freeze({
    ok: false,
    exitStatus: null,
    output: err.message,
    fullOutput: err.message,
    durationMs: Date.now() - started,
    timedOut: false,
  });
}
