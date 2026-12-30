/**
 * What a revision of a pull request is held to (ADR-066): the first delivery's
 * acceptance criteria, together with the ones written for what a reviewer asks now.
 *
 * A carried criterion falls away only when the author of the new ones names the
 * reviewer's comment that overrules it. A failing check or a conflict is a reason to
 * do more work, never to be held to less. The rule is applied here, on the parsed
 * checklist, whatever the author was told.
 */

import type { DeterministicCheck } from '../contract/goal-type.js';
import type { Goal } from '../contract/goal.js';
import type { RevisePrSpec } from '../contract/pull-request.js';
import type { Artifact } from '../contract/report.js';
import { parseAcceptanceCriteria, type AcceptanceCriterion } from './acceptance-criteria.js';
import { unusedId } from './commission-checks.js';
import { extractArtifactPayload } from './knowledge-checks.js';
import { revisionCheckIds, revisionOf } from './revise-pr-spec.js';

/** A carried criterion the author says a reviewer's item overrules. */
export interface Overrule {
  criterion: string;
  item: string;
}

export interface HeldCriteria {
  criteria: AcceptanceCriterion[];
  /** The ids of those the first delivery was already held to. */
  carried: ReadonlySet<string>;
  /** Those of the carried that the pull request does not meet yet. */
  owed: ReadonlySet<string>;
  /** The carried ones that fell away, each with the comment that overrules it. */
  overruled: { criterion: AcceptanceCriterion; item: string }[];
}

/** What a round of `goal` is held to, given the checklist its author wrote, if one has. */
export function criteriaHeldTo(goal: Pick<Goal, 'type' | 'spec'>, artifact: Artifact | null): HeldCriteria {
  const parsed = parseAcceptanceCriteria(artifact);
  const authored = parsed.ok ? parsed.criteria : [];
  const revision = revisionOf(goal);
  if (revision === null) return { criteria: authored, carried: new Set(), owed: new Set(), overruled: [] };

  const claims = parsed.ok && artifact !== null ? overrulesIn(artifact).filter((claim) => overruleProblem(claim, revision) === null) : [];
  const overruled = revision.criteria.flatMap((criterion) => {
    const claim = claims.find((candidate) => candidate.criterion === criterion.id);
    return claim === undefined ? [] : [{ criterion, item: claim.item }];
  });
  const kept = revision.criteria.filter((criterion) => !overruled.some((gone) => gone.criterion === criterion));
  return {
    criteria: [...kept, ...withOwnIds(authored, [...revision.criteria.map(({ id }) => id), ...revisionCheckIds(revision)])],
    carried: new Set(kept.map((criterion) => criterion.id)),
    owed: new Set(kept.map((criterion) => criterion.id).filter((id) => revision.unmet?.includes(id))),
    overruled,
  };
}

/** Refuses a checklist that drops a carried criterion without a reviewer's comment to show for it. */
export const overrulesGrounded: DeterministicCheck = {
  name: 'overrules-grounded',
  async run(_goal, artifact, ctx) {
    const claims = artifact === null ? [] : overrulesIn(artifact);
    if (claims.length === 0) return { ok: true, detail: 'Nothing is overruled.' };
    const revision = ctx?.revision?.spec;
    const problems = claims.flatMap((claim) => overruleProblem(claim, revision) ?? []);
    if (problems.length === 0) return { ok: true, detail: `Every overruled criterion names a reviewer's comment.` };
    return {
      ok: false,
      detail: `The checklist overrules what it may not: ${problems.join('; ')}.`,
      prescription:
        `${problems.join('; ')}. Leave those entries out of "overruled": the criteria they name are still held. ` +
        'Only a comment by a reviewer that asks for something a carried criterion forbids can overrule it.',
    };
  },
};

function overruleProblem({ criterion, item }: Overrule, revision: RevisePrSpec | undefined): string | null {
  if (revision === undefined) return `"${criterion}" cannot be overruled, because this work carries no earlier criteria`;
  if (!revision.criteria.some(({ id }) => id === criterion)) return `"${criterion}" is not a carried criterion`;
  const named = revision.items.find(({ id }) => id === item);
  if (named === undefined) return `"${item}", said to overrule "${criterion}", is not an item of this revision`;
  if (named.kind !== 'comment') return `"${item}" is a ${named.kind}, and only a reviewer's comment can overrule "${criterion}"`;
  return null;
}

/** The checklist's `overruled` entries that have the shape of one. */
function overrulesIn(artifact: Artifact): Overrule[] {
  let value: unknown;
  try {
    value = JSON.parse(extractArtifactPayload(artifact) ?? '');
  } catch {
    return [];
  }
  const entries = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['overruled'] : undefined;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry: unknown) => {
    const { criterion, item } = (entry ?? {}) as Partial<Record<keyof Overrule, unknown>>;
    return typeof criterion === 'string' && typeof item === 'string' ? [{ criterion, item }] : [];
  });
}

/** The authored criteria, none under an id that something else has or had: the log tells checks apart by id. */
function withOwnIds(authored: AcceptanceCriterion[], others: readonly string[]): AcceptanceCriterion[] {
  const taken = new Set(others);
  return authored.map((criterion) => {
    const id = unusedId(criterion.id, taken);
    taken.add(id);
    return id === criterion.id ? criterion : { ...criterion, id };
  });
}
