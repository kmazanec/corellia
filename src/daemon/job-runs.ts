/**
 * Making a claimed job ready to run, for each kind of worker (ADR-053, ADR-064).
 *
 * One engine and one set of stores serve every job the worker takes, so each job
 * is given the parts that are its own first: the keys and token it runs on, the
 * checkout it builds in, and a view of the log that holds only what concerns its
 * org's repo. All of it is undone when the job lets go, or when a later step fails.
 */

import type { EventStore } from '../contract/events.js';
import type { ClaimedJob, JobRecord } from '../contract/jobs.js';
import { pullRequestOf } from '../engine/job-pull-request.js';
import { originatingRun } from '../listener/improvement-commission.js';
import { Listener, type ImprovementMinter } from '../listener/listener.js';
import type { ReadScope } from '../substrate/pg-read-scope.js';
import type { RepoSettings } from '../substrate/pg-repo-settings.js';
import { WorkspaceRefusal } from '../workspace/failures.js';
import type { ManagedWorkspaces } from '../workspace/managed-workspaces.js';
import type { JobEngine, JobWorkspace } from './job-engine.js';
import { revisionStart } from './revision-checkout.js';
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
  /** What the registry says of the repo with this name, or null when there is none. */
  registered: (repo: string) => Promise<Pick<RepoSettings, 'githubId' | 'defaultBranch' | 'removals'> | null>;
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

/** An improvement job writes about the repo whose run it answers, so it reads what is remembered there first. */
const readScope = ({ repo, repoId, orgId, kind, input }: JobRecord): Omit<ReadScope, 'unstamped'> =>
  ({ repo, repoId, orgId, answers: kind === 'improvement' ? originatingRun(input) : null });

/** Every job runs in the one checkout at `repoRoot`. */
export function pinnedRuns(repoRoot: string, deps: JobRunDeps): OpenJob {
  const listener = listenerFor(repoRoot, deps);
  return (claimed, hold) =>
    opened(async (undo) => {
      // The operator's daemon and CLIs stamp no job on what they log; an org's job has no business reading it.
      deps.log.scopeReads({ ...readScope(claimed.job), unstamped: claimed.job.orgId === null });
      undo(() => deps.log.scopeReads(null));
      await refuseDelivered(claimed, deps.store);
      undo(deps.jobs.bind(claimed, await readied(claimed, { repoRoot }, deps), hold));
      return { listener, repoRoot };
    });
}

/** Each job runs in a clone of its own repo, made ready for it. */
export function managedRuns(deps: ManagedRunDeps): OpenJob {
  return (claimed, hold) =>
    opened(async (undo) => {
      const { id, repo, repoId } = claimed.job;
      deps.log.scopeReads({ ...readScope(claimed.job), unstamped: false });
      undo(() => deps.log.scopeReads(null));
      await refuseDelivered(claimed, deps.store);

      const registered = await deps.registered(repo);
      if (registered === null) throw new WorkspaceRefusal(`${repo} is not registered: enable it in the console`);
      // A name can pass to another repo between the claim and here.
      if (repoId !== null && registered.githubId !== repoId) throw new WorkspaceRefusal(`${repo} is now another repo on GitHub than the one this job was for`);
      const { githubId, defaultBranch, removals } = registered;
      const token = await deps.jobs.cloneToken(claimed);
      const workspace = await deps.workspaces.open(id, { repo, repoId: githubId, removals, defaultBranch, token });
      undo(() => workspace.release());

      const { repoRoot } = workspace;
      undo(deps.jobs.bind(claimed, await readied(claimed, { repoRoot, defaultBranch }, deps), hold));
      return { listener: listenerFor(repoRoot, deps), repoRoot };
    });
}

/** The workspace with the pull request the job revises brought into it, if it revises one. */
async function readied(claimed: ClaimedJob, workspace: JobWorkspace, deps: JobRunDeps): Promise<JobWorkspace> {
  const revision = await revisionStart(claimed, workspace, deps);
  return revision === null ? workspace : { ...workspace, revision };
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
