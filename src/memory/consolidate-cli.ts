/**
 * `corellia consolidate` — merge memories that say the same thing.
 *
 *   consolidate                      every namespace that is due.
 *   consolidate --list               what each namespace holds and whether it is
 *                                    due. Runs no model.
 *   consolidate --layer <l> [--namespace <n>]
 *                                    the matching namespaces, due or not.
 *
 * scripts/corellia.ts dispatches argv here.
 */

import type { EventStore } from '../contract/events.js';
import type { LogsConsole } from '../eventlog/logs-cli.js';
import { consolidateStore, type ConsolidationDeps, type ConsolidationOutcome } from './consolidate.js';
import { CONSOLIDATE_AFTER, namespaceStates, type NamespaceState } from './consolidation-due.js';
import { describeNamespace } from './ledger.js';

export interface ConsolidateArgs {
  list: boolean;
  layer: string | undefined;
  namespace: string | undefined;
  /** The first argument that was not understood. */
  unknown: string | undefined;
}

export function parseConsolidateArgs(argv: readonly string[]): ConsolidateArgs {
  const args: ConsolidateArgs = { list: false, layer: undefined, namespace: undefined, unknown: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--list') args.list = true;
    else if (arg === '--layer') args.layer = argv[++i];
    else if (arg === '--namespace') args.namespace = argv[++i];
    else args.unknown ??= arg;
  }
  return args;
}

/**
 * Run `corellia consolidate` over the stores memory is kept in. `connect` builds
 * what a run needs and is called only when there is something to run, so listing
 * and an idle pass need no key.
 */
export async function runConsolidate(
  args: ConsolidateArgs,
  stores: readonly EventStore[],
  connect: () => ConsolidationDeps,
  io: LogsConsole,
): Promise<number> {
  if (args.unknown !== undefined) {
    io.error(`corellia consolidate: unknown argument "${args.unknown}"`);
    io.error('  usage: corellia consolidate [--list] [--layer project|type|global] [--namespace <name>]');
    return 2;
  }
  const named = args.layer !== undefined || args.namespace !== undefined;
  const matches = (state: NamespaceState): boolean =>
    (args.layer === undefined || state.layer === args.layer) &&
    (args.namespace === undefined || state.namespace === args.namespace);
  const wanted = (state: NamespaceState): boolean => matches(state) && (named || state.due) && state.active >= 2;

  const distinct = [...new Set(stores)];
  const states = (await Promise.all(distinct.map(async (store) => namespaceStates(await store.list())))).flat();
  if (args.list) return listStates(states.filter(matches), io);
  if (!states.some(wanted)) {
    io.log(named ? 'No matching namespace holds two memories to merge.' : 'No namespace is due for consolidation.');
    return 0;
  }

  const deps = connect();
  let blocked = false;
  for (const store of distinct) {
    for (const outcome of await consolidateStore(store, deps, wanted)) {
      reportOutcome(outcome, io);
      blocked ||= outcome.blockers.length > 0;
    }
  }
  return blocked ? 1 : 0;
}

function listStates(states: readonly NamespaceState[], io: LogsConsole): number {
  if (states.length === 0) io.log('Nothing is remembered yet.');
  for (const state of states) {
    const due = state.due ? 'due' : `not due (${state.accrued} of ${CONSOLIDATE_AFTER} new)`;
    io.log(`  ${describeNamespace(state)}: ${state.active} in force, ${due}`);
  }
  return 0;
}

function reportOutcome(outcome: ConsolidationOutcome, io: LogsConsole): void {
  io.log(`${describeNamespace(outcome)}: ${outcome.before} memories → ${outcome.after}  (goal ${outcome.goalId})`);
  for (const { pointer, reason, supersededBy } of outcome.retired) {
    io.log(`  retired ${pointer.id} (${reason}${supersededBy !== undefined ? ` into ${supersededBy}` : ''})`);
  }
  if (outcome.unread > 0) io.log(`  ${outcome.unread} memories did not fit in this run; run it again to reach them`);
  for (const blocker of outcome.blockers) io.error(`  blocked: ${blocker}`);
}
