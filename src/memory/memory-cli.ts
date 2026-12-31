/**
 * `corellia memory` — what the factory remembers, and the conflicts only a person
 * can settle.
 *
 *   memory [list] [--retired]   memories in force, or those retired and why.
 *   memory conflicts            conflicts waiting on a decision.
 *   memory resolve <id> --keep candidate|existing --by <name>
 *                               settle one. The decision is signed and logged.
 *
 * scripts/corellia.ts dispatches argv here.
 */

import type { EventStore } from '../contract/events.js';
import type { LogsConsole } from '../eventlog/logs-cli.js';
import { OPERATOR_GOAL_ID } from '../eventlog/patterns-cli.js';
import { openConflicts, settleConflict } from './conflicts.js';
import { describeNamespace, foldMemoryLedger, type MemoryLedger } from './ledger.js';

export interface MemoryArgs {
  action: 'list' | 'conflicts' | 'resolve' | undefined;
  id: string | undefined;
  keep: string | undefined;
  by: string | undefined;
  retired: boolean;
}

const USAGE = [
  '  usage: corellia memory [list] [--retired]',
  '         corellia memory conflicts',
  '         corellia memory resolve <id> --keep candidate|existing --by <name>',
];

export function parseMemoryArgs(argv: readonly string[]): MemoryArgs {
  const args: MemoryArgs = { action: 'list', id: undefined, keep: undefined, by: undefined, retired: false };
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--keep') args.keep = argv[++i];
    else if (arg === '--by') args.by = argv[++i];
    else if (arg === '--retired') args.retired = true;
    else words.push(arg);
  }
  const [action, id] = words;
  if (action !== undefined) args.action = isAction(action) ? action : undefined;
  args.id = id;
  return args;
}

/** Run `corellia memory` over the stores memory is kept in. */
export async function runMemory(
  args: MemoryArgs,
  stores: readonly EventStore[],
  io: LogsConsole,
  now: () => number = Date.now,
): Promise<number> {
  switch (args.action) {
    case 'list':
      return listMemories(await foldAll(stores), args.retired, io);
    case 'conflicts':
      return listConflicts(await foldAll(stores), io);
    case 'resolve':
      return resolveConflict(args, stores, io, now);
    case undefined:
      io.error('corellia memory: unknown action');
      for (const line of USAGE) io.error(line);
      return 2;
  }
}

function listMemories(ledgers: readonly MemoryLedger[], retired: boolean, io: LogsConsole): number {
  const lines = retired
    ? ledgers.flatMap((ledger) =>
        ledger.retired.map((gone) => {
          const heir = gone.supersededBy !== undefined ? ` → ${gone.supersededBy}` : '';
          return `  ${gone.pointer.id}  [${describeNamespace(gone.pointer)}] ${gone.reason}${heir}\n    ${gone.pointer.content}`;
        }),
      )
    : ledgers.flatMap((ledger) =>
        ledger.active.map(
          ({ pointer, successes, failures }) =>
            `  ${pointer.id}  [${describeNamespace(pointer)}] ${pointer.provenance}, helped ${successes}, failed ${failures}\n    ${pointer.content}`,
        ),
      );
  if (lines.length === 0) io.log(retired ? 'No memory has been retired.' : 'Nothing is remembered yet.');
  for (const line of lines) io.log(line);
  return 0;
}

function listConflicts(ledgers: readonly MemoryLedger[], io: LogsConsole): number {
  const conflicts = ledgers.flatMap(openConflicts);
  if (conflicts.length === 0) {
    io.log('No memory conflict is waiting on a decision.');
    return 0;
  }
  for (const { candidate, existing, reason } of conflicts) {
    io.log(`  ${candidate.id}  [${describeNamespace(candidate)}] ${reason}`);
    io.log(`    candidate: ${candidate.content}`);
    io.log(`    existing (${existing.pointer.provenance}): ${existing.pointer.content}`);
  }
  io.log('');
  io.log('  Decide with: corellia memory resolve <id> --keep candidate|existing --by <name>');
  return 0;
}

async function resolveConflict(
  args: MemoryArgs,
  stores: readonly EventStore[],
  io: LogsConsole,
  now: () => number,
): Promise<number> {
  const { id, keep, by } = args;
  if (id === undefined || (keep !== 'candidate' && keep !== 'existing') || by === undefined || by.length === 0) {
    io.error('corellia memory resolve: an id, --keep candidate|existing, and --by <name> are required');
    for (const line of USAGE) io.error(line);
    return 2;
  }
  for (const store of new Set(stores)) {
    const result = await settleConflict({ store, candidateId: id, keep, by, goalId: OPERATOR_GOAL_ID, now });
    if (!result.ok) continue;
    io.log(`Kept ${result.kept}, decided by ${by}.`);
    return 0;
  }
  io.error(`corellia memory resolve: no open conflict holds "${id}"`);
  io.error('  run `corellia memory conflicts` to list them');
  return 1;
}

async function foldAll(stores: readonly EventStore[]): Promise<MemoryLedger[]> {
  return Promise.all([...new Set(stores)].map(async (store) => foldMemoryLedger(await store.list())));
}

function isAction(word: string): word is 'list' | 'conflicts' | 'resolve' {
  return word === 'list' || word === 'conflicts' || word === 'resolve';
}
