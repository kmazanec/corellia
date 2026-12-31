/**
 * Where a job's work ended up: the branches it worked on, the commits and pull
 * requests that came of them, and the files it changed against its base.
 */

import type { FactoryEvent } from '../../factory.js';
import { capLine, capLines, capList, type CappedList } from './capped.js';
import { diffState, recordedDiffs, type DiffState } from './diffs.js';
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
  /** Where the file was before a rename. */
  from: string | null;
  /** Null when the job recorded only which files it touched. */
  change: { status: 'added' | 'modified' | 'deleted' | 'renamed'; additions: number; deletions: number } | null;
  inScope: boolean;
  /** The goal whose artifact holds the file's content, when one does. */
  goalId: string | null;
  /** Whether its changed lines can be read, or why not. Null when the job recorded no lines at all. */
  diff: DiffState | null;
}

export interface Changes {
  files: CappedList<ChangedFile>;
  /** Files whose exports or schema other modules rely on. */
  contracts: string[];
  tests: { casesAdded: number; casesRemoved: number; removedCases: string[] } | null;
}

/** A changed file as any of the accounts of it has it. */
type Listed = Pick<ChangedFile, 'path' | 'inScope'> & (NonNullable<ChangedFile['change']> | { status?: undefined });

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

/**
 * What the job changed, from the fullest account there is: the review manifest of
 * work that was gathered, the diff of work that was not, or the list of files touched.
 */
export function changes(events: readonly FactoryEvent[]): Changes | null {
  const manifest = events.filter((e) => e.type === 'review-manifest').at(-1);
  const touched = events.filter((e) => e.type === 'files-touched').at(-1);
  const diffs = recordedDiffs(events);
  if (manifest === undefined && diffs === null && touched === undefined) return null;
  const review = manifest && reviewOf(manifest);
  const files: Listed[] = review?.files ?? diffs?.files ?? touched!.files;
  const holder = carriers(events);
  const diffByPath = new Map(diffs?.files.map((file) => [file.path, file]));
  const line = (file: Listed): ChangedFile => {
    const diff = diffByPath.get(file.path);
    return {
      path: capLine(file.path),
      from: diff?.from === undefined ? null : capLine(diff.from),
      change: file.status === undefined ? null : { status: file.status, additions: file.additions, deletions: file.deletions },
      inScope: file.inScope,
      goalId: holder.get(file.path) ?? null,
      // A very large change lists only its first files' lines.
      diff: diff ? diffState(diff) : diffs && diffs.total > diffs.files.length ? 'record-full' : null,
    };
  };
  const list = capList(files, MAX_CHANGED, line);
  return {
    files: review || !diffs ? list : { ...list, total: diffs.total },
    contracts: review ? capLines(review.contracts) : [],
    tests: review?.tests
      ? { casesAdded: review.tests.casesAdded, casesRemoved: review.tests.casesRemoved, removedCases: capLines(review.tests.removedCases.map((c) => `${c.path}: ${c.name}`)) }
      : null,
  };
}
