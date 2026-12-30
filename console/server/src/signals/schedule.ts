/**
 * The control plane's standing work on proposals (ADR-055): collect findings,
 * start the upkeep the operator allowed, and look at GitHub.
 */

import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import type { FindingChannel } from './finding-channel.js';
import type { GitHubSignals } from './github-signals.js';

/** Reads only the database. */
const QUEUE_EVERY_MS = 60_000;
/** Asks GitHub a handful of questions per enabled repo; webhooks are the prompt path. */
const GITHUB_EVERY_MS = 10 * 60_000;

export interface Standing {
  proposals: PgProposalQueue;
  findings: FindingChannel;
  /** Absent when there is no GitHub App to ask with. */
  github?: GitHubSignals | undefined;
}

/** Start the standing work. The returned function stops it and waits for what is under way. */
export function keepProposalsCurrent({ proposals, findings, github }: Standing): () => Promise<void> {
  const loops = [
    repeat('collecting findings', QUEUE_EVERY_MS, () => findings.collect()),
    repeat('starting allowed refreshes', QUEUE_EVERY_MS, async () => {
      for (const jobId of await proposals.startAllowed()) console.log(`[console] started ${jobId} by the operator's policy`);
    }),
    ...(github === undefined ? [] : [repeat('reading GitHub signals', GITHUB_EVERY_MS, () => github.poll())]),
  ];
  return async () => {
    await Promise.all(loops.map((stop) => stop()));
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
