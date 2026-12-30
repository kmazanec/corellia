/**
 * How a worker learns that a repo it holds clones of was removed (ADR-064).
 * Nothing is pushed to a worker, so it asks: between jobs, and not at every poll.
 */

import type { ManagedWorkspaces } from '../workspace/managed-workspaces.js';
import type { RemovalsOf } from '../workspace/purge.js';

const ASK_EVERY_MS = 60_000;

export interface RemovedReposOptions {
  workspaces: Pick<ManagedWorkspaces, 'purgeRemoved'>;
  removalsOf: RemovalsOf;
  log: (line: string) => void;
  now?: () => number;
}

/** A pass that deletes the clones of removed repos when one is due. One that fails is logged and made again later. */
export function removedReposPurge({ workspaces, removalsOf, log, now = Date.now }: RemovedReposOptions): () => Promise<void> {
  let due = -Infinity;
  return async () => {
    if (now() < due) return;
    due = now() + ASK_EVERY_MS;
    try {
      await workspaces.purgeRemoved(removalsOf);
    } catch (err) {
      log(`could not look for clones of removed repos: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}
