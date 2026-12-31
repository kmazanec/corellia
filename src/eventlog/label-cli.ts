/**
 * `corellia label <goal> <outcome> [--note ...] [--source ...] [<path>]` — the
 * exogenous ground-truth ingestion path (golden-outcome-labels). Appends one
 * `golden-label` event to the log the run was recorded in: the file named on the
 * command line, else the daemon's own store (Postgres when DATABASE_URL is set,
 * the JSONL log otherwise). The `goldenCandidates` projection then joins the
 * outcome to every verdict recorded under that goal, so naming a tree's root
 * labels the whole tree.
 *
 * The outcome is ground truth from OUTSIDE the factory — a human operator's
 * merge/rejection of the PR, or a verdict confirming/refuting a judged criterion.
 * It is never produced by an eval; this command is how a human delivers it. The
 * control plane labels the pull requests it watches by itself (ADR-066).
 *
 * Argument parsing is dependency-free (no yargs). This module owns the command's
 * behavior; scripts/corellia.ts is a thin dispatcher that hands it argv.
 */

import type { EventStore } from '../contract/events.js';
import type { LogsConsole } from './logs-cli.js';

const OUTCOMES = ['merged', 'rejected', 'confirmed', 'refuted'] as const;
export type LabelOutcome = (typeof OUTCOMES)[number];

export interface LabelArgs {
  /** The goal the outcome is about: a tree's root, or one goal inside it. */
  tree: string | undefined;
  /** The exogenous outcome. */
  outcome: LabelOutcome | undefined;
  /** Who/what delivered the label; defaults to `operator`. */
  source: string;
  /** Optional free-text context. */
  note: string | undefined;
  /** A JSONL log to label instead of the daemon's own store. */
  path: string | undefined;
  /** A malformed-argument message, when parsing failed. */
  error: string | undefined;
}

function isOutcome(value: string): value is LabelOutcome {
  return (OUTCOMES as readonly string[]).includes(value);
}

/**
 * Parse `label` argv (everything after the subcommand):
 *   label <tree> <outcome> [--note <s>] [--source <s>] [<path>]
 * The first two positionals are the tree ref and the outcome; a third positional
 * is the store path. Flags may appear anywhere.
 */
export function parseLabelArgs(argv: readonly string[]): LabelArgs {
  let source = 'operator';
  let note: string | undefined;
  let path: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--note':
        note = argv[++i];
        break;
      case '--source':
        source = argv[++i] ?? source;
        break;
      default:
        if (arg !== undefined && !arg.startsWith('-')) positional.push(arg);
        break;
    }
  }

  const [tree, outcomeRaw, pathArg] = positional;
  path = pathArg;

  if (tree === undefined || outcomeRaw === undefined) {
    return blank(`usage: corellia label <tree> <${OUTCOMES.join('|')}> [--note <s>] [--source <s>] [<path>]`);
  }
  if (!isOutcome(outcomeRaw)) {
    return blank(`corellia label: unknown outcome "${outcomeRaw}" — expected one of ${OUTCOMES.join(', ')}`);
  }

  const parsed: LabelArgs = { tree, outcome: outcomeRaw, source, note, path, error: undefined };
  return parsed;
}

function blank(error: string): LabelArgs {
  return { tree: undefined, outcome: undefined, source: 'operator', note: undefined, path: undefined, error };
}

/** Opens the log a command works on: the named JSONL file, else the daemon's own store. */
export type OpenEventLog = (path: string | undefined) => { store: EventStore; close(): Promise<void> };

/**
 * Run the `label` command: append one `golden-label` event to the opened log and
 * close it. `openLog` comes from the dispatcher, so every command that writes to
 * the log selects its store the same way. `now` is injectable for tests.
 */
export async function runLabel(
  args: LabelArgs,
  io: LogsConsole,
  openLog: OpenEventLog,
  now: () => number = Date.now,
): Promise<{ code: number }> {
  if (args.error !== undefined) {
    io.error(args.error);
    return { code: 2 };
  }
  if (args.tree === undefined || args.outcome === undefined) {
    io.error('corellia label: missing tree or outcome');
    return { code: 2 };
  }

  const { store, close } = openLog(args.path);
  try {
    await store.append({
      type: 'golden-label',
      at: now(),
      goalId: args.tree,
      outcome: args.outcome,
      source: args.source,
      ...(args.note !== undefined ? { note: args.note } : {}),
    });
  } finally {
    await close();
  }

  io.log(`labeled ${args.tree} → ${args.outcome} (source: ${args.source})${args.note ? ` — ${args.note}` : ''}`);
  return { code: 0 };
}
