/**
 * `corellia trust` / `corellia distrust` / `corellia patterns` — the operator
 * surface for the split-memo flywheel (DESIGN.md "Memoized splits").
 *
 *   patterns            what is ready to sign, with the record behind it, then every
 *                       memo with its trust plane and counts.
 *   trust <key>         promote a memo provisional → trusted. This is the AUTHORITY
 *                       GAP: no eval, recurrence count, or outcome statistic may do
 *                       this on its own (DESIGN.md). It is a deliberate human act,
 *                       recorded with --by provenance in the log.
 *   distrust <key>      demote a memo trusted → provisional. Demotion is deliberate
 *                       too — a signed memo that starts failing is set aside until a
 *                       person decides, and keeps its signature meanwhile.
 *
 * Trust changes append a `pattern-trust-signed` event to the SAME event log the
 * daemon reads, so a restarted daemon (or the next tick, for Pg) sees the new
 * trust plane and holds matching goals to a newly signed split. Argument parsing is
 * dependency-free; scripts/corellia.ts dispatches argv here.
 */

import type { EventStore } from '../contract/events.js';
import type { PatternStore, SplitMemo } from '../contract/pattern.js';
import { promotePatternTrust } from '../engine/pattern-trust.js';
import { readPatternKey, renderSteps } from '../flywheel/pattern-key.js';
import { hasProvenItself, patternsReadyToSign, type PromotionCandidate } from '../flywheel/standing.js';
import type { LogsConsole } from './logs-cli.js';

/** The goalId stamped on operator-initiated trust events — not a real goal. */
export const OPERATOR_GOAL_ID = 'operator:cli';

// ── patterns (what can be signed, and what is on record) ────────────────────

/**
 * Print what a person can act on first, then the whole record. A memo's key is the
 * whole pattern, so it reads as the split it stands for and is what `trust` takes.
 */
export async function runPatternsList(patterns: PatternStore, io: LogsConsole): Promise<number> {
  const memos = await patterns.list();
  if (memos.length === 0) {
    io.log('No split memos recorded yet. Run some goals through the factory first.');
    return 0;
  }

  printReadyToSign(patternsReadyToSign(memos), io);

  const current = memos.filter((memo) => readPatternKey(memo.shape) !== null);
  const unmatched = memos.filter((memo) => readPatternKey(memo.shape) === null);
  if (current.length > 0) {
    printMemos(`${current.length} split memo(s):`, current, io);
    io.log('  Trust a split:        corellia trust "<key>" --by <name>');
    io.log('  Withdraw that trust:  corellia distrust "<key>" --by <name>\n');
  }
  if (unmatched.length > 0) {
    printMemos(
      `${unmatched.length} memo(s) under a key no goal is matched against. They stay on record and are never offered:`,
      unmatched,
      io,
    );
  }
  return 0;
}

function printReadyToSign(candidates: readonly PromotionCandidate[], io: LogsConsole): void {
  if (candidates.length === 0) {
    io.log('\nNothing is ready to sign.');
    return;
  }
  io.log(`\nReady to sign (${candidates.length}):`);
  for (const candidate of candidates) {
    io.log(`\n  Goals of shape  ${candidate.goalShape}`);
    io.log(`  split into      ${renderSteps(candidate.steps)}`);
    io.log(`  record          ${candidate.successes} delivered, ${candidate.failures} failed`);
    if (candidate.replaces !== undefined) {
      io.log(`  outperforms     ${candidate.replaces}, which is signed now`);
    }
    io.log(`  sign it with    corellia trust "${candidate.shape}" --by <name>`);
  }
}

/** The most used first, because their record says the most. */
function printMemos(heading: string, memos: readonly SplitMemo[], io: LogsConsole): void {
  io.log(`\n${heading}\n`);
  io.log('  status       uses  ok  fail  key');
  io.log('  ─────────────────────────────────────────────────────────────');
  for (const m of [...memos].sort((a, b) => b.uses - a.uses)) {
    const setAside = m.status === 'trusted' && !hasProvenItself(m) ? '  ← set aside: it has failed at least as often as it delivered' : '';
    io.log(
      `  ${m.status.padEnd(11)}  ${String(m.uses).padStart(4)}  ${String(m.successes).padStart(2)}  ${String(m.failures).padStart(4)}  ${m.shape}${setAside}`,
    );
  }
  io.log('');
}

// ── trust / distrust (promotion & demotion) ─────────────────────────────────

export interface TrustArgs {
  shape: string | undefined;
  by: string | undefined;
  rationale: string | undefined;
}

/**
 * Parse argv for `trust`/`distrust`: the first non-flag token is the memo's key;
 * `--by <name>` names the human signing off; `--rationale <text>` is optional.
 */
export function parseTrustArgs(argv: readonly string[]): TrustArgs {
  let shape: string | undefined;
  let by: string | undefined;
  let rationale: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--by') {
      by = argv[++i];
    } else if (arg === '--rationale') {
      rationale = argv[++i];
    } else if (arg !== undefined && !arg.startsWith('-') && shape === undefined) {
      shape = arg;
    }
  }

  return { shape, by, rationale };
}

/**
 * Run `trust` or `distrust`. Appends the `pattern-trust-signed` event (via
 * promotePatternTrust, which writes the event before mutating the store) with
 * the signer's name — the authority-gap provenance the design requires. Fails
 * with a clear message when the key is unknown, the split cannot be signed, or
 * `--by` is missing.
 */
export async function runTrust(
  to: 'trusted' | 'provisional',
  args: TrustArgs,
  patterns: PatternStore,
  store: EventStore,
  io: LogsConsole,
  now: () => number = Date.now,
): Promise<number> {
  const verb = to === 'trusted' ? 'trust' : 'distrust';

  if (args.shape === undefined) {
    io.error(`corellia ${verb}: a memo key is required`);
    io.error(`  usage: corellia ${verb} "<key>" --by <name> [--rationale <text>]`);
    io.error('  run `corellia patterns` to list the recorded keys');
    return 2;
  }
  if (args.by === undefined || args.by.length === 0) {
    io.error(`corellia ${verb}: --by <name> is required — trust is a signed human act, not anonymous`);
    return 2;
  }

  const rationale =
    args.rationale ??
    (to === 'trusted'
      ? 'operator promoted via corellia trust'
      : 'operator demoted via corellia distrust');

  const result = await promotePatternTrust({
    patterns,
    store,
    now,
    goalId: OPERATOR_GOAL_ID,
    shape: args.shape,
    to,
    signer: args.by,
    rationale,
  });

  if (!result.ok) {
    io.error(`corellia ${verb}: ${result.reason}`);
    return 1;
  }

  if (!result.changed) {
    io.log(`Memo "${args.shape}" is already ${to} — no change.`);
    return 0;
  }

  const arrow = to === 'trusted' ? 'provisional → trusted' : 'trusted → provisional';
  io.log(`Memo "${args.shape}" ${arrow}, signed off by ${args.by}.`);
  if (to === 'trusted') {
    io.log('From now on a split of a goal of this shape is held to these steps. The brain still writes each child.');
  } else {
    io.log('This split is a suggestion again: the brain may use it, change it, or leave it.');
  }
  return 0;
}
