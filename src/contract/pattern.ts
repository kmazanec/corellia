/**
 * The split-memo flywheel: the factory's record of which decompositions work.
 * A memo binds one shape of goal to one shape of split and counts how the trees
 * that used it ended, so good splits compound into reusable suggestions.
 *
 * Two trust planes meet here. Facts decay — a project memory dies with its
 * artifact and is evicted on repeated failure. Structure versions — a split
 * that worked is not discarded when it later fails; its record turns against it.
 * So a memo's `status` is not earned by success count: promotion to `trusted` is
 * a human signoff, the authority gap the machine cannot close on its own.
 *
 * One store serves every worker, and the repos those workers build belong to
 * different owners. A memo therefore holds no words from any goal: only the
 * names of goal types, their order, and counts.
 */

import type { Decision } from './decision.js';

/** One step of a split: children of one goal type that wait for the same steps. */
export interface SplitStep {
  /** The goal type of the children in this step. */
  type: string;
  /** Whether the step has several children working side by side. */
  many: boolean;
  /** The earlier steps this one waits for, by position, counted from zero. */
  after: number[];
}

/**
 * One memo: a goal shape, a split, and its track record. A shape that has been
 * split in several ways has one memo for each, so a better split takes over
 * without the other losing its record, and a signature covers exactly the split
 * the person saw.
 */
export interface SplitMemo {
  /**
   * The memo's key, `<goal shape> => <steps>`. It is the whole pattern in one
   * string: what the log records, what a person signs, and what a store keeps.
   */
  shape: string;
  /**
   * The decision of one goal that used this split, when the memo was read back
   * from the event log. No store keeps it, because it holds that goal's words.
   */
  decision?: Extract<Decision, { kind: 'split' }>;
  /**
   * Trust plane:
   * - `provisional` — surfaced as evidence to weigh, never a command.
   * - `trusted`     — human-signed-off; a split of this shape follows it. The authority gap.
   */
  status: 'provisional' | 'trusted';
  /** How many finished trees used this split. */
  uses: number;
  /** How many of those trees delivered. */
  successes: number;
  /** How many of those trees failed. */
  failures: number;
}

/** A memo whose key has been read: what the factory offers a goal of its shape. */
export interface SplitPattern extends Omit<SplitMemo, 'decision'> {
  /** The shape of goal this split was used for. */
  goalShape: string;
  /** The split itself, in the order its steps run. */
  steps: SplitStep[];
}

/**
 * The store of split memos: read on decide to suggest a known-good split, and
 * written when a tree ends to score the split it used. Promotion is a separate,
 * human-gated operation: structure versions rather than decays.
 */
export interface PatternStore {
  /**
   * The split to offer a goal of this shape, or null when no split has delivered
   * more trees than it has failed. A signed split comes before an unsigned one,
   * then the better record wins.
   */
  match(goalShape: string): Promise<SplitPattern | null>;
  /** The memo with exactly this key, whatever its record, or null. */
  find(shape: string): Promise<SplitMemo | null>;
  /**
   * Count one finished tree for the memo with this key, creating it as
   * `provisional` on first sight. Rejects a string that is not a memo key, so no
   * other text can enter the store.
   */
  record(shape: string, outcome: 'success' | 'failure'): Promise<void>;
  /** Move the memo with this key to a trust plane — the human-signoff promotion path. */
  promote(shape: string, to: 'provisional' | 'trusted'): Promise<void>;
  /** Every recorded memo, ordered by key, for surfacing and audit. */
  list(): Promise<SplitMemo[]>;
}
