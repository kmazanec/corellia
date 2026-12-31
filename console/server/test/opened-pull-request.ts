/** A console whose repo has pull requests that finished jobs opened, for the tests of what becomes of them. */

import { appendEvent, type CommissionInput, type FactoryEvent, type JobRecord, type JobState } from '../src/factory.js';
import { RateLimits } from '../src/identity/rate-limits.js';
import { followPullRequests } from '../src/pull-requests/follow-pull-requests.js';
import type { PullRequestFollower } from '../src/pull-requests/pull-request-follower.js';
import { openConsole, type ConsoleHarness } from './console-harness.js';
import type { FakePull } from './fake-pull-requests.js';

export const REPO = 'acme/widgets';

export interface PullRequestHarness {
  console: ConsoleHarness;
  orgId: string;
  installation: number;
  /** A pull request opened by a job of `ana`'s, which spent two of its ten dollars and has finished, or is in `state`. */
  opened(jobId: string, number: number, state?: JobState): Promise<FakePull>;
  /** Have every pull request that may have changed looked at, or those that are due, and wait for the looks. By this process unless another is given. */
  poll(by?: PullRequestFollower): Promise<void>;
  lookAtDue(by?: PullRequestFollower): Promise<void>;
  /** Send a webhook, and wait for the looks it leads to. */
  deliver(event: string, payload?: Record<string, unknown>): Promise<void>;
  /** Another process of the control plane, which remembers nothing of this one. */
  another(): PullRequestFollower;
  /** The jobs queued for pull requests that are open already, oldest first. */
  revisions(): Promise<JobRecord[]>;
  /** End a job as a worker would: with a push and answers in the log before its state says that it has ended. */
  finish(jobId: string, result?: { state?: JobState; detail?: string; push?: FakePull; answers?: string[]; spentUsd?: number }): Promise<void>;
  /** What was recorded, with the job it is filed under. */
  log<T extends FactoryEvent['type']>(type: T): Promise<{ jobId: string | null; event: Extract<FactoryEvent, { type: T }> }[]>;
}

export async function openPullRequests(label: string): Promise<PullRequestHarness> {
  const console_ = await openConsole(label);
  const { github, pool, queue, identity, pullRequests, now, wait } = console_;
  const acme = github.org('acme');
  const orgId = String(acme.id);
  const installation = github.install(acme, ['widgets']);
  for (const login of ['ana', 'ben']) github.allow(github.user(login), REPO, 'push');
  github.user('stranger');
  github.repos.merge(REPO, 'README.md');
  await console_.ready(REPO);

  const append = (jobId: string, event: FactoryEvent) => appendEvent(pool, event, { jobId, workerId: 'worker-1' });
  const end = (jobId: string, state: JobState, detail: string | null, spentUsd: number) =>
    pool.query('UPDATE corellia_jobs SET state = $2, detail = $3, spent_micros = $4, updated_at = $5 WHERE id = $1', [jobId, state, detail, spentUsd * 1_000_000, now()]);

  return {
    console: console_,
    orgId,
    installation,
    opened: async (jobId, number, state = 'done') => {
      const branch = `corellia/${jobId}`;
      const pull = github.pulls.open(REPO, number, branch);
      const input: CommissionInput = {
        id: jobId,
        title: 'Add search',
        spec: { description: 'Add a search box' },
        scope: ['src'],
        budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 },
        intent: 'production',
        spendCeilingUsd: 10,
        declaredScripts: { test: 'npm-script:old-test' },
      };
      await queue.enqueue(input, REPO, { orgId, repoId: String(github.repo(REPO).id), commissionedBy: 'ana', commissionedById: String(github.user('ana').id) });
      await append(jobId, { type: 'pr-opened', at: now(), goalId: `${jobId}/open-pr`, treeId: jobId, branch, url: pull.url });
      await end(jobId, state, null, 2);
      return pull;
    },
    poll: async (by = pullRequests) => {
      await by.poll();
      await by.idle();
    },
    lookAtDue: async (by = pullRequests) => {
      await by.lookAtDue();
      await by.idle();
    },
    deliver: async (event, payload = {}) => {
      const res = await console_.deliver(event, { repository: { full_name: REPO }, ...payload });
      if (res.status !== 204) throw new Error(`the webhook answered ${res.status}`);
      await pullRequests.idle();
    },
    another: () => followPullRequests({ pool, now, wait, access: { apps: identity.apps, ...identity.oauth, limits: new RateLimits(now) }, keyProblem: (org) => identity.modelKeys.problem(org) }),
    revisions: async () => (await queue.list()).filter((j) => j.input.rootType === 'revise-pr'),
    finish: async (jobId, { state = 'done', detail = null, push, answers = [], spentUsd = 1 } = {}) => {
      const goalId = `${jobId}/update-pr`;
      const { url } = ((await queue.get(jobId))!.input.spec as { pullRequest: { url: string } }).pullRequest;
      if (push) await append(jobId, { type: 'branch-pushed', at: now(), goalId, treeId: jobId, branch: push.branch, remote: 'origin', sha: push.push() });
      for (const item of answers) await append(jobId, { type: 'review-item-answered', at: now(), goalId, url, item, outcome: 'done', text: 'Done.' });
      await end(jobId, state, detail, spentUsd);
    },
    log: async (type) => {
      const { rows } = await pool.query('SELECT job_id AS "jobId", payload AS event FROM corellia_events WHERE type = $1 ORDER BY id', [type]);
      return rows;
    },
  };
}
