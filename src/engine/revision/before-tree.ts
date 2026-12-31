/**
 * What can end a revision before it opens a tree (ADR-066): it has answered
 * everything already, the pull request is over, or nobody has fetched it. A tree
 * for the last would start at the default branch, which is not that work.
 */

import type { EventStore } from '../../contract/events.js';
import type { Goal } from '../../contract/goal.js';
import type { Report } from '../../contract/report.js';
import { revisePrInput, revisionOf } from '../../library/revise-pr-spec.js';
import { withdrawnBecause } from '../../pull-requests/withdrawn.js';
import type { SandboxConfig } from '../assembly.js';
import { blockedReport, buildReport } from '../reports.js';
import { operatorGitToken } from '../git-token.js';
import { realFetchTransport } from '../pr-tools.js';
import { unansweredItems } from './answers.js';
import { whyNotNow } from './still-open.js';

/** The report of a revision that needs no tree, evented; null when it needs one, and for any other goal. */
export async function endedBeforeTree(params: {
  goal: Goal;
  sandbox: Pick<SandboxConfig, 'prBoundary' | 'revision'>;
  store: EventStore;
  now: () => number;
}): Promise<Report | null> {
  const { goal, store, now } = params;
  if (goal.type !== 'revise-pr') return null;
  const report = await reportOf(params);
  if (report !== null) await store.append({ type: 'emitted', at: now(), goalId: goal.id, report });
  return report;
}

async function reportOf({ goal, sandbox, store }: Parameters<typeof endedBeforeTree>[0]): Promise<Report | null> {
  const spec = revisionOf(goal);
  if (spec === null) return blockedReport(`This revision does not say what to revise: ${revisePrInput(goal.spec)}`);
  if ((await unansweredItems(goal.id, spec, store)).length === 0) {
    return buildReport({ kind: 'text', text: `Every item on ${spec.pullRequest.url} has been answered already.` });
  }
  const { revision, prBoundary } = sandbox;
  if (revision !== undefined && prBoundary !== undefined) {
    const { repoSlug: repo, gitToken = operatorGitToken(), fetchTransport = realFetchTransport } = prBoundary;
    const notNow = await whyNotNow(spec.pullRequest, { store, repo, gitToken, fetchTransport });
    // An answer that did not come is asked for again before anything is pushed.
    return notNow?.over ? blockedReport(withdrawnBecause(notNow.because)) : null;
  }
  return blockedReport(`${spec.pullRequest.url} cannot be revised here: its branch was not fetched, or there is nowhere to push it back to.`);
}
