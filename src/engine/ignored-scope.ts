/**
 * Refuse a tree whose scope git ignores.
 *
 * Git is the factory's delivery path: rounds commit, judges read the changed
 * files, and a PR carries the branch. A file under a gitignored path is
 * invisible to all three, so a goal scoped there spends its whole budget on work
 * that no judge can see and no commit can hold. The scope is checked before the
 * worktree opens, while the refusal is still free.
 */

import { spawnSync } from 'node:child_process';

import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Report } from '../contract/report.js';
import { blockedReport } from './reports.js';

/** The entries of `scope` that `repoRoot`'s ignore rules exclude from git. */
export function ignoredScope(repoRoot: string, scope: string[]): string[] {
  if (scope.length === 0) return [];
  // Exit 0: some paths are ignored (printed). Exit 1: none are. Anything else
  // means git cannot answer (not a repo), which is not evidence of a problem.
  const result = spawnSync('git', ['-C', repoRoot, 'check-ignore', '--no-index', '-z', '--stdin'], {
    input: scope.join('\0'),
    encoding: 'utf-8',
  });
  if (result.status !== 0) return [];
  return result.stdout.split('\0').filter((path) => path.length > 0);
}

/** The blocked report for a goal scoped to ignored paths, evented; null when the scope is deliverable. */
export async function refuseIgnoredScope(params: {
  goal: Goal;
  repoRoot: string;
  store: EventStore;
  now: () => number;
}): Promise<Report | null> {
  const ignored = ignoredScope(params.repoRoot, params.goal.scope);
  if (ignored.length === 0) return null;
  const report = blockedReport(
    `Scope is ignored by git: ${ignored.join(', ')}. Work there can never be committed, judged, or delivered. ` +
      'Choose a scope git tracks, or remove the ignore rule.',
  );
  await params.store.append({ type: 'emitted', at: params.now(), goalId: params.goal.id, report });
  return report;
}
