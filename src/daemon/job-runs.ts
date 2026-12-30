/**
 * Making a claimed job ready to run, for each kind of worker (ADR-053, ADR-064).
 *
 * One engine and one set of stores serve every job the worker takes, so each job
 * is given the parts that are its own first: the keys and token it runs on, the
 * checkout it builds in, and a view of the log that holds only what concerns its
 * repo. All of it is undone when the job lets go, or when a later step fails.
 */

import type { EventStore } from '../contract/events.js';
import type { ClaimedJob } from '../contract/jobs.js';
import { pullRequestOf } from '../engine/job-pull-request.js';
import { Listener, type ImprovementMinter } from '../listener/listener.js';
import type { ReadScope } from '../substrate/pg-read-scope.js';
import { WorkspaceRefusal } from '../workspace/failures.js';
import type { ManagedWorkspaces } from '../workspace/managed-workspaces.js';
import type { JobEngine } from './job-engine.js';
import type { JobRun, OpenJob } from './worker-loop.js';

export interface JobRunDeps {
  jobs: JobEngine;
  store: EventStore;
  /** The store's reads, narrowed to the job's repo while it runs. */
  log: { scopeReads(scope: ReadScope | null): void };
  mintImprovement?: ImprovementMinter | undefined;
}

export interface ManagedRunDeps extends JobRunDeps {
  workspaces: ManagedWorkspaces;
  /** The registered default branch of a repo, or null when it is not registered. */
  defaultBranchOf: (repo: string) => Promise<string | null>;
}

type Undo = () => void | Promise<void>;

/** A job that has its pull request has nothing left to deliver, whatever its last run did not get to say. */
async function refuseDelivered({ job }: ClaimedJob, store: EventStore): Promise<void> {
  const url = await pullRequestOf(job.id, store);
  if (url === null) return;
  throw new WorkspaceRefusal(
    `an earlier run of this job opened ${url}, and a job opens one pull request, so it was not run again: ` +
      'review that one, and commission what it still lacks',
  );
}

/** Every job runs in the one checkout at `repoRoot`. */
export function pinnedRuns(repoRoot: string, deps: JobRunDeps): OpenJob {
  const listener = listenerFor(repoRoot, deps);
  return (claimed, hold) =>
    opened(async (undo) => {
      const { repo, orgId } = claimed.job;
      // The operator's daemon and CLIs stamp no job on what they log; an org's job has no business reading it.
      deps.log.scopeReads({ repo, unstamped: orgId === null });
      undo(() => deps.log.scopeReads(null));
      await refuseDelivered(claimed, deps.store);
      undo(deps.jobs.bind(claimed, { repoRoot }, hold));
      return { listener, repoRoot };
    });
}

/** Each job runs in a clone of its own repo, made ready for it. */
export function managedRuns(deps: ManagedRunDeps): OpenJob {
  return (claimed, hold) =>
    opened(async (undo) => {
      const { id, repo } = claimed.job;
      deps.log.scopeReads({ repo, unstamped: false });
      undo(() => deps.log.scopeReads(null));
      await refuseDelivered(claimed, deps.store);

      const defaultBranch = await deps.defaultBranchOf(repo);
      if (defaultBranch === null) throw new WorkspaceRefusal(`${repo} is not registered: enable it in the console`);
      const token = await deps.jobs.cloneToken(claimed);
      const workspace = await deps.workspaces.open(id, { repo, defaultBranch, token });
      undo(() => workspace.release());

      const { repoRoot } = workspace;
      undo(deps.jobs.bind(claimed, { repoRoot, defaultBranch }, hold));
      return { listener: listenerFor(repoRoot, deps), repoRoot };
    });
}

function listenerFor(repoRoot: string, { jobs, store, mintImprovement }: JobRunDeps): Listener {
  return new Listener({ engine: jobs.engine, store, repoRoot, ...(mintImprovement ? { mintImprovement } : {}) });
}

/** Run `open`, collecting what undoes each step: done last first on release, or at once if a step fails. */
async function opened(open: (undo: (step: Undo) => void) => Promise<Omit<JobRun, 'release'>>): Promise<JobRun> {
  const steps: Undo[] = [];
  const release = async (): Promise<void> => {
    for (const step of steps.splice(0).reverse()) await step();
  };
  try {
    return { ...(await open((step) => steps.push(step))), release };
  } catch (err) {
    await release();
    throw err;
  }
}
