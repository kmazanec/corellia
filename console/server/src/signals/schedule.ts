/**
 * The control plane's standing work (ADR-055, ADR-066): collect findings, start the
 * upkeep the operator allowed, look at GitHub, and see the factory's pull requests
 * through review.
 */

import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import type { PullRequestFollower } from '../pull-requests/pull-request-follower.js';
import type { FindingChannel } from './finding-channel.js';
import type { GitHubSignals } from './github-signals.js';

/** Reads only the database. */
const QUEUE_EVERY_MS = 60_000;
/** Asks GitHub a handful of questions per enabled repo and open pull request; webhooks are the prompt path. */
const GITHUB_EVERY_MS = 10 * 60_000;
/** Reads only the database, and puts the pull requests that are due in line to be looked at. */
const DUE_EVERY_MS = 15_000;

export interface Standing {
  proposals: PgProposalQueue;
  findings: FindingChannel;
  /** Absent, like the next, when there is no GitHub App to ask with. */
  github?: GitHubSignals | undefined;
  pullRequests?: PullRequestFollower | undefined;
}

/** Start the standing work. The returned function stops it and waits for what is under way. */
export function keepProposalsCurrent({ proposals, findings, github, pullRequests }: Standing): () => Promise<void> {
  const loops = [
    repeat('collecting findings', QUEUE_EVERY_MS, () => findings.collect()),
    repeat('starting allowed refreshes', QUEUE_EVERY_MS, async () => {
      for (const jobId of await proposals.startAllowed()) console.log(`[console] started ${jobId} by the operator's policy`);
    }),
    ...(github === undefined ? [] : [repeat('reading GitHub signals', GITHUB_EVERY_MS, () => github.poll())]),
    ...(pullRequests === undefined
      ? []
      : [
          repeat('looking at pull requests', GITHUB_EVERY_MS, () => pullRequests.poll()),
          repeat('looking at pull requests that are due', DUE_EVERY_MS, () => pullRequests.lookAtDue()),
        ]),
  ];
  return async () => {
    await Promise.all([...loops.map((stop) => stop()), pullRequests?.stop()]);
  };
}

/** Run `task` now and then `everyMs` after each run ends, so slow runs never overlap. */
function repeat(what: string, everyMs: number, task: () => Promise<void>): () => Promise<void> {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  const run = () => {
    running = task()
      .catch((err: unknown) => console.error(`[console] ${what} failed:`, err instanceof Error ? err.message : 'unknown error'))
      .then(() => {
        if (!stopped) timer = setTimeout(run, everyMs).unref();
      });
  };
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    return running;
  };
}
