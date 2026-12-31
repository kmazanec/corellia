import { RECORDED_BRIEF_MS } from '../contract/decision.js';
import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Registry } from '../contract/goal-type.js';
import type { Report } from '../contract/report.js';
import { revisionOf } from '../library/revise-pr-spec.js';
import { blockedReport } from './reports.js';
import { unansweredItems } from './revision/answers.js';
import { secretValueRefusal } from './secret-gate.js';
import { offOwnBranch, treeDiffWithinScope } from './worktree.js';

export async function applyRootEmissionGate(params: {
  goal: Goal;
  report: Report;
  worktree: { root: string; baseSha: string; branch: string };
  registry: Registry;
  store: EventStore;
  now: () => number;
}): Promise<Report> {
  if (params.report.blockers.length > 0) return withholdPartialDelivery(params);

  const diff = treeDiffWithinScope(
    params.worktree.root,
    params.worktree.baseSha,
    params.goal.scope,
  );
  if (diff.unreadable !== undefined) {
    return blockRootEmission({
      goal: params.goal,
      store: params.store,
      now: params.now,
      reason: `Tree emission refused: ${diff.unreadable}, so its scope could not be checked and nothing may ship.`,
    });
  }
  const rootKind = params.registry.has(params.goal.type)
    ? params.registry.get(params.goal.type).kind
    : undefined;
  const artifactHasFiles =
    params.report.artifact?.kind === 'files' &&
    (params.report.artifact.files?.length ?? 0) > 0;

  const revision = revisionOf(params.goal);
  const unanswered = revision === null ? [] : await unansweredItems(params.goal.id, revision, params.store);
  if (unanswered.length > 0) {
    return blockRootEmission({
      goal: params.goal,
      store: params.store,
      now: params.now,
      reason: `The revision ended with no answer to ${unanswered.map(({ id }) => id).join(', ')}.`,
    });
  }

  // A revision that has answered everything has delivered, whether or not it changed anything (ADR-066).
  if (revision === null && diff.ok && rootKind === 'make' && diff.changedCount === 0 && !artifactHasFiles) {
    return blockRootEmission({
      goal: params.goal,
      store: params.store,
      now: params.now,
      reason:
        `Hollow emit: "${params.goal.type}" reported success but produced NO change within ` +
        `scope (${params.goal.scope.join(', ') || '(none)'}). A make goal must deliver a real ` +
        `worktree change or a files artifact; its children emitted text/PR calls ` +
        `without writing the product.`,
    });
  }

  if (!diff.ok) {
    return blockRootEmission({
      goal: params.goal,
      store: params.store,
      now: params.now,
      reason: `Scope insufficiency at tree emission: ${
        diff.scopeInsufficiency ?? 'diff exceeds declared scope'
      }`,
    });
  }

  const refusal = shippingRefusal(params.worktree);
  if (refusal !== null) {
    return blockRootEmission({
      goal: params.goal,
      store: params.store,
      now: params.now,
      reason: `Tree emission refused: ${refusal}`,
    });
  }

  return params.report;
}

/** Why the tree must stay in its worktree whatever its scope, or null. */
function shippingRefusal(worktree: { root: string; baseSha: string; branch: string }): string | null {
  return offOwnBranch(worktree.root, worktree.branch) ?? secretValueRefusal(worktree);
}

/**
 * A blocked tree may still ship the part that is green. A reason to refuse that part
 * becomes a root-level blocker, which holds the whole tree back as salvage.
 */
async function withholdPartialDelivery(params: {
  goal: Goal;
  report: Report;
  worktree: { root: string; baseSha: string; branch: string };
  store: EventStore;
  now: () => number;
}): Promise<Report> {
  if (params.report.partialDelivery === undefined) return params.report;
  const refusal = shippingRefusal(params.worktree);
  if (refusal === null) return params.report;
  const reason = `Tree emission refused: ${refusal}`;
  await blockRootEmission({ goal: params.goal, store: params.store, now: params.now, reason });
  return { ...params.report, blockers: [reason, ...params.report.blockers] };
}

async function blockRootEmission(params: {
  goal: Goal;
  store: EventStore;
  now: () => number;
  reason: string;
}): Promise<Report> {
  await params.store.append({
    type: 'blocked',
    at: params.now(),
    goalId: params.goal.id,
    brief: {
      question: params.reason,
      options: ['deny', 'park', 'bounce'],
      links: [params.goal.id],
      deadlineMs: RECORDED_BRIEF_MS,
      onTimeout: 'deny',
    },
    resolution: 'deny',
  });
  return blockedReport(params.reason);
}
