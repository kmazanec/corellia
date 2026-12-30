/**
 * Where a job's work ended up: the branches it worked on, the commits and pull
 * requests that came of them, and the files it changed against its base.
 */

import type { FactoryEvent } from '../../factory.js';
import { capLine, capLines, capList, type CappedList } from './capped.js';
import { carriers } from './emissions.js';
import { reviewOf } from './payloads.js';

const MAX_CHANGED = 500;
const MAX_COMMITS = 100;
const MAX_BRANCHES = 50;
const MAX_PULL_REQUESTS = 20;

export interface Branch {
  name: string;
  /** `collected`: finished and committed. `kept`: stopped, its files left on the worker's disk. */
  state: 'open' | 'collected' | 'kept';
  /** Why the worktree was kept. */
  reason: string | null;
  commits: CappedList<string>;
  pushed: boolean;
  /** As the log has them. A link is for whoever renders one to check. */
  pullRequests: string[];
}

export interface ChangedFile {
  path: string;
  /** Null when the job recorded only which files it touched. */
  change: { status: 'added' | 'modified' | 'deleted' | 'renamed'; additions: number; deletions: number } | null;
  inScope: boolean;
  /** The goal whose artifact holds the file's content, when one does. */
  goalId: string | null;
}

export interface Changes {
  files: CappedList<ChangedFile>;
  /** Files whose exports or schema other modules rely on. */
  contracts: string[];
  tests: { casesAdded: number; casesRemoved: number; removedCases: string[] } | null;
}

export function branches(events: readonly FactoryEvent[]): CappedList<Branch> {
  const byName = new Map<string, Branch>();
  const open = (name: string): Branch => {
    const branch = byName.get(name) ?? { name, state: 'open', reason: null, commits: { items: [], total: 0 }, pushed: false, pullRequests: [] };
    byName.set(name, branch);
    return branch;
  };
  for (const e of events) {
    switch (e.type) {
      case 'worktree-created':
        Object.assign(open(e.branch), { state: 'open', reason: null });
        break;
      case 'worktree-collected':
        Object.assign(open(e.branch), { state: 'collected', reason: null, commits: capList(e.commits, MAX_COMMITS, capLine) });
        break;
      case 'worktree-preserved':
        Object.assign(open(e.branch), { state: 'kept', reason: capLine(e.reason) });
        break;
      case 'branch-pushed':
        open(e.branch).pushed = true;
        break;
      case 'pr-opened': {
        const { pullRequests } = open(e.branch);
        const url = capLine(e.url);
        if (!pullRequests.includes(url)) pullRequests.push(url);
        break;
      }
    }
  }
  return capList([...byName.values()], MAX_BRANCHES, (branch) => ({ ...branch, name: capLine(branch.name), pullRequests: branch.pullRequests.slice(0, MAX_PULL_REQUESTS) }));
}

/** What the job changed, from its review manifest or, without one, the list of files it touched. */
export function changes(events: readonly FactoryEvent[]): Changes | null {
  const manifest = events.filter((e) => e.type === 'review-manifest').at(-1);
  const touched = events.filter((e) => e.type === 'files-touched').at(-1);
  if (manifest === undefined && touched === undefined) return null;
  const holder = carriers(events);
  const line = (path: string, inScope: boolean, change: ChangedFile['change']): ChangedFile => ({ path: capLine(path), change, inScope, goalId: holder.get(path) ?? null });
  if (manifest === undefined) {
    return { files: capList(touched!.files, MAX_CHANGED, (f) => line(f.path, f.inScope, null)), contracts: [], tests: null };
  }
  const { files, contracts, tests } = reviewOf(manifest);
  return {
    files: capList(files, MAX_CHANGED, ({ path, inScope, status, additions, deletions }) => line(path, inScope, { status, additions, deletions })),
    contracts: capLines(contracts),
    tests: tests && { casesAdded: tests.casesAdded, casesRemoved: tests.casesRemoved, removedCases: capLines(tests.removedCases.map((c) => `${c.path}: ${c.name}`)) },
  };
}
