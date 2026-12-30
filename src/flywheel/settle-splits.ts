/**
 * Counting the splits a tree used, once the tree is over.
 *
 * A split is noted when its own children are done, and counted only after the root
 * has ended, because work the children call finished can still be refused there.
 *
 *   - It counts for the pattern when its own part and the whole tree delivered.
 *   - It counts against the pattern when its own part failed. For the root's
 *     split, that part is the whole tree.
 *   - A split whose own part was fine in a tree that failed elsewhere proves
 *     nothing either way, and neither does a failure while the tree waits for a
 *     person's answer.
 *
 * Each pattern is counted once per tree however many goals in it used the split,
 * so one large tree cannot stand in for a track record.
 */

import type { EventStore } from '../contract/events.js';
import type { PatternStore } from '../contract/pattern.js';

/** A split whose children have all reported. */
export interface FinishedSplit {
  goalId: string;
  /** The memo key of the split. */
  pattern: string;
  /** Whether the goal that split came back without a blocker. */
  delivered: boolean;
}

export async function settleSplits(params: {
  splits: readonly FinishedSplit[];
  rootGoalId: string;
  treeDelivered: boolean;
  /** When the tree began, which sets its events apart from an earlier run of the same goal. */
  startedAt: number;
  patterns: PatternStore | undefined;
  store: EventStore;
  now: () => number;
}): Promise<void> {
  const { patterns, store, now, rootGoalId } = params;
  if (patterns === undefined || params.splits.length === 0) return;

  // The tree has already ended, so a record that cannot be written costs it nothing.
  try {
    const counted = onePerPattern(params.splits, (split) => outcomeOf(split, params));
    const undecided = counted.some(({ outcome }) => outcome === 'failure') && (await waitsForPerson(params));
    for (const { split, outcome } of counted) {
      if (outcome === 'failure' && undecided) continue;
      await patterns.record(split.pattern, outcome);
      await store.append({ type: 'pattern-recorded', at: now(), goalId: split.goalId, shape: split.pattern, outcome });
    }
  } catch (err) {
    console.warn(
      `[corellia] could not count the splits of ${rootGoalId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

type Outcome = 'success' | 'failure';

function outcomeOf(
  split: FinishedSplit,
  tree: { rootGoalId: string; treeDelivered: boolean },
): Outcome | null {
  if (!split.delivered) return 'failure';
  if (tree.treeDelivered) return 'success';
  return split.goalId === tree.rootGoalId ? 'failure' : null;
}

/** The outcome to count for each pattern. One failure in the tree outweighs its successes. */
function onePerPattern(
  splits: readonly FinishedSplit[],
  outcomeFor: (split: FinishedSplit) => Outcome | null,
): { split: FinishedSplit; outcome: Outcome }[] {
  const counted = new Map<string, { split: FinishedSplit; outcome: Outcome }>();
  for (const split of splits) {
    const outcome = outcomeFor(split);
    if (outcome !== null && counted.get(split.pattern)?.outcome !== 'failure') {
      counted.set(split.pattern, { split, outcome });
    }
  }
  return [...counted.values()];
}

/** Whether a goal of this tree was parked, so its work may still be finished once a person answers. */
async function waitsForPerson(tree: { rootGoalId: string; startedAt: number; store: EventStore }): Promise<boolean> {
  const blocked = await tree.store.list({ type: 'blocked' });
  return blocked.some(
    (event) =>
      event.type === 'blocked' &&
      event.resolution === 'park' &&
      event.at >= tree.startedAt &&
      (event.goalId === tree.rootGoalId || event.goalId.startsWith(`${tree.rootGoalId}/`)),
  );
}
