/**
 * `corellia replay <log|root id>` — re-run today's engine over a recorded run and
 * report the first point where it behaves differently.
 *
 * The argument is a JSONL log, or the id of a root goal in the log the daemon and
 * its workers write. Every run found is replayed. Pure read, no model call, no
 * worktree: nothing is appended and nothing outside the log is opened.
 *
 * Exit codes: 0 when every run reproduces, 1 when any diverges, 3 when none
 * diverges but one stops at an input the log does not hold, 2 when there is
 * nothing to replay.
 */

import { existsSync } from 'node:fs';
import type { FactoryEvent } from '../contract/events.js';
import type { Registry } from '../contract/goal-type.js';
import type { LogsConsole } from '../eventlog/logs-cli.js';
import type { OpenEventLog } from '../eventlog/label-cli.js';
import { createRegistry } from '../library/registry.js';
import { starterTypes } from '../library/starter-types.js';
import { recordedRuns } from './recorded-run.js';
import { renderReplay } from './replay-report.js';
import { replayRun, type ReplayResult } from './replay-run.js';

const USAGE = 'usage: corellia replay <log|root id>';

export interface ReplayArgs {
  /** A log path or a root goal id. */
  target: string | undefined;
  error: string | undefined;
}

export function parseReplayArgs(argv: readonly string[]): ReplayArgs {
  const option = argv.find((arg) => arg.startsWith('-'));
  if (option !== undefined) return refused(`unknown option "${option}"`);
  if (argv.length > 1) return refused('too many arguments');
  return argv.length === 1 ? { target: argv[0], error: undefined } : refused('no log or root id given');
}

function refused(reason: string): ReplayArgs {
  return { target: undefined, error: `corellia replay: ${reason} — ${USAGE}` };
}

export async function runReplay(
  args: ReplayArgs,
  io: LogsConsole,
  openLog: OpenEventLog,
  library: Registry = createRegistry(starterTypes()),
): Promise<{ code: number }> {
  if (args.target === undefined) {
    io.error(args.error ?? `corellia replay: ${USAGE}`);
    return { code: 2 };
  }

  const isPath = existsSync(args.target);
  const events = await readLog(openLog, isPath ? args.target : undefined);
  const runs = recordedRuns(events).filter((run) => isPath || run.root.id === args.target);
  if (runs.length === 0) {
    io.error(
      isPath
        ? `corellia replay: ${args.target} records no goal`
        : `corellia replay: "${args.target}" is neither a file nor a root goal in the event log`,
    );
    return { code: 2 };
  }

  const results: ReplayResult[] = [];
  for (const run of runs) {
    const result = await replayRun(run, library);
    results.push(result);
    io.log(renderReplay(result));
    io.log('');
  }
  return { code: exitCode(results) };
}

async function readLog(openLog: OpenEventLog, path: string | undefined): Promise<FactoryEvent[]> {
  const { store, close } = openLog(path);
  try {
    return await store.list();
  } finally {
    await close();
  }
}

function exitCode(results: readonly ReplayResult[]): number {
  if (results.some(({ outcome }) => outcome.kind === 'diverged')) return 1;
  return results.some(({ outcome }) => outcome.kind === 'unrecorded') ? 3 : 0;
}
